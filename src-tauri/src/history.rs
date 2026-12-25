use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

use crate::crypto::sha1_hex;

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 60;
const MAX_AGE_MS: u64 = 60 * 24 * 60 * 60 * 1000;
const EXCLUDED_SEGMENTS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "dist",
    "out",
    "build",
    ".next",
    ".nuxt",
    ".cache",
    ".turbo",
    "coverage",
    ".venv",
    "venv",
    "__pycache__",
];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalHistoryEntry {
    pub id: String,
    pub path: String,
    pub timestamp: u64,
    pub size: u64,
}

struct StoredEntry {
    id: String,
    timestamp: u64,
    hash: String,
}

/// Lightweight snapshots of files kept before they are overwritten. It works
/// independently of Git so earlier versions of any workspace file can be
/// compared or restored.
pub struct LocalHistoryService {
    root_dir: PathBuf,
    lock: Mutex<()>,
}

impl LocalHistoryService {
    pub fn new(user_data: &Path) -> Self {
        Self {
            root_dir: user_data.join("local-history"),
            lock: Mutex::new(()),
        }
    }

    fn dir_for(&self, file_path: &str) -> PathBuf {
        let resolved = absolute_path(file_path);
        let normalized = resolved.to_string_lossy().to_lowercase();
        let hash = sha1_hex(normalized.as_bytes());
        self.root_dir.join(&hash[..32])
    }

    fn eligible(&self, root: Option<&str>, file_path: &str) -> bool {
        let Some(root) = root else {
            return false;
        };
        let resolved = absolute_path(file_path);
        let root_path = absolute_path(root);
        let Ok(relative) = resolved.strip_prefix(&root_path) else {
            return false;
        };
        !relative.components().any(|component| {
            let text = component.as_os_str().to_string_lossy();
            EXCLUDED_SEGMENTS.contains(&text.as_ref())
        })
    }

    /// Captures the current contents of a file before it is overwritten.
    pub fn capture_before_write(&self, root: Option<&str>, file_path: &str) {
        let _guard = self.lock.lock().unwrap_or_else(|error| error.into_inner());
        if !self.eligible(root, file_path) {
            return;
        }
        let Ok(metadata) = fs::metadata(file_path) else {
            return;
        };
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_BYTES {
            return;
        }
        let Ok(buffer) = fs::read(file_path) else {
            return;
        };
        if buffer[..buffer.len().min(8192)].contains(&0) {
            return;
        }
        if let Err(error) = self.store(file_path, &buffer) {
            eprintln!("[history] Unable to capture local history for {file_path}: {error}");
        }
    }

    fn store(&self, file_path: &str, buffer: &[u8]) -> Result<(), String> {
        let dir = self.dir_for(file_path);
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let hash = sha1_hex(buffer);
        let hash = &hash[..12];
        let existing = self.stored_entries(&dir);
        if existing.first().map(|entry| entry.hash.as_str()) == Some(hash) {
            return Ok(());
        }
        let mut stamp = crate::json_store::now_millis();
        let mut id = format!("{stamp}-{hash}.hist");
        while dir.join(&id).exists() {
            stamp += 1;
            id = format!("{stamp}-{hash}.hist");
        }
        fs::write(dir.join(&id), buffer).map_err(|error| error.to_string())?;
        self.write_meta(&dir, file_path);
        self.prune(&dir);
        Ok(())
    }

    fn write_meta(&self, dir: &Path, file_path: &str) {
        let meta = serde_json::json!({
            "path": file_path,
            "updatedAt": crate::json_store::now_millis()
        });
        if let Ok(text) = serde_json::to_string_pretty(&meta) {
            let _ = fs::write(dir.join("meta.json"), text);
        }
    }

    fn prune(&self, dir: &Path) {
        let entries = self.stored_entries(dir);
        let cutoff = crate::json_store::now_millis().saturating_sub(MAX_AGE_MS);
        for (index, entry) in entries.iter().enumerate() {
            if index >= MAX_ENTRIES || entry.timestamp < cutoff {
                let _ = fs::remove_file(dir.join(&entry.id));
            }
        }
    }

    pub fn list(&self, file_path: &str) -> Vec<LocalHistoryEntry> {
        let dir = self.dir_for(file_path);
        self.stored_entries(&dir)
            .into_iter()
            .map(|entry| {
                let size = fs::metadata(dir.join(&entry.id))
                    .map(|metadata| metadata.len())
                    .unwrap_or(0);
                LocalHistoryEntry {
                    id: entry.id,
                    path: file_path.to_string(),
                    timestamp: entry.timestamp,
                    size,
                }
            })
            .collect()
    }

    pub fn read(&self, file_path: &str, id: &str) -> Result<String, String> {
        let file = self
            .entry_path(file_path, id)
            .ok_or_else(|| "Invalid local history entry.".to_string())?;
        fs::read_to_string(file).map_err(|error| error.to_string())
    }

    pub fn restore(
        &self,
        root: Option<&str>,
        file_path: &str,
        id: &str,
    ) -> Result<String, String> {
        let content = self.read(file_path, id)?;
        self.capture_before_write(root, file_path);
        fs::write(file_path, &content).map_err(|error| error.to_string())?;
        self.capture_before_write(root, file_path);
        Ok(content)
    }

    pub fn delete(&self, file_path: &str, id: &str) {
        if let Some(file) = self.entry_path(file_path, id) {
            let _ = fs::remove_file(file);
        }
    }

    pub fn clear(&self, file_path: &str) {
        let _ = fs::remove_dir_all(self.dir_for(file_path));
    }

    fn entry_path(&self, file_path: &str, id: &str) -> Option<PathBuf> {
        if !valid_entry_id(id) {
            return None;
        }
        Some(self.dir_for(file_path).join(id))
    }

    fn stored_entries(&self, dir: &Path) -> Vec<StoredEntry> {
        let mut entries = Vec::new();
        let Ok(read_dir) = fs::read_dir(dir) else {
            return entries;
        };
        for item in read_dir.flatten() {
            let name = item.file_name().to_string_lossy().to_string();
            let Some((timestamp, hash)) = parse_entry_name(&name) else {
                continue;
            };
            if !item.path().is_file() {
                continue;
            }
            entries.push(StoredEntry {
                id: name,
                timestamp,
                hash,
            });
        }
        entries.sort_by(|left, right| right.timestamp.cmp(&left.timestamp));
        entries
    }
}

fn is_hex(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_entry_name(name: &str) -> Option<(u64, String)> {
    let stem = name.strip_suffix(".hist")?;
    let (stamp, hash) = stem.split_once('-')?;
    if stamp.is_empty() || !stamp.bytes().all(|byte| byte.is_ascii_digit()) || !is_hex(hash) {
        return None;
    }
    Some((stamp.parse().ok()?, hash.to_string()))
}

fn valid_entry_id(id: &str) -> bool {
    parse_entry_name(id).is_some()
}

fn absolute_path(path: &str) -> PathBuf {
    let candidate = Path::new(path);
    if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(candidate))
            .unwrap_or_else(|_| candidate.to_path_buf())
    }
}
