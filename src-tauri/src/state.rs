use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use crate::settings::SettingsStore;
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
}
