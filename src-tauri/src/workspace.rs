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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRoot {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    /// Primary (first) root. Kept for single-folder tools and older callers.
    pub root: String,
    pub name: String,
    #[serde(default)]
    pub roots: Vec<WorkspaceRoot>,
    #[serde(default)]
    pub active_root: Option<String>,
    #[serde(default)]
    pub workspace_file: Option<String>,
}

pub struct WorkspaceStore {
    file: PathBuf,
    roots: Vec<WorkspaceRoot>,
    active_root: Option<String>,
    workspace_file: Option<String>,
    workspace_name: Option<String>,
    recent: Vec<RecentFolder>,
    last_folder: Option<String>,
    last_workspace: Option<WorkspaceInfo>,
}

pub fn root_display_name(path: &str) -> String {
    if let Some((_, remote)) = crate::remote::parse_virtual(path) {
        let trimmed = remote.trim_end_matches('/');
        return trimmed
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or("remote")
            .to_string();
    }
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| path.to_string())
}

pub fn read_workspace_file(file_path: &str) -> Result<(String, Vec<WorkspaceRoot>), String> {
    let text = std::fs::read_to_string(file_path)
        .map_err(|error| format!("Unable to read workspace file: {error}"))?;
    let value: Value =
        serde_json::from_str(&text).map_err(|error| format!("Invalid workspace file: {error}"))?;
    let default_name = Path::new(file_path)
        .file_stem()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Workspace")
        .to_string();
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or(default_name);
    let folders = value
        .get("folders")
        .and_then(Value::as_array)
        .ok_or_else(|| "Workspace file must contain a \"folders\" list.".to_string())?;
    let base = Path::new(file_path).parent();
    let mut roots: Vec<WorkspaceRoot> = Vec::new();
    for folder in folders {
        let raw = folder
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "Each workspace folder needs a path.".to_string())?;
        let resolved = if crate::remote::is_virtual(raw) || Path::new(raw).is_absolute() {
            raw.to_string()
        } else if let Some(base) = base {
            base.join(raw).to_string_lossy().to_string()
        } else {
            raw.to_string()
        };
        if roots.iter().any(|root| root.path == resolved) {
            continue;
        }
        let display = folder
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| root_display_name(&resolved));
        roots.push(WorkspaceRoot {
            path: resolved,
            name: display,
        });
    }
    if roots.is_empty() {
        return Err("Workspace file has no folders.".to_string());
    }
    Ok((name, roots))
}

pub fn write_workspace_file(
    file_path: &str,
    name: &str,
    roots: &[WorkspaceRoot],
) -> Result<(), String> {
    let folders: Vec<Value> = roots
        .iter()
        .map(|root| json!({ "path": root.path, "name": root.name }))
        .collect();
    write_json(
        Path::new(file_path),
        &json!({
            "name": name,
            "folders": folders
        }),
    )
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
        let last_workspace = stored
            .get("lastWorkspace")
            .and_then(|value| serde_json::from_value::<WorkspaceInfo>(value.clone()).ok());
        Self {
            file,
            roots: Vec::new(),
            active_root: None,
            workspace_file: None,
            workspace_name: None,
            recent,
            last_folder,
            last_workspace,
        }
    }

    pub fn root(&self) -> Option<String> {
        self.roots.first().map(|root| root.path.clone())
    }

    pub fn root_paths(&self) -> Vec<String> {
        self.roots.iter().map(|root| root.path.clone()).collect()
    }

    pub fn active_root(&self) -> Option<String> {
        self.active_root
            .clone()
            .or_else(|| self.roots.first().map(|root| root.path.clone()))
    }

    pub fn workspace_file(&self) -> Option<String> {
        self.workspace_file.clone()
    }

    pub fn last_workspace(&self) -> Option<WorkspaceInfo> {
        self.last_workspace.clone()
    }

    pub fn recent(&self) -> Vec<RecentFolder> {
        self.recent.clone()
    }

    pub fn last_folder(&self) -> Option<String> {
        self.last_folder.clone()
    }

    pub fn info(&self) -> Option<WorkspaceInfo> {
        let first = self.roots.first()?;
        Some(WorkspaceInfo {
            root: first.path.clone(),
            name: self
                .workspace_name
                .clone()
                .unwrap_or_else(|| first.name.clone()),
            roots: self.roots.clone(),
            active_root: self
                .active_root
                .clone()
                .or_else(|| Some(first.path.clone())),
            workspace_file: self.workspace_file.clone(),
        })
    }

    fn push_recent(&mut self, path: &str, name: &str) {
        let entry = RecentFolder {
            path: path.to_string(),
            name: name.to_string(),
            last_opened: now_millis(),
        };
        self.recent.retain(|item| item.path != path);
        self.recent.insert(0, entry);
        self.recent.truncate(MAX_RECENT);
    }

    fn install(
        &mut self,
        roots: Vec<WorkspaceRoot>,
        active: Option<String>,
        workspace_file: Option<String>,
        name: String,
        recent: Option<(String, String)>,
        last_folder: Option<String>,
    ) -> Result<WorkspaceInfo, String> {
        if roots.is_empty() {
            return Err("A workspace needs at least one folder.".to_string());
        }
        let active = active
            .filter(|path| roots.iter().any(|root| root.path == *path))
            .unwrap_or_else(|| roots[0].path.clone());
        self.roots = roots;
        self.active_root = Some(active);
        self.workspace_file = workspace_file;
        self.workspace_name = Some(name);
        if let Some(folder) = last_folder {
            self.last_folder = Some(folder);
        }
        if let Some((path, name)) = recent {
            self.push_recent(&path, &name);
        }
        let info = self
            .info()
            .ok_or_else(|| "A workspace needs at least one folder.".to_string())?;
        self.last_workspace = Some(info.clone());
        self.persist()?;
        Ok(info)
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
        let name = root_display_name(&root);
        let roots = vec![WorkspaceRoot {
            path: root.clone(),
            name: name.clone(),
        }];
        self.install(
            roots,
            Some(root.clone()),
            None,
            name.clone(),
            Some((root.clone(), name)),
            Some(root),
        )
    }

    pub fn open_remote(&mut self, root: &str, name: &str) -> Result<WorkspaceInfo, String> {
        let name = name.to_string();
        let roots = vec![WorkspaceRoot {
            path: root.to_string(),
            name: name.clone(),
        }];
        self.install(
            roots,
            Some(root.to_string()),
            None,
            name.clone(),
            Some((root.to_string(), name)),
            Some(root.to_string()),
        )
    }

    pub fn open_workspace(
        &mut self,
        file_path: &str,
        name: &str,
        roots: Vec<WorkspaceRoot>,
        active_hint: Option<String>,
    ) -> Result<WorkspaceInfo, String> {
        let stored_active = if self.last_folder.as_deref() == Some(file_path) {
            self.last_workspace
                .as_ref()
                .and_then(|workspace| workspace.active_root.clone())
        } else {
            None
        };
        let active = active_hint.or(stored_active);
        self.install(
            roots,
            active,
            Some(file_path.to_string()),
            name.to_string(),
            Some((file_path.to_string(), name.to_string())),
            Some(file_path.to_string()),
        )
    }

    pub fn restore_roots(
        &mut self,
        roots: Vec<WorkspaceRoot>,
        active: Option<String>,
        name: String,
    ) -> Result<WorkspaceInfo, String> {
        let fallback_folder = roots
            .first()
            .map(|root| root.path.clone())
            .or_else(|| self.last_folder.clone());
        self.install(roots, active, None, name, None, fallback_folder)
    }

    pub fn save_as_workspace_file(&mut self, file_path: &str) -> Result<WorkspaceInfo, String> {
        if self.roots.is_empty() {
            return Err("Open a folder before creating a workspace file.".to_string());
        }
        let name = Path::new(file_path)
            .file_stem()
            .and_then(|value| value.to_str())
            .filter(|value| !value.is_empty())
            .unwrap_or("Workspace")
            .to_string();
        let roots = self.roots.clone();
        write_workspace_file(file_path, &name, &roots)?;
        let active = self.active_root.clone();
        self.install(
            roots,
            active,
            Some(file_path.to_string()),
            name.clone(),
            Some((file_path.to_string(), name)),
            Some(file_path.to_string()),
        )
    }

    pub fn add_root(&mut self, root: WorkspaceRoot) -> Result<WorkspaceInfo, String> {
        if self.roots.is_empty() {
            return Err("Open a folder first.".to_string());
        }
        if self
            .roots
            .iter()
            .any(|entry| entry.path == root.path || entry.path.eq_ignore_ascii_case(&root.path))
        {
            return Err("That folder is already in the workspace.".to_string());
        }
        let mut roots = self.roots.clone();
        roots.push(root);
        let workspace_file = self.workspace_file.clone();
        let name = if workspace_file.is_some() {
            self.workspace_name
                .clone()
                .unwrap_or_else(|| "Workspace".to_string())
        } else {
            "Untitled Workspace".to_string()
        };
        if let Some(file) = &workspace_file {
            write_workspace_file(file, &name, &roots)?;
        }
        let active = self.active_root.clone();
        self.install(roots, active, workspace_file, name, None, None)
    }

    pub fn remove_root(&mut self, target: &str) -> Result<WorkspaceInfo, String> {
        let Some(index) = self.roots.iter().position(|root| root.path == target) else {
            return Err("That folder is not part of the workspace.".to_string());
        };
        if self.roots.len() <= 1 {
            return Err("A workspace needs at least one folder.".to_string());
        }
        let mut roots = self.roots.clone();
        roots.remove(index);
        let workspace_file = self.workspace_file.clone();
        let mut name = self
            .workspace_name
            .clone()
            .unwrap_or_else(|| "Workspace".to_string());
        if let Some(file) = &workspace_file {
            write_workspace_file(file, &name, &roots)?;
        } else if roots.len() == 1 {
            name = roots[0].name.clone();
        }
        let active = self
            .active_root
            .clone()
            .filter(|path| path != target && roots.iter().any(|root| &root.path == path));
        self.install(roots, active, workspace_file, name, None, None)
    }

    pub fn set_active_root(&mut self, target: &str) -> Result<WorkspaceInfo, String> {
        let Some(root) = self.roots.iter().find(|root| root.path == target) else {
            return Err("That folder is not part of the workspace.".to_string());
        };
        self.active_root = Some(root.path.clone());
        let info = self
            .info()
            .ok_or_else(|| "No workspace is open.".to_string())?;
        self.last_workspace = Some(info.clone());
        self.persist()?;
        Ok(info)
    }

    pub fn close(&mut self) {
        self.roots.clear();
        self.active_root = None;
        self.workspace_file = None;
        self.workspace_name = None;
    }

    pub fn remove_recent(&mut self, folder_path: &str) -> Result<(), String> {
        self.recent.retain(|item| item.path != folder_path);
        if self.last_folder.as_deref() == Some(folder_path) {
            self.last_folder = None;
        }
        let matches_workspace = self
            .last_workspace
            .as_ref()
            .map(|workspace| {
                workspace
                    .workspace_file
                    .as_deref()
                    .unwrap_or(workspace.root.as_str())
                    == folder_path
            })
            .unwrap_or(false);
        if matches_workspace {
            self.last_workspace = None;
        }
        self.persist()
    }

    fn persist(&self) -> Result<(), String> {
        write_json(
            &self.file,
            &json!({
                "recentFolders": &self.recent,
                "lastFolder": &self.last_folder,
                "lastWorkspace": &self.last_workspace
            }),
        )
    }
}
