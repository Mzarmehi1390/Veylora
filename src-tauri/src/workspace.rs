use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

use crate::json_store::{now_millis, read_json, write_json};

const MAX_RECENT: usize = 12;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentFolder {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub last_opened: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub root: String,
    pub name: String,
}

pub struct WorkspaceStore {
    file: PathBuf,
    root: Option<String>,
    recent: Vec<RecentFolder>,
    last_folder: Option<String>,
}

impl WorkspaceStore {
    pub fn load(user_dir: &Path) -> Self {
        let file = user_dir.join("workspace-state.json");
        let stored = read_json(&file).unwrap_or(Value::Null);
        let recent = stored
            .get("recentFolders")
            .and_then(|value| serde_json::from_value::<Vec<RecentFolder>>(value.clone()).ok())
            .unwrap_or_default();
        let last_folder = stored
            .get("lastFolder")
            .and_then(|value| value.as_str())
            .map(|value| value.to_string());
        Self {
            file,
            root: None,
            recent,
            last_folder,
        }
    }

    pub fn root(&self) -> Option<String> {
        self.root.clone()
    }

    pub fn recent(&self) -> Vec<RecentFolder> {
        self.recent.clone()
    }

    pub fn last_folder(&self) -> Option<String> {
        self.last_folder.clone()
    }

    pub fn open(&mut self, target: &str) -> Result<WorkspaceInfo, String> {
        let path = PathBuf::from(target);
        let is_directory = std::fs::metadata(&path)
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        if !is_directory {
            return Err(format!("Folder does not exist: {target}"));
        }
        let resolved = std::path::absolute(&path).map_err(|error| error.to_string())?;
        let root = resolved.to_string_lossy().to_string();
        let name = resolved
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| root.clone());
        self.root = Some(root.clone());
        self.last_folder = Some(root.clone());
        let entry = RecentFolder {
            path: root.clone(),
            name: name.clone(),
            last_opened: now_millis(),
        };
        self.recent.retain(|item| item.path != root);
        self.recent.insert(0, entry);
        self.recent.truncate(MAX_RECENT);
        self.persist()?;
        Ok(WorkspaceInfo { root, name })
    }

    pub fn open_remote(&mut self, root: &str, name: &str) -> Result<WorkspaceInfo, String> {
        let name = name.to_string();
        self.root = Some(root.to_string());
        self.last_folder = Some(root.to_string());
        let entry = RecentFolder {
            path: root.to_string(),
            name: name.clone(),
            last_opened: now_millis(),
        };
        self.recent.retain(|item| item.path != root);
        self.recent.insert(0, entry);
        self.recent.truncate(MAX_RECENT);
        self.persist()?;
        Ok(WorkspaceInfo {
            root: root.to_string(),
            name,
        })
    }

    pub fn close(&mut self) {
        self.root = None;
    }

    pub fn remove_recent(&mut self, folder_path: &str) -> Result<(), String> {
        self.recent.retain(|item| item.path != folder_path);
        if self.last_folder.as_deref() == Some(folder_path) {
            self.last_folder = None;
        }
        self.persist()
    }

    fn persist(&self) -> Result<(), String> {
        write_json(
            &self.file,
            &json!({
                "recentFolders": &self.recent,
                "lastFolder": &self.last_folder
            }),
        )
    }
}
