use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::Serialize;
use std::io::Write;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_TEXT_SIZE: u64 = 25 * 1024 * 1024;
const MAX_INDEX_FILES: usize = 40_000;
const MAX_INDEX_DEPTH: usize = 18;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub is_symbolic_link: bool,
    pub size: u64,
    pub mtime: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub path: String,
    pub is_directory: bool,
    pub size: u64,
    pub mtime: f64,
    pub ctime: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResult {
    pub path: String,
    pub content: String,
    pub eol: String,
    pub bom: bool,
    pub size: u64,
    pub mtime: f64,
    pub binary: bool,
    pub too_large: bool,
    pub encoding: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub mtime: f64,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryResult {
    pub data_url: String,
    pub size: usize,
}

pub struct DecodedText {
    pub content: String,
    pub eol: String,
    pub bom: bool,
    pub binary: bool,
}

fn modified_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or(0.0)
}

fn created_ms(meta: &std::fs::Metadata) -> f64 {
    meta.created()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or_else(|| modified_ms(meta))
}

pub fn decode_text(bytes: &[u8]) -> DecodedText {
    let binary = bytes.iter().take(8192).any(|byte| *byte == 0);
    let raw = String::from_utf8_lossy(bytes);
    let (bom, text): (bool, &str) = match raw.strip_prefix('\u{feff}') {
        Some(rest) => (true, rest),
        None => (false, &raw),
    };
    let crlf = text.matches("\r\n").count();
    let lf_total = text.matches('\n').count();
    let lf_only = lf_total.saturating_sub(crlf);
    let eol = if crlf > lf_only { "CRLF" } else { "LF" };
    let content = if binary {
        String::new()
    } else {
        text.replace("\r\n", "\n")
    };
    DecodedText {
        content,
        eol: eol.to_string(),
        bom,
        binary,
    }
}

pub fn encode_text(content: &str, eol: &str, bom: bool) -> String {
    let normalized = content.replace("\r\n", "\n");
    let with_eol = if eol == "CRLF" {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };
    if bom {
        let mut result = String::with_capacity(with_eol.len() + 3);
        result.push('\u{feff}');
        result.push_str(&with_eol);
        result
    } else {
        with_eol
    }
}

fn mime_for(file_path: &str) -> &'static str {
    let extension = Path::new(file_path)
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

pub fn read_dir(dir_path: &str) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(dir_path).map_err(|error| error.to_string())?;
    let mut result: Vec<FileEntry> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let full = entry.path();
        let file_type = entry.file_type().ok();
        let is_directory = file_type.as_ref().map(|kind| kind.is_dir()).unwrap_or(false);
        let is_symbolic_link = file_type
            .as_ref()
            .map(|kind| kind.is_symlink())
            .unwrap_or(false);
        let (size, mtime) = match std::fs::metadata(&full) {
            Ok(meta) => (meta.len(), modified_ms(&meta)),
            Err(_) => (0, 0.0),
        };
        result.push(FileEntry {
            name,
            path: full.to_string_lossy().to_string(),
            is_directory,
            is_symbolic_link,
            size,
            mtime,
        });
    }
    result.sort_by(|a, b| {
        if a.is_directory != b.is_directory {
            return if a.is_directory {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(result)
}

pub fn read_file(path: &str) -> Result<ReadFileResult, String> {
    let meta = std::fs::metadata(path).map_err(|error| error.to_string())?;
    let size = meta.len();
    let mtime = modified_ms(&meta);
    if size > MAX_TEXT_SIZE {
        return Ok(ReadFileResult {
            path: path.to_string(),
            content: String::new(),
            eol: "LF".to_string(),
            bom: false,
            size,
            mtime,
            binary: false,
            too_large: true,
            encoding: "utf8".to_string(),
        });
    }
    let bytes = std::fs::read(path).map_err(|error| error.to_string())?;
    let decoded = decode_text(&bytes);
    Ok(ReadFileResult {
        path: path.to_string(),
        content: decoded.content,
        eol: decoded.eol,
        bom: decoded.bom,
        size,
        mtime,
        binary: decoded.binary,
        too_large: false,
        encoding: "utf8".to_string(),
    })
}

pub fn write_file(
    path: &str,
    content: &str,
    eol: Option<&str>,
    bom: Option<bool>,
) -> Result<WriteResult, String> {
    let file_path = Path::new(path);
    let existing_meta = std::fs::metadata(file_path).ok();
    let mut eol_value = eol.map(|value| value.to_string());
    let mut bom_value = bom;
    let can_inspect = existing_meta
        .as_ref()
        .map(|meta| meta.is_file() && meta.len() <= MAX_TEXT_SIZE)
        .unwrap_or(false);
    if can_inspect && (eol_value.is_none() || bom_value.is_none()) {
        if let Ok(existing) = std::fs::read(file_path) {
            let decoded = decode_text(&existing);
            if eol_value.is_none() {
                eol_value = Some(decoded.eol);
            }
            if bom_value.is_none() {
                bom_value = Some(decoded.bom);
            }
        }
    }
    let eol_value = eol_value.unwrap_or_else(|| "LF".to_string());
    let bom_value = bom_value.unwrap_or(false);
    let text = encode_text(content, &eol_value, bom_value);
    std::fs::write(file_path, text.as_bytes()).map_err(|error| error.to_string())?;
    let next = std::fs::metadata(file_path).map_err(|error| error.to_string())?;
    Ok(WriteResult {
        mtime: modified_ms(&next),
        size: next.len(),
    })
}

pub fn create_file(path: &str, content: &str) -> Result<(), String> {
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|error| error.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|error| error.to_string())
}

pub fn create_dir(path: &str) -> Result<(), String> {
    std::fs::create_dir(path).map_err(|error| error.to_string())
}

pub fn rename(from: &str, to: &str) -> Result<(), String> {
    let from_path = Path::new(from);
    let to_path = Path::new(to);
    let same = std::path::absolute(from_path).ok() == std::path::absolute(to_path).ok();
    if to_path.exists() && !same {
        return Err(format!("A file or folder already exists at {to}"));
    }
    std::fs::rename(from_path, to_path).map_err(|error| error.to_string())
}

pub fn delete(target: &str) -> Result<(), String> {
    let path = Path::new(target);
    if trash::delete(path).is_ok() {
        return Ok(());
    }
    let meta = std::fs::metadata(path).map_err(|error| error.to_string())?;
    if meta.is_dir() {
        std::fs::remove_dir_all(path).map_err(|error| error.to_string())
    } else {
        std::fs::remove_file(path).map_err(|error| error.to_string())
    }
}

pub fn exists(path: &str) -> bool {
    Path::new(path).exists()
}

pub fn read_binary(path: &str) -> Result<BinaryResult, String> {
    let bytes = std::fs::read(path).map_err(|error| error.to_string())?;
    let mime = mime_for(path);
    let encoded = STANDARD.encode(&bytes);
    Ok(BinaryResult {
        data_url: format!("data:{mime};base64,{encoded}"),
        size: bytes.len(),
    })
}

pub fn stat(target: &str) -> Result<FileStat, String> {
    let meta = std::fs::metadata(target).map_err(|error| error.to_string())?;
    Ok(FileStat {
        path: target.to_string(),
        is_directory: meta.is_dir(),
        size: meta.len(),
        mtime: modified_ms(&meta),
        ctime: created_ms(&meta),
    })
}

/// Recursively lists workspace files for quick open. Skips `node_modules` and
/// `.git`, stops at 40k files or depth 18.
pub fn list_files(root: &str) -> Vec<String> {
    let mut results: Vec<String> = Vec::new();
    let mut stack: Vec<(std::path::PathBuf, usize)> = vec![(std::path::PathBuf::from(root), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if results.len() > MAX_INDEX_FILES || depth > MAX_INDEX_DEPTH {
            continue;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_text = name.to_string_lossy();
            if name_text == "node_modules" || name_text == ".git" {
                continue;
            }
            let file_type = match entry.file_type() {
                Ok(kind) => kind,
                Err(_) => continue,
            };
            let full = entry.path();
            if file_type.is_dir() {
                stack.push((full, depth + 1));
            } else if file_type.is_file() {
                results.push(full.to_string_lossy().to_string());
            }
        }
    }
    results
}
