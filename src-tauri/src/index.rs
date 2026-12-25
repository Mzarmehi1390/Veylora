use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use crate::fs_ops;

const IGNORED_NAMES: &[&str] = &["node_modules", ".git"];
const MAX_INDEX_DEPTH: usize = 18;
const MAX_INDEX_FILES: usize = 40_000;

struct IndexState {
    root: Option<String>,
    files: Vec<String>,
    set: HashSet<String>,
    building: bool,
    generation: u64,
    pending: Vec<String>,
}

/// Incremental quick-open index: a workspace is walked once in the background,
/// then kept in sync from watcher events and Veylora's own file operations.
pub struct WorkspaceIndex {
    state: Mutex<IndexState>,
    ready: Condvar,
}

impl WorkspaceIndex {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(IndexState {
                root: None,
                files: Vec::new(),
                set: HashSet::new(),
                building: false,
                generation: 0,
                pending: Vec::new(),
            }),
            ready: Condvar::new(),
        })
    }

    /// Switches the index to a new workspace. The walk runs on a background
    /// thread; changes reported while it runs are queued and applied when it
    /// finishes.
    pub fn reset(self: &Arc<Self>, root: Option<String>) {
        let generation = {
            let mut state = lock(&self.state);
            state.generation += 1;
            let generation = state.generation;
            state.root = root.clone();
            state.files.clear();
            state.set.clear();
            state.pending.clear();
            state.building = root.is_some();
            generation
        };
        let Some(root) = root else {
            self.ready.notify_all();
            return;
        };
        let index = Arc::clone(self);
        std::thread::spawn(move || {
            let files = fs_ops::list_files(&root);
            let pending = {
                let mut state = lock(&index.state);
                if state.generation != generation {
                    return;
                }
                state.set = files.iter().cloned().collect();
                state.files = files;
                state.building = false;
                index.ready.notify_all();
                std::mem::take(&mut state.pending)
            };
            if !pending.is_empty() {
                index.apply_paths(&pending);
            }
        });
    }

    /// Returns the indexed files, waiting for the initial walk to finish.
    pub fn list_files(&self) -> Vec<String> {
        let mut state = lock(&self.state);
        while state.building {
            state = match self.ready.wait(state) {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
        }
        state.files.clone()
    }

    /// Applies paths that were created, changed or removed to the index.
    pub fn apply_paths(self: &Arc<Self>, paths: &[String]) {
        {
            let mut state = lock(&self.state);
            if state.root.is_none() {
                return;
            }
            if state.building {
                state.pending.extend(paths.iter().cloned());
                return;
            }
        }
        for path in paths {
            self.apply_path(path);
        }
    }

    fn apply_path(self: &Arc<Self>, path: &str) {
        let root = {
            let state = lock(&self.state);
            match state.root.clone() {
                Some(root) if !state.building => root,
                _ => return,
            }
        };
        let candidate = Path::new(path);
        let Ok(relative) = candidate.strip_prefix(Path::new(&root)) else {
            return;
        };
        let component_count = relative.components().count();
        if component_count == 0 {
            return;
        }
        let rel = relative.to_string_lossy().replace('\\', "/");
        if rel.split('/').any(|part| IGNORED_NAMES.contains(&part)) {
            return;
        }
        match std::fs::metadata(candidate) {
            Ok(meta) if meta.is_file() => {
                if component_count <= MAX_INDEX_DEPTH + 1 {
                    let mut state = lock(&self.state);
                    if state.root.as_deref() == Some(root.as_str()) {
                        add_file(&mut state, path);
                    }
                }
            }
            Ok(meta) if meta.is_dir() => {
                if component_count <= MAX_INDEX_DEPTH {
                    let files = fs_ops::list_files(path);
                    let mut state = lock(&self.state);
                    if state.root.as_deref() == Some(root.as_str()) {
                        for file in files {
                            add_file(&mut state, &file);
                        }
                    }
                }
            }
            _ => {
                let mut state = lock(&self.state);
                if state.root.as_deref() == Some(root.as_str()) {
                    remove_under(&mut state, path);
                }
            }
        }
    }
}

fn lock(mutex: &Mutex<IndexState>) -> MutexGuard<'_, IndexState> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn add_file(state: &mut IndexState, path: &str) {
    if state.files.len() >= MAX_INDEX_FILES {
        return;
    }
    if state.set.insert(path.to_string()) {
        state.files.push(path.to_string());
    }
}

fn remove_under(state: &mut IndexState, target: &str) {
    let prefix_backslash = format!("{target}\\");
    let prefix_slash = format!("{target}/");
    let files = std::mem::take(&mut state.files);
    let mut kept: Vec<String> = Vec::with_capacity(files.len());
    for file in files {
        if file == target || file.starts_with(&prefix_backslash) || file.starts_with(&prefix_slash) {
            state.set.remove(&file);
        } else {
            kept.push(file);
        }
    }
    state.files = kept;
}
