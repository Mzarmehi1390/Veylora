use notify::{recommended_watcher, Event, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;

const DEBOUNCE: Duration = Duration::from_millis(140);
const MAX_WATCH_DEPTH: usize = 24;
const GIT_CHANGED_DELAY_MS: u64 = 500;

static GIT_GENERATION: AtomicU64 = AtomicU64::new(0);

/// A running recursive watch of the open workspace. Dropping it stops the
/// underlying OS watch; `stop` also asks the debounce thread to exit.
pub struct WorkspaceWatcher {
    stop: Arc<AtomicBool>,
    _watcher: notify::RecommendedWatcher,
}

impl WorkspaceWatcher {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Starts watching `root` recursively. File system events are coalesced for
/// 140 ms (matching the previous watcher) and then delivered as one
/// `fs:changed` event carrying every changed path.
pub fn start(app: &AppHandle, root: &str) -> Option<WorkspaceWatcher> {
    let root_path = PathBuf::from(root);
    let filter_root = root_path.clone();
    let (tx, rx) = mpsc::channel::<String>();
    let mut watcher = recommended_watcher(move |result: Result<Event, notify::Error>| {
        let Ok(event) = result else {
            return;
        };
        for path in event.paths {
            if is_relevant(&path, &filter_root) {
                let _ = tx.send(path.to_string_lossy().to_string());
            }
        }
    })
    .ok()?;
    if watcher.watch(&root_path, RecursiveMode::Recursive).is_err() {
        return None;
    }

    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = Arc::clone(&stop);
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut pending: HashSet<String> = HashSet::new();
        'outer: while !stop_thread.load(Ordering::Relaxed) {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(path) => {
                    pending.insert(path);
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            }
            loop {
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(path) => {
                        pending.insert(path);
                    }
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => break 'outer,
                }
            }
            if pending.is_empty() {
                continue;
            }
            let paths: Vec<String> = pending.drain().collect();
            flush(&handle, paths);
        }
    });

    Some(WorkspaceWatcher {
        stop,
        _watcher: watcher,
    })
}

fn is_relevant(path: &Path, root: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut depth = 0usize;
    for component in relative.components() {
        let name = component.as_os_str().to_string_lossy();
        if name == "node_modules" || name == ".git" {
            return false;
        }
        depth += 1;
    }
    depth <= MAX_WATCH_DEPTH
}

fn flush(app: &AppHandle, paths: Vec<String>) {
    let state = app.state::<AppState>();
    state.index.apply_paths(&paths);

    let settings_changed = paths.iter().any(|path| {
        path.replace('\\', "/")
            .to_ascii_lowercase()
            .ends_with("/.vscode/settings.json")
    });
    if settings_changed {
        let settings = match state.settings.lock() {
            Ok(mut store) => store.reload_workspace(),
            Err(poisoned) => poisoned.into_inner().reload_workspace(),
        };
        let _ = app.emit("settings:changed", &settings);
    }

    let _ = app.emit("fs:changed", &paths);
    schedule_git_changed(app);
}

/// Git views refresh on `git:changed`; coalesce bursts the same way the
/// previous watcher did (500 ms).
fn schedule_git_changed(app: &AppHandle) {
    let generation = GIT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(GIT_CHANGED_DELAY_MS));
        if GIT_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let _ = handle.emit("git:changed", ());
    });
}
