use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::ai::AiService;
use crate::debug::DebugService;
use crate::extensions::ExtensionsService;
use crate::history::LocalHistoryService;
use crate::index::WorkspaceIndex;
use crate::lsp::LspService;
use crate::perf::PerfService;
use crate::remote::RemoteService;
use crate::settings::SettingsStore;
use crate::tasks::TasksService;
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
    /// Recursive file watchers of the open workspace roots.
    pub watcher: Mutex<Vec<WorkspaceWatcher>>,
    /// Native terminal sessions running in pty child processes.
    pub terminals: Arc<Mutex<TerminalManager>>,
    /// Language server processes and their JSON-RPC connections.
    pub lsp: Arc<LspService>,
    /// Debug adapter and Node inspector sessions.
    pub debug: Arc<DebugService>,
    /// Snapshots captured before files are overwritten.
    pub history: Arc<LocalHistoryService>,
    /// Workspace tasks (tasks.json, package scripts and detected builds).
    pub tasks: Arc<TasksService>,
    /// Streaming chat completions for the AI assistant.
    pub ai: Arc<AiService>,
    /// Installed extensions and the lazy Node extension host sidecar.
    pub extensions: Arc<ExtensionsService>,
    /// Startup timings, memory diagnostics and benchmark mode.
    pub perf: Arc<PerfService>,
    /// SSH profiles, the active remote session and automatic reconnect.
    pub remote: Arc<RemoteService>,
}
