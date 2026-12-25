use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::debug::DebugService;
use crate::index::WorkspaceIndex;
use crate::lsp::LspService;
use crate::settings::SettingsStore;
use crate::terminal::TerminalManager;
use crate::watcher::WorkspaceWatcher;
use crate::window_state::WindowState;
use crate::workspace::WorkspaceStore;

/// State shared by every Tauri command.
pub struct AppState {
    /// Veylora's user-data folder (`<config>/Veylora`), the same folder the
    /// previous shell used so settings, recents and window bounds carry over.
    pub user_data: PathBuf,
    pub window_state_file: PathBuf,
    pub window_state: Mutex<WindowState>,
    pub last_maximized: AtomicBool,
    pub workspace: Mutex<WorkspaceStore>,
    pub settings: Mutex<SettingsStore>,
    pub launch_folder: Mutex<Option<String>>,
    pub zoom_level: Mutex<f64>,
    /// Incremental quick-open index of the open workspace.
    pub index: Arc<WorkspaceIndex>,
    /// Recursive file watcher of the open workspace.
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    /// Native terminal sessions running in pty child processes.
    pub terminals: Arc<Mutex<TerminalManager>>,
    /// Language server processes and their JSON-RPC connections.
    pub lsp: Arc<LspService>,
    /// Debug adapter and Node inspector sessions.
    pub debug: Arc<DebugService>,
}
