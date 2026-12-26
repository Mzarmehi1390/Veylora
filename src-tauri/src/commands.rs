use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::debug::{
    self, DebugBreakpoint, DebugEvaluateResult, DebugScope, DebugSessionInfo, DebugVariable,
};
use crate::fs_ops::{self, BinaryResult, FileEntry, FileStat, ReadFileResult, WriteResult};
use crate::git::{
    self, BlameEntry, GitBranchListing, GitBranches, GitCommitDetails, GitDiff, GitLogEntry,
    GitOperationResult, GitStashEntry, GitStatus,
};
use crate::index::WorkspaceIndex;
use crate::json_store::write_json;
use crate::history::LocalHistoryEntry;
use crate::lsp::{self, LspRequestOptions, LspServerStatus};
use crate::remote::{RemoteProfile, RemoteProfileInput, RemoteStatus};
use crate::search::{self, ReplaceResponse, SearchOptions, SearchResponse};
use crate::settings::{SettingsScopeInfo, SettingsStore};
use crate::state::AppState;
use crate::tasks::{TaskDefinition, TaskRunInfo};
use crate::terminal::{self, TerminalCreateOptions, TerminalEvent, TerminalInfo, TerminalProfile};
use crate::window_state;
use crate::workspace::{
    RecentFolder, WorkspaceInfo, WorkspaceRoot, WorkspaceStore,
};

const WINDOW_LABEL: &str = "main";
const BACKGROUND: tauri::window::Color = tauri::window::Color(11, 13, 18, 255);

/* -------------------------------------------------------------------------- */
/* Bootstrap                                                                  */
/* -------------------------------------------------------------------------- */

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let user_data = match std::env::var("VEYLORA_USER_DATA") {
        Ok(value) if !value.trim().is_empty() => PathBuf::from(value),
        _ => app.path().config_dir()?.join("Veylora"),
    };
    std::fs::create_dir_all(&user_data)?;

    let window_state_file = user_data.join("window-state.json");
    let mut state = window_state::load(&window_state_file);
    window_state::ensure_on_screen(app.handle(), &mut state);

    let workspace = WorkspaceStore::load(&user_data);
    let settings = SettingsStore::load(&user_data);
    let args: Vec<String> = std::env::args().collect();
    let launch_folder = parse_workspace_argument(
        args.iter().skip(1).cloned(),
        &std::env::current_dir().unwrap_or_default(),
    );
    let benchmark_report = parse_benchmark_report(args.iter().skip(1).cloned());

    let width = state.width;
    let height = state.height;
    let position_x = state.x;
    let position_y = state.y;
    let maximized = state.maximized;
    let lsp_service = Arc::new(lsp::LspService::new(app.handle().clone()));
    let debug_service = debug::DebugService::new(app.handle().clone());
    let history_service = Arc::new(crate::history::LocalHistoryService::new(&user_data));
    let tasks_service = Arc::new(crate::tasks::TasksService::new(app.handle().clone()));
    let ai_service = Arc::new(crate::ai::AiService::new(app.handle().clone()));
    let extensions_service = Arc::new(crate::extensions::ExtensionsService::new(
        app.handle().clone(),
        &user_data,
    ));
    let perf_service = Arc::new(crate::perf::PerfService::new(
        app.handle().clone(),
        benchmark_report,
    ));
    let remote_service = crate::remote::RemoteService::new(app.handle().clone(), &user_data);

    app.manage(AppState {
        user_data,
        window_state_file,
        window_state: Mutex::new(state),
        last_maximized: AtomicBool::new(maximized),
        workspace: Mutex::new(workspace),
        settings: Mutex::new(settings),
        launch_folder: Mutex::new(launch_folder),
        zoom_level: Mutex::new(0.0),
        index: WorkspaceIndex::new(),
        watcher: Mutex::new(Vec::new()),
        terminals: Arc::new(Mutex::new(terminal::TerminalManager::new())),
        lsp: lsp_service,
        debug: debug_service,
        history: history_service,
        tasks: tasks_service,
        ai: ai_service,
        extensions: extensions_service,
        perf: perf_service,
        remote: remote_service,
    });

    create_main_window(app, width, height, position_x, position_y, maximized)?;
    Ok(())
}

fn parse_benchmark_report<I: IntoIterator<Item = String>>(args: I) -> Option<PathBuf> {
    let mut iter = args.into_iter();
    while let Some(argument) = iter.next() {
        if argument == "--benchmark-report" {
            return iter.next().map(PathBuf::from);
        }
        if let Some(value) = argument.strip_prefix("--benchmark-report=") {
            if !value.is_empty() {
                return Some(PathBuf::from(value));
            }
        }
    }
    None
}

fn create_main_window(
    app: &tauri::App,
    width: f64,
    height: f64,
    position_x: Option<f64>,
    position_y: Option<f64>,
    maximized: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Veylora")
    .inner_size(width, height)
    .min_inner_size(760.0, 480.0)
    .decorations(false)
    .visible(false)
    .background_color(BACKGROUND)
    .enable_clipboard_access()
    .zoom_hotkeys_enabled(false)
    .browser_accelerator_keys(false);

    if let (Some(x), Some(y)) = (position_x, position_y) {
        builder = builder.position(x, y);
    }
    if maximized {
        builder = builder.maximized(true);
    }

    let opener_handle = handle.clone();
    let page_handle = handle.clone();
    let window = builder
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let _ = window.show();
                if !maximized {
                    let _ = window.set_focus();
                }
                page_handle.state::<AppState>().perf.page_loaded();
            }
        })
        .on_new_window(move |url, _features| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = opener_handle.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_navigation(|url| {
            url.scheme() == "tauri"
                || url.host_str() == Some("tauri.localhost")
                || (cfg!(dev) && matches!(url.host_str(), Some("localhost") | Some("127.0.0.1")))
        })
        .build()?;

    handle.state::<AppState>().perf.window_created();
    let window_handle = handle.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            let state = window_handle.state::<AppState>();
            if let Some(win) = window_handle.get_webview_window(WINDOW_LABEL) {
                let is_maximized = win.is_maximized().unwrap_or(false);
                let previous = state.last_maximized.swap(is_maximized, Ordering::SeqCst);
                if previous != is_maximized {
                    let _ = window_handle.emit("window:maximize-changed", is_maximized);
                }
            }
            schedule_window_state_save(&window_handle);
        }
        WindowEvent::Moved(_) => schedule_window_state_save(&window_handle),
        WindowEvent::Focused(focused) => {
            let _ = window_handle.emit("window:focus-changed", *focused);
        }
        WindowEvent::CloseRequested { .. } => save_window_state(&window_handle),
        _ => {}
    });

    Ok(())
}

fn schedule_window_state_save(handle: &AppHandle) {
    let handle = handle.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        save_window_state(&handle);
    });
}

fn save_window_state(handle: &AppHandle) {
    let Some(window) = handle.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let state = handle.state::<AppState>();
    let snapshot = window_state::capture(&window, &state.window_state);
    let value = serde_json::to_value(&snapshot).unwrap_or(Value::Null);
    let _ = write_json(&state.window_state_file, &value);
}

/**
 * Finds the workspace folder an invocation asks for (`veylora .`,
 * `veylora C:\src`, or a shortcut with a folder argument).
 */
pub fn parse_workspace_argument<I: IntoIterator<Item = String>>(
    args: I,
    cwd: &Path,
) -> Option<String> {
    for argument in args {
        if argument.is_empty() || argument.starts_with('-') {
            continue;
        }
        if argument.to_ascii_lowercase().ends_with(".exe") {
            continue;
        }
        let candidate = PathBuf::from(&argument);
        let resolved = if candidate.is_absolute() {
            candidate
        } else {
            cwd.join(candidate)
        };
        if resolved.is_dir() {
            let absolute = std::path::absolute(&resolved).unwrap_or(resolved);
            return Some(absolute.to_string_lossy().to_string());
        }
    }
    None
}

pub fn handle_second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let folder = parse_workspace_argument(args.into_iter().skip(1), Path::new(&cwd));
    if let Some(folder) = folder {
        let _ = app.emit("menu:command", format!("open-folder:{folder}"));
    }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(WINDOW_LABEL)
        .ok_or_else(|| "The main window is not open.".to_string())
}

pub fn platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

fn home_dir(app: &AppHandle) -> String {
    app.path()
        .home_dir()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn emit_settings(app: &AppHandle, settings: &Value) {
    let _ = app.emit("settings:changed", settings);
}

fn emit_workspace(app: &AppHandle, root: Option<&str>) {
    let _ = app.emit("workspace:changed", root);
}

fn lock_error(context: &str) -> String {
    format!("{context} is unavailable.")
}

fn stop_workspace_watching(state: &State<'_, AppState>) {
    if let Ok(mut guard) = state.watcher.lock() {
        for watcher in guard.drain(..) {
            watcher.stop();
        }
    }
}

fn file_path_string(path: Option<tauri_plugin_dialog::FilePath>) -> Option<String> {
    let path = path?;
    match path {
        tauri_plugin_dialog::FilePath::Path(value) => Some(value.to_string_lossy().to_string()),
        tauri_plugin_dialog::FilePath::Url(url) => url
            .to_file_path()
            .ok()
            .map(|value| value.to_string_lossy().to_string()),
    }
}

/* -------------------------------------------------------------------------- */
/* App                                                                        */
/* -------------------------------------------------------------------------- */

#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    tauri: String,
    webview: String,
    platform: String,
    home: String,
}

#[tauri::command]
pub fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        tauri: tauri::VERSION.to_string(),
        webview: tauri::webview_version().unwrap_or_default(),
        platform: platform_name().to_string(),
        home: home_dir(&app),
    }
}

#[tauri::command]
pub fn app_get_path(app: AppHandle, name: String) -> String {
    let paths = app.path();
    let resolved = match name.as_str() {
        "home" => paths.home_dir().ok(),
        "userData" => Some(app.state::<AppState>().user_data.clone()),
        "logs" => Some(app.state::<AppState>().user_data.join("logs")),
        "desktop" => paths.desktop_dir().ok(),
        "documents" => paths.document_dir().ok(),
        _ => paths.home_dir().ok(),
    };
    resolved
        .or_else(|| paths.home_dir().ok())
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[tauri::command]
pub fn app_open_external(app: AppHandle, url: String) {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:") {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

#[tauri::command]
pub fn app_show_item_in_folder(app: AppHandle, path: String) {
    let _ = app.opener().reveal_item_in_dir(path);
}

#[tauri::command]
pub fn app_take_launch_folder(state: State<'_, AppState>) -> Option<String> {
    match state.launch_folder.lock() {
        Ok(mut slot) => slot.take(),
        Err(poisoned) => poisoned.into_inner().take(),
    }
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn app_relaunch(app: AppHandle) {
    app.restart();
}

/* -------------------------------------------------------------------------- */
/* Window controls                                                            */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub fn window_minimize(app: AppHandle) -> Result<(), String> {
    main_window(&app)?.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    let window = main_window(&app)?;
    let result = if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
    } else {
        window.maximize()
    };
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_close(app: AppHandle) -> Result<(), String> {
    main_window(&app)?.close().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_is_maximized(app: AppHandle) -> bool {
    main_window(&app)
        .map(|window| window.is_maximized().unwrap_or(false))
        .unwrap_or(false)
}

#[tauri::command]
pub fn window_set_fullscreen(app: AppHandle, value: bool) -> bool {
    let Ok(window) = main_window(&app) else {
        return false;
    };
    let _ = window.set_fullscreen(value);
    window.is_fullscreen().unwrap_or(false)
}

#[tauri::command]
pub fn window_is_fullscreen(app: AppHandle) -> bool {
    main_window(&app)
        .map(|window| window.is_fullscreen().unwrap_or(false))
        .unwrap_or(false)
}

#[tauri::command]
pub fn window_zoom(app: AppHandle, state: State<'_, AppState>, delta: f64) -> f64 {
    let mut level = match state.zoom_level.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    *level = (*level + delta).clamp(-3.0, 5.0);
    if let Ok(window) = main_window(&app) {
        let _ = window.set_zoom(1.2f64.powf(*level));
    }
    *level
}

#[tauri::command]
pub fn window_reset_zoom(app: AppHandle, state: State<'_, AppState>) {
    if let Ok(mut level) = state.zoom_level.lock() {
        *level = 0.0;
    }
    if let Ok(window) = main_window(&app) {
        let _ = window.set_zoom(1.0);
    }
}

/* -------------------------------------------------------------------------- */
/* Dialogs (native file pickers; message boxes are rendered by the bridge)    */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn dialog_open_folder(app: AppHandle) -> Option<String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open Folder")
        .blocking_pick_folder();
    file_path_string(picked)
}

#[tauri::command]
pub async fn dialog_open_file(app: AppHandle) -> Option<String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open File")
        .blocking_pick_file();
    file_path_string(picked)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SaveFileOptions {
    default_path: Option<String>,
    filters: Option<Vec<SaveFilter>>,
}

#[derive(Deserialize)]
pub struct SaveFilter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
pub async fn dialog_save_file(app: AppHandle, options: Option<SaveFileOptions>) -> Option<String> {
    let mut dialog = app.dialog().file();
    if let Some(options) = options {
        if let Some(default_path) = options.default_path {
            let path = PathBuf::from(default_path);
            if let Some(parent) = path.parent() {
                if !parent.as_os_str().is_empty() {
                    dialog = dialog.set_directory(parent);
                }
            }
            if let Some(name) = path.file_name() {
                dialog = dialog.set_file_name(name.to_string_lossy().to_string());
            }
        }
        if let Some(filters) = options.filters {
            for filter in filters {
                let extensions: Vec<&str> =
                    filter.extensions.iter().map(|value| value.as_str()).collect();
                dialog = dialog.add_filter(filter.name, &extensions);
            }
        }
    }
    file_path_string(dialog.blocking_save_file())
}

/* -------------------------------------------------------------------------- */
/* Workspace                                                                  */
/* -------------------------------------------------------------------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    recent_folders: Vec<RecentFolder>,
    last_folder: Option<String>,
    last_workspace: Option<WorkspaceInfo>,
    settings: Value,
    version: String,
    platform: String,
    home: String,
}

async fn validate_workspace_roots(
    state: &State<'_, AppState>,
    roots: Vec<WorkspaceRoot>,
) -> Result<Vec<WorkspaceRoot>, String> {
    let mut validated: Vec<WorkspaceRoot> = Vec::new();
    for root in roots {
        let (path, name) = if crate::remote::is_virtual(&root.path) {
            let service = state.remote.clone();
            let requested = root.path.clone();
            let normalized =
                tauri::async_runtime::spawn_blocking(move || service.prepare_workspace(&requested))
                    .await
                    .map_err(|error| error.to_string())??;
            let name = if root.name.trim().is_empty() {
                crate::workspace::root_display_name(&normalized)
            } else {
                root.name.trim().to_string()
            };
            (normalized, name)
        } else {
            let path = PathBuf::from(root.path.trim());
            let is_directory = std::fs::metadata(&path)
                .map(|meta| meta.is_dir())
                .unwrap_or(false);
            if !is_directory {
                return Err(format!("Folder does not exist: {}", root.path));
            }
            let resolved = std::path::absolute(&path)
                .map_err(|error| error.to_string())?
                .to_string_lossy()
                .to_string();
            let name = if root.name.trim().is_empty() {
                crate::workspace::root_display_name(&resolved)
            } else {
                root.name.trim().to_string()
            };
            (resolved, name)
        };
        if !validated.iter().any(|entry| entry.path == path) {
            validated.push(WorkspaceRoot { path, name });
        }
    }
    if validated.is_empty() {
        return Err("A workspace needs at least one folder.".to_string());
    }
    Ok(validated)
}

fn apply_workspace_runtime(
    app: &AppHandle,
    state: &State<'_, AppState>,
    info: &WorkspaceInfo,
    previous_roots: &[String],
) -> Result<(), String> {
    let new_paths: Vec<String> = info.roots.iter().map(|root| root.path.clone()).collect();
    let had_remote = previous_roots
        .iter()
        .any(|root| crate::remote::is_virtual(root));
    let has_remote = new_paths
        .iter()
        .any(|root| crate::remote::is_virtual(root));
    if had_remote && !has_remote {
        state.remote.disconnect();
    }

    emit_workspace(
        app,
        if info.roots.is_empty() {
            None
        } else {
            Some(info.root.as_str())
        },
    );
    state.lsp.reset();
    stop_workspace_watching(state);
    let local_roots: Vec<String> = new_paths
        .iter()
        .filter(|root| !crate::remote::is_virtual(root))
        .cloned()
        .collect();
    let mut watchers = Vec::new();
    for root in &local_roots {
        if let Some(watcher) = crate::watcher::start(app, root) {
            watchers.push(watcher);
        }
    }
    if let Ok(mut guard) = state.watcher.lock() {
        *guard = watchers;
    }
    state.index.reset(local_roots);

    let settings = {
        let mut store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.set_workspace_root(Some(info.root.clone()));
        store.get()
    };
    emit_settings(app, &settings);
    state.extensions.sync_context(&settings, Some(&info.root));
    Ok(())
}

#[tauri::command]
pub async fn workspace_bootstrap(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Bootstrap, String> {
    let (recent_folders, last_folder, last_workspace) = {
        let workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        (
            workspace.recent(),
            workspace.last_folder(),
            workspace.last_workspace(),
        )
    };
    let settings = {
        let store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.get()
    };
    Ok(Bootstrap {
        recent_folders,
        last_folder,
        last_workspace,
        settings,
        version: app.package_info().version.to_string(),
        platform: platform_name().to_string(),
        home: home_dir(&app),
    })
}

#[tauri::command]
pub async fn workspace_open(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: Option<String>,
) -> Result<Option<WorkspaceInfo>, String> {
    let target = match folder_path {
        Some(path) => path,
        None => {
            let picked = app
                .dialog()
                .file()
                .set_title("Open Folder")
                .blocking_pick_folder();
            match file_path_string(picked) {
                Some(path) => path,
                None => return Ok(None),
            }
        }
    };

    let previous_roots = workspace_roots_snapshot(&state);
    let info = if crate::remote::is_virtual(&target) {
        let service = state.remote.clone();
        let requested = target.clone();
        let normalized =
            tauri::async_runtime::spawn_blocking(move || service.prepare_workspace(&requested))
                .await
                .map_err(|error| error.to_string())??;
        let name = crate::workspace::root_display_name(&normalized);
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.open_remote(&normalized, &name)?
    } else {
        let path = PathBuf::from(&target);
        let is_file = std::fs::metadata(&path)
            .map(|meta| meta.is_file())
            .unwrap_or(false);
        if is_file {
            let file_path = std::path::absolute(&path)
                .map_err(|error| error.to_string())?
                .to_string_lossy()
                .to_string();
            let (name, roots) = crate::workspace::read_workspace_file(&file_path)?;
            let roots = validate_workspace_roots(&state, roots).await?;
            let mut workspace = state
                .workspace
                .lock()
                .map_err(|_| lock_error("Workspace state"))?;
            workspace.open_workspace(&file_path, &name, roots, None)?
        } else {
            let mut workspace = state
                .workspace
                .lock()
                .map_err(|_| lock_error("Workspace state"))?;
            workspace.open(&target)?
        }
    };
    apply_workspace_runtime(&app, &state, &info, &previous_roots)?;
    Ok(Some(info))
}

#[tauri::command]
pub async fn workspace_restore(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<WorkspaceInfo>, String> {
    let saved = {
        let workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.last_workspace()
    };
    let Some(saved) = saved else {
        return Ok(None);
    };
    let previous_roots = workspace_roots_snapshot(&state);
    let info = if let Some(file_path) = saved.workspace_file.clone() {
        if !Path::new(&file_path).is_file() {
            return Err(format!("Workspace file no longer exists: {file_path}"));
        }
        let (name, roots) = crate::workspace::read_workspace_file(&file_path)?;
        let roots = validate_workspace_roots(&state, roots).await?;
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.open_workspace(&file_path, &name, roots, saved.active_root.clone())?
    } else {
        let roots = if saved.roots.is_empty() {
            vec![WorkspaceRoot {
                path: saved.root.clone(),
                name: saved.name.clone(),
            }]
        } else {
            saved.roots.clone()
        };
        let roots = validate_workspace_roots(&state, roots).await?;
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        if roots.len() == 1 && crate::remote::is_virtual(&roots[0].path) {
            workspace.open_remote(&roots[0].path, &roots[0].name)?
        } else if roots.len() == 1 {
            workspace.open(&roots[0].path)?
        } else {
            workspace.restore_roots(roots, saved.active_root.clone(), saved.name.clone())?
        }
    };
    apply_workspace_runtime(&app, &state, &info, &previous_roots)?;
    Ok(Some(info))
}

#[tauri::command]
pub fn workspace_create_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<WorkspaceInfo, String> {
    if crate::remote::is_virtual(&file_path) {
        return Err("Workspace files must be saved on this device.".to_string());
    }
    let absolute = std::path::absolute(PathBuf::from(file_path.trim()))
        .map_err(|error| error.to_string())?
        .to_string_lossy()
        .to_string();
    let mut workspace = state
        .workspace
        .lock()
        .map_err(|_| lock_error("Workspace state"))?;
    workspace.save_as_workspace_file(&absolute)
}

#[tauri::command]
pub async fn workspace_add_root(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<WorkspaceInfo, String> {
    let previous_roots = workspace_roots_snapshot(&state);
    if previous_roots.is_empty() {
        return Err("Open a folder first.".to_string());
    }
    let validated = validate_workspace_roots(
        &state,
        vec![WorkspaceRoot {
            path: folder_path,
            name: String::new(),
        }],
    )
    .await?;
    let root = validated
        .into_iter()
        .next()
        .ok_or_else(|| "No folder was selected.".to_string())?;
    let info = {
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.add_root(root)?
    };
    apply_workspace_runtime(&app, &state, &info, &previous_roots)?;
    Ok(info)
}

#[tauri::command]
pub async fn workspace_remove_root(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<WorkspaceInfo, String> {
    let previous_roots = workspace_roots_snapshot(&state);
    let info = {
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.remove_root(&folder_path)?
    };
    apply_workspace_runtime(&app, &state, &info, &previous_roots)?;
    Ok(info)
}

#[tauri::command]
pub fn workspace_set_active_root(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<WorkspaceInfo, String> {
    let mut workspace = state
        .workspace
        .lock()
        .map_err(|_| lock_error("Workspace state"))?;
    workspace.set_active_root(&folder_path)
}

#[tauri::command]
pub async fn workspace_close(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let previous_roots = workspace_roots_snapshot(&state);
    {
        let mut workspace = state
            .workspace
            .lock()
            .map_err(|_| lock_error("Workspace state"))?;
        workspace.close();
    }
    if previous_roots
        .iter()
        .any(|root| crate::remote::is_virtual(root))
    {
        state.remote.disconnect();
    }
    emit_workspace(&app, None);
    state.lsp.reset();
    stop_workspace_watching(&state);
    state.index.reset(Vec::new());

    let settings = {
        let mut store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.set_workspace_root(None);
        store.get()
    };
    emit_settings(&app, &settings);
    state.extensions.sync_context(&settings, None);
    Ok(())
}

#[tauri::command]
pub fn workspace_get_root(state: State<'_, AppState>) -> Option<String> {
    match state.workspace.lock() {
        Ok(workspace) => workspace.root(),
        Err(poisoned) => poisoned.into_inner().root(),
    }
}

#[tauri::command]
pub fn workspace_recent(state: State<'_, AppState>) -> Vec<RecentFolder> {
    match state.workspace.lock() {
        Ok(workspace) => workspace.recent(),
        Err(poisoned) => poisoned.into_inner().recent(),
    }
}

#[tauri::command]
pub async fn workspace_remove_recent(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<(), String> {
    let mut workspace = state
        .workspace
        .lock()
        .map_err(|_| lock_error("Workspace state"))?;
    workspace.remove_recent(&folder_path)
}

#[tauri::command]
pub async fn workspace_list_files(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let roots = workspace_roots_snapshot(&state);
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    let index = state.index.clone();
    let service = state.remote.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>, String> {
        let mut files = index.list_files();
        for root in roots {
            if crate::remote::is_virtual(&root) {
                files.extend(service.list_files(&root)?);
            }
        }
        files.sort();
        files.dedup();
        Ok(files)
    })
    .await
    .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* Remote SSH workspaces                                                      */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub fn remote_profiles(state: State<'_, AppState>) -> Vec<RemoteProfile> {
    state.remote.profiles()
}

#[tauri::command]
pub fn remote_status(state: State<'_, AppState>) -> RemoteStatus {
    state.remote.status()
}

#[tauri::command]
pub fn remote_save_profile(
    state: State<'_, AppState>,
    profile: RemoteProfileInput,
) -> Result<RemoteProfile, String> {
    state.remote.save_profile(profile)
}

#[tauri::command]
pub fn remote_delete_profile(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.remote.delete_profile(&id)
}

#[tauri::command]
pub async fn remote_connect(
    state: State<'_, AppState>,
    profile_id: String,
    path: Option<String>,
) -> Result<String, String> {
    let service = state.remote.clone();
    tauri::async_runtime::spawn_blocking(move || service.connect(&profile_id, path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn remote_disconnect(state: State<'_, AppState>) {
    state.remote.disconnect();
}

#[tauri::command]
pub async fn remote_reconnect(state: State<'_, AppState>) -> Result<RemoteStatus, String> {
    let service = state.remote.clone();
    tauri::async_runtime::spawn_blocking(move || service.reconnect_now())
        .await
        .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn search_run(
    state: State<'_, AppState>,
    options: SearchOptions,
) -> Result<SearchResponse, String> {
    let roots = workspace_roots_snapshot(&state);
    if roots.is_empty() {
        return Ok(search::empty_response());
    }
    let service = state.remote.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<SearchResponse, String> {
        let started = std::time::Instant::now();
        let max_budget = options.max_results.unwrap_or(2000).max(1);
        let mut combined = search::empty_response();
        for root in roots {
            if combined.total_matches >= max_budget {
                combined.truncated = true;
                break;
            }
            let mut part_options = options.clone();
            part_options.max_results = Some(max_budget.saturating_sub(combined.total_matches));
            let part = if crate::remote::is_virtual(&root) {
                service.search(&root, &part_options)?
            } else {
                search::search(&root, &part_options)?
            };
            combined.truncated |= part.truncated;
            combined.total_matches += part.total_matches;
            combined.files.extend(part.files);
        }
        combined
            .files
            .sort_by(|left, right| left.path.cmp(&right.path));
        combined.total_files = combined.files.len();
        combined.took_ms = started.elapsed().as_millis() as u64;
        Ok(combined)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn search_replace_all(
    state: State<'_, AppState>,
    options: SearchOptions,
) -> Result<ReplaceResponse, String> {
    let roots = workspace_roots_snapshot(&state);
    if roots.is_empty() {
        return Ok(search::empty_replace_response());
    }
    let service = state.remote.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<ReplaceResponse, String> {
        let mut files_changed = 0usize;
        let mut replacements = 0usize;
        for root in roots {
            let part = if crate::remote::is_virtual(&root) {
                service.replace_all(&root, &options)?
            } else {
                search::replace_all(&root, &options)?
            };
            files_changed += part.files_changed;
            replacements += part.replacements;
        }
        Ok(ReplaceResponse {
            files_changed,
            replacements,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* File system                                                                */
/* -------------------------------------------------------------------------- */

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct WriteOptions {
    eol: Option<String>,
    bom: Option<bool>,
}

#[tauri::command]
pub async fn fs_read_dir(path: String) -> Result<Vec<FileEntry>, String> {
    if crate::remote::is_virtual(&path) {
        let service = crate::remote::service()
            .ok_or_else(|| "Remote service is unavailable.".to_string())?;
        return tauri::async_runtime::spawn_blocking(move || service.fs_read_dir(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::read_dir(&path)
}

#[tauri::command]
pub async fn fs_read_file(path: String) -> Result<ReadFileResult, String> {
    if crate::remote::is_virtual(&path) {
        let service = crate::remote::service()
            .ok_or_else(|| "Remote service is unavailable.".to_string())?;
        return tauri::async_runtime::spawn_blocking(move || service.fs_read_file(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::read_file(&path)
}

#[tauri::command]
pub async fn fs_read_binary(path: String) -> Result<BinaryResult, String> {
    if crate::remote::is_virtual(&path) {
        let service = crate::remote::service()
            .ok_or_else(|| "Remote service is unavailable.".to_string())?;
        return tauri::async_runtime::spawn_blocking(move || service.fs_read_binary(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::read_binary(&path)
}

#[tauri::command]
pub async fn fs_write_file(
    state: State<'_, AppState>,
    path: String,
    content: String,
    options: Option<WriteOptions>,
) -> Result<WriteResult, String> {
    let (eol, bom) = match options {
        Some(options) => (options.eol, options.bom),
        None => (None, None),
    };
    if crate::remote::is_virtual(&path) {
        let service = state.remote.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            service.fs_write_file(&path, &content, eol.as_deref(), bom)
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    let root = workspace_root_snapshot(&state);
    let history = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || {
        history.capture_before_write(root.as_deref(), &path);
        fs_ops::write_file(&path, &content, eol.as_deref(), bom)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn fs_create_file(
    state: State<'_, AppState>,
    path: String,
    content: Option<String>,
) -> Result<(), String> {
    if crate::remote::is_virtual(&path) {
        let service = state.remote.clone();
        let content = content.unwrap_or_default();
        return tauri::async_runtime::spawn_blocking(move || service.fs_create_file(&path, &content))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::create_file(&path, &content.unwrap_or_default())?;
    state.index.apply_paths(&[path]);
    Ok(())
}

#[tauri::command]
pub async fn fs_create_dir(state: State<'_, AppState>, path: String) -> Result<(), String> {
    if crate::remote::is_virtual(&path) {
        let service = state.remote.clone();
        return tauri::async_runtime::spawn_blocking(move || service.fs_create_dir(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::create_dir(&path)?;
    state.index.apply_paths(&[path]);
    Ok(())
}

#[tauri::command]
pub async fn fs_rename(state: State<'_, AppState>, from: String, to: String) -> Result<(), String> {
    if crate::remote::is_virtual(&from) || crate::remote::is_virtual(&to) {
        let service = state.remote.clone();
        return tauri::async_runtime::spawn_blocking(move || service.fs_rename(&from, &to))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::rename(&from, &to)?;
    state.index.apply_paths(&[from, to]);
    Ok(())
}

#[tauri::command]
pub async fn fs_delete(state: State<'_, AppState>, path: String) -> Result<(), String> {
    if crate::remote::is_virtual(&path) {
        let service = state.remote.clone();
        return tauri::async_runtime::spawn_blocking(move || service.fs_delete(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::delete(&path)?;
    state.index.apply_paths(&[path]);
    Ok(())
}

#[tauri::command]
pub async fn fs_exists(path: String) -> bool {
    if crate::remote::is_virtual(&path) {
        let Some(service) = crate::remote::service() else {
            return false;
        };
        return tauri::async_runtime::spawn_blocking(move || service.fs_exists(&path))
            .await
            .unwrap_or(false);
    }
    fs_ops::exists(&path)
}

#[tauri::command]
pub async fn fs_stat(path: String) -> Result<FileStat, String> {
    if crate::remote::is_virtual(&path) {
        let service =
            crate::remote::service().ok_or_else(|| "Remote service is unavailable.".to_string())?;
        return tauri::async_runtime::spawn_blocking(move || service.fs_stat(&path))
            .await
            .map_err(|error| error.to_string())?;
    }
    fs_ops::stat(&path)
}

#[tauri::command]
pub fn fs_copy_path(app: AppHandle, path: String) -> Result<(), String> {
    app.clipboard()
        .write_text(path)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn fs_reveal(app: AppHandle, path: String) {
    if crate::remote::is_virtual(&path) {
        return;
    }
    let _ = app.opener().reveal_item_in_dir(path);
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<Value, String> {
    let store = state
        .settings
        .lock()
        .map_err(|_| lock_error("Settings"))?;
    Ok(store.get())
}

#[tauri::command]
pub async fn settings_update(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: Value,
    target: Option<String>,
) -> Result<Value, String> {
    let target = target.unwrap_or_else(|| "user".to_string());
    let settings = {
        let mut store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.update(&patch, &target)?
    };
    emit_settings(&app, &settings);
    let root = workspace_root_snapshot(&state);
    state.extensions.sync_context(&settings, root.as_deref());
    Ok(settings)
}

#[tauri::command]
pub async fn settings_scope(state: State<'_, AppState>) -> Result<SettingsScopeInfo, String> {
    let store = state
        .settings
        .lock()
        .map_err(|_| lock_error("Settings"))?;
    Ok(store.scope())
}

#[tauri::command]
pub async fn settings_reload_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let settings = {
        let mut store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.reload_workspace()
    };
    emit_settings(&app, &settings);
    let root = workspace_root_snapshot(&state);
    state.extensions.sync_context(&settings, root.as_deref());
    Ok(settings)
}

#[tauri::command]
pub async fn settings_open_file(
    app: AppHandle,
    state: State<'_, AppState>,
    target: Option<String>,
) -> Result<bool, String> {
    let scope = {
        let store = state
            .settings
            .lock()
            .map_err(|_| lock_error("Settings"))?;
        store.scope()
    };
    let workspace_target = target.as_deref() == Some("workspace");
    let file = if workspace_target {
        match scope.workspace_path {
            Some(path) => path,
            None => return Ok(false),
        }
    } else {
        scope.user_path
    };
    let path = PathBuf::from(&file);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    Ok(app.opener().open_path(file, None::<&str>).is_ok())
}

/* -------------------------------------------------------------------------- */
/* Terminal                                                                   */
/* -------------------------------------------------------------------------- */

/// Stops every terminal child process and background service when the app exits.
pub fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    {
        let mut manager = state
            .terminals
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        manager.kill_all();
    }
    state.tasks.terminate_all();
    state.ai.abort_all();
    state.extensions.dispose();
    state.lsp.reset();
    state.debug.dispose();
}

#[tauri::command]
pub async fn terminal_create(
    state: State<'_, AppState>,
    options: TerminalCreateOptions,
    on_event: Channel<TerminalEvent>,
) -> Result<TerminalInfo, String> {
    let manager = state.terminals.clone();
    tauri::async_runtime::spawn_blocking(move || terminal::create(&manager, options, on_event))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn terminal_profiles() -> Vec<TerminalProfile> {
    terminal::profiles()
}

#[tauri::command]
pub fn terminal_write(state: State<'_, AppState>, id: String, data: String) {
    let manager = state
        .terminals
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    manager.write(&id, &data);
}

#[tauri::command]
pub fn terminal_resize(state: State<'_, AppState>, id: String, cols: f64, rows: f64) {
    let manager = state
        .terminals
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    manager.resize(&id, cols, rows);
}

#[tauri::command]
pub fn terminal_kill(state: State<'_, AppState>, id: String) {
    let mut manager = state
        .terminals
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    manager.kill(&id);
}

#[tauri::command]
pub fn terminal_ack(state: State<'_, AppState>, id: String, bytes: usize) {
    let manager = state
        .terminals
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    manager.ack(&id, bytes);
}

/* -------------------------------------------------------------------------- */
/* Source control                                                             */
/* -------------------------------------------------------------------------- */

async fn with_git_root<T, F>(state: &State<'_, AppState>, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Option<&str>) -> Result<T, String> + Send + 'static,
{
    let root = workspace_active_root_snapshot(state);
    tauri::async_runtime::spawn_blocking(move || task(root.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn git_status(state: State<'_, AppState>) -> Result<GitStatus, String> {
    with_git_root(&state, |root| Ok(git::status(root))).await
}

#[tauri::command]
pub async fn git_diff(
    state: State<'_, AppState>,
    path: String,
    staged: Option<bool>,
) -> Result<GitDiff, String> {
    with_git_root(&state, move |root| {
        git::diff(root, &path, staged.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn git_blame(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<BlameEntry>, String> {
    with_git_root(&state, move |root| Ok(git::blame(root, &path))).await
}

#[tauri::command]
pub async fn git_staged_diff(state: State<'_, AppState>) -> Result<String, String> {
    with_git_root(&state, |root| Ok(git::staged_diff(root))).await
}

#[tauri::command]
pub async fn git_stage(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), String> {
    with_git_root(&state, move |root| git::stage(root, &paths)).await
}

#[tauri::command]
pub async fn git_unstage(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), String> {
    with_git_root(&state, move |root| git::unstage(root, &paths)).await
}

#[tauri::command]
pub async fn git_discard(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), String> {
    with_git_root(&state, move |root| git::discard(root, &paths)).await
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    message: String,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| git::commit(root, &message)).await
}

#[tauri::command]
pub async fn git_branches(state: State<'_, AppState>) -> Result<GitBranches, String> {
    with_git_root(&state, |root| Ok(git::branches(root))).await
}

#[tauri::command]
pub async fn git_checkout(state: State<'_, AppState>, branch: String) -> Result<(), String> {
    with_git_root(&state, move |root| git::checkout(root, &branch)).await
}

#[tauri::command]
pub async fn git_checkout_remote(
    state: State<'_, AppState>,
    branch: String,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| Ok(git::checkout_remote(root, &branch))).await
}

#[tauri::command]
pub async fn git_init(state: State<'_, AppState>) -> Result<(), String> {
    with_git_root(&state, git::init).await
}

#[tauri::command]
pub async fn git_log(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<GitLogEntry>, String> {
    let limit = limit.unwrap_or(30);
    with_git_root(&state, move |root| Ok(git::log(root, limit))).await
}

#[tauri::command]
pub async fn git_branch_listing(state: State<'_, AppState>) -> Result<GitBranchListing, String> {
    with_git_root(&state, |root| Ok(git::branch_listing(root))).await
}

#[tauri::command]
pub async fn git_create_branch(
    state: State<'_, AppState>,
    name: String,
    checkout: Option<bool>,
) -> Result<GitOperationResult, String> {
    let checkout = checkout.unwrap_or(true);
    with_git_root(&state, move |root| {
        Ok(git::create_branch(root, &name, checkout))
    })
    .await
}

#[tauri::command]
pub async fn git_delete_branch(
    state: State<'_, AppState>,
    name: String,
    force: Option<bool>,
) -> Result<GitOperationResult, String> {
    let force = force.unwrap_or(false);
    with_git_root(&state, move |root| {
        Ok(git::delete_branch(root, &name, force))
    })
    .await
}

#[tauri::command]
pub async fn git_rename_branch(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| {
        Ok(git::rename_branch(root, &from, &to))
    })
    .await
}

#[tauri::command]
pub async fn git_merge(
    state: State<'_, AppState>,
    branch: String,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| Ok(git::merge(root, &branch))).await
}

#[tauri::command]
pub async fn git_fetch(state: State<'_, AppState>) -> Result<GitOperationResult, String> {
    with_git_root(&state, |root| Ok(git::fetch(root))).await
}

#[tauri::command]
pub async fn git_pull(state: State<'_, AppState>) -> Result<GitOperationResult, String> {
    with_git_root(&state, |root| Ok(git::pull(root))).await
}

#[tauri::command]
pub async fn git_push(
    state: State<'_, AppState>,
    set_upstream: Option<bool>,
) -> Result<GitOperationResult, String> {
    let set_upstream = set_upstream.unwrap_or(false);
    with_git_root(&state, move |root| {
        Ok(git::push(root, set_upstream))
    })
    .await
}

#[tauri::command]
pub async fn git_stash(
    state: State<'_, AppState>,
    message: Option<String>,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| {
        Ok(git::stash(root, message.as_deref()))
    })
    .await
}

#[tauri::command]
pub async fn git_stash_list(state: State<'_, AppState>) -> Result<Vec<GitStashEntry>, String> {
    with_git_root(&state, |root| Ok(git::stash_list(root))).await
}

#[tauri::command]
pub async fn git_stash_apply(
    state: State<'_, AppState>,
    index: u32,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| Ok(git::stash_apply(root, index))).await
}

#[tauri::command]
pub async fn git_stash_pop(
    state: State<'_, AppState>,
    index: u32,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| Ok(git::stash_pop(root, index))).await
}

#[tauri::command]
pub async fn git_stash_drop(
    state: State<'_, AppState>,
    index: u32,
) -> Result<GitOperationResult, String> {
    with_git_root(&state, move |root| Ok(git::stash_drop(root, index))).await
}

#[tauri::command]
pub async fn git_commit_details(
    state: State<'_, AppState>,
    hash: String,
) -> Result<Option<GitCommitDetails>, String> {
    with_git_root(&state, move |root| Ok(git::commit_details(root, &hash))).await
}

#[tauri::command]
pub async fn git_commit_file_diff(
    state: State<'_, AppState>,
    hash: String,
    path: String,
) -> Result<GitDiff, String> {
    with_git_root(&state, move |root| {
        git::commit_file_diff(root, &hash, &path)
    })
    .await
}

/* -------------------------------------------------------------------------- */
/* Language servers                                                           */
/* -------------------------------------------------------------------------- */

fn lsp_inputs(state: &State<'_, AppState>) -> (Value, Option<String>) {
    let settings = match state.settings.lock() {
        Ok(store) => store.get(),
        Err(poisoned) => poisoned.into_inner().get(),
    };
    let root = match state.workspace.lock() {
        Ok(workspace) => workspace.root(),
        Err(poisoned) => poisoned.into_inner().root(),
    };
    (settings, root)
}

#[tauri::command]
pub async fn lsp_ensure(
    state: State<'_, AppState>,
    language: String,
    path: Option<String>,
) -> Result<bool, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.lsp.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        Ok(service.ensure(&language, path.as_deref(), &settings, root.as_deref()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn lsp_request(
    state: State<'_, AppState>,
    options: LspRequestOptions,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.lsp.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        service.request(&options, &settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn lsp_notify(
    state: State<'_, AppState>,
    options: LspRequestOptions,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.lsp.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.notify(&options, &settings, root.as_deref());
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn lsp_status(state: State<'_, AppState>) -> Vec<LspServerStatus> {
    state.lsp.status()
}

#[tauri::command]
pub fn lsp_languages(state: State<'_, AppState>) -> Vec<String> {
    let settings = match state.settings.lock() {
        Ok(store) => store.get(),
        Err(poisoned) => poisoned.into_inner().get(),
    };
    state.lsp.languages(&settings)
}

#[tauri::command]
pub async fn lsp_restart(
    state: State<'_, AppState>,
    language: String,
) -> Result<bool, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.lsp.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        Ok(service.restart(&language, &settings, root.as_deref()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* Debugger                                                                   */
/* -------------------------------------------------------------------------- */

fn workspace_root_snapshot(state: &State<'_, AppState>) -> Option<String> {
    match state.workspace.lock() {
        Ok(workspace) => workspace.root(),
        Err(poisoned) => poisoned.into_inner().root(),
    }
}

fn workspace_roots_snapshot(state: &State<'_, AppState>) -> Vec<String> {
    match state.workspace.lock() {
        Ok(workspace) => workspace.root_paths(),
        Err(poisoned) => poisoned.into_inner().root_paths(),
    }
}

fn workspace_active_root_snapshot(state: &State<'_, AppState>) -> Option<String> {
    match state.workspace.lock() {
        Ok(workspace) => workspace.active_root(),
        Err(poisoned) => poisoned.into_inner().active_root(),
    }
}

#[tauri::command]
pub async fn debug_start(
    state: State<'_, AppState>,
    config: Value,
    breakpoints: Option<HashMap<String, Vec<DebugBreakpoint>>>,
    function_breakpoints: Option<Vec<String>>,
) -> Result<DebugSessionInfo, String> {
    let root = workspace_root_snapshot(&state);
    let service = state.debug.clone();
    let breakpoints = breakpoints.unwrap_or_default();
    let function_breakpoints = function_breakpoints.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || -> Result<DebugSessionInfo, String> {
        service.start(config, breakpoints, function_breakpoints, root)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_stop(state: State<'_, AppState>) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.stop();
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_restart(state: State<'_, AppState>) -> Result<(), String> {
    let root = workspace_root_snapshot(&state);
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.restart(root)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_continue(state: State<'_, AppState>) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.continue_debug()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_pause(state: State<'_, AppState>) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> { service.pause() })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_step(state: State<'_, AppState>, kind: String) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> { service.step(&kind) })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_set_breakpoints(
    state: State<'_, AppState>,
    path: String,
    breakpoints: Vec<DebugBreakpoint>,
) -> Result<Vec<DebugBreakpoint>, String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DebugBreakpoint>, String> {
        service.set_breakpoints(path, breakpoints)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_set_function_breakpoints(
    state: State<'_, AppState>,
    names: Vec<String>,
) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.set_function_breakpoints(names)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_set_exception_breakpoints(
    state: State<'_, AppState>,
    filters: Vec<String>,
) -> Result<(), String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.set_exception_breakpoints(filters)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_scopes(
    state: State<'_, AppState>,
    frame_id: i64,
) -> Result<Vec<DebugScope>, String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DebugScope>, String> {
        service.scopes(frame_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_variables(
    state: State<'_, AppState>,
    variables_reference: i64,
) -> Result<Vec<DebugVariable>, String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DebugVariable>, String> {
        service.variables(variables_reference)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_evaluate(
    state: State<'_, AppState>,
    expression: String,
    frame_id: Option<i64>,
) -> Result<DebugEvaluateResult, String> {
    let service = state.debug.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<DebugEvaluateResult, String> {
        service.evaluate(expression, frame_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn debug_session(state: State<'_, AppState>) -> Option<DebugSessionInfo> {
    state.debug.session()
}

/* -------------------------------------------------------------------------- */
/* Local history                                                              */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn history_list(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<LocalHistoryEntry>, String> {
    let service = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || service.list(&path))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn history_read(
    state: State<'_, AppState>,
    path: String,
    id: String,
) -> Result<String, String> {
    let service = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || service.read(&path, &id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn history_restore(
    state: State<'_, AppState>,
    path: String,
    id: String,
) -> Result<String, String> {
    let root = workspace_root_snapshot(&state);
    let service = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || service.restore(root.as_deref(), &path, &id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn history_delete(
    state: State<'_, AppState>,
    path: String,
    id: String,
) -> Result<(), String> {
    let service = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || service.delete(&path, &id))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn history_clear(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let service = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || service.clear(&path))
        .await
        .map_err(|error| error.to_string())
}

/* -------------------------------------------------------------------------- */
/* Tasks                                                                      */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn tasks_list(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<Vec<TaskDefinition>, String> {
    let root = workspace_root_snapshot(&state);
    let service = state.tasks.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || service.list(root.as_deref(), force))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn tasks_run(
    state: State<'_, AppState>,
    task_id: String,
) -> Result<Option<TaskRunInfo>, String> {
    let root = workspace_root_snapshot(&state);
    let service = state.tasks.clone();
    tauri::async_runtime::spawn_blocking(move || service.run(root.as_deref(), &task_id))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn tasks_run_label(
    state: State<'_, AppState>,
    label: String,
) -> Result<Option<TaskRunInfo>, String> {
    let root = workspace_root_snapshot(&state);
    let service = state.tasks.clone();
    tauri::async_runtime::spawn_blocking(move || service.run_label(root.as_deref(), &label))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn tasks_terminate(state: State<'_, AppState>, run_id: String) -> Result<(), String> {
    let service = state.tasks.clone();
    tauri::async_runtime::spawn_blocking(move || service.terminate(&run_id))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn tasks_running(state: State<'_, AppState>) -> Vec<TaskRunInfo> {
    state.tasks.running_tasks()
}

/* -------------------------------------------------------------------------- */
/* AI assistant                                                               */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub fn ai_start(state: State<'_, AppState>, request: Value) -> Result<(), String> {
    let id = request
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if id.is_empty() {
        return Err("AI request is missing an id.".to_string());
    }
    let settings = match state.settings.lock() {
        Ok(store) => store.get(),
        Err(poisoned) => poisoned.into_inner().get(),
    };
    let ai_settings = settings.get("ai").cloned().unwrap_or(Value::Null);
    state.ai.start(request, ai_settings);
    Ok(())
}

#[tauri::command]
pub fn ai_abort(state: State<'_, AppState>, id: String) {
    state.ai.abort(&id);
}

#[tauri::command]
pub async fn ai_run_command(
    state: State<'_, AppState>,
    command: String,
    cwd: Option<String>,
) -> Result<Value, String> {
    let root = workspace_root_snapshot(&state);
    tauri::async_runtime::spawn_blocking(move || {
        crate::ai::run_command(root.as_deref(), &command, cwd.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* Extensions                                                                 */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn extensions_list(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || service.list())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_contributions(state: State<'_, AppState>) -> Result<Value, String> {
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || service.contributions())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_search(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<Value>, String> {
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || service.search(&query))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_install(
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let info = service.install(&id)?;
        service.refresh_sidecar(&settings, root.as_deref())?;
        Ok(info)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_install_vsix(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Value>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Install VS Code Extension")
            .add_filter("VS Code Extension", &["vsix"])
            .add_filter("All Files", &["*"])
            .blocking_pick_file()
    })
    .await
    .map_err(|error| error.to_string())?;
    let Some(path) = file_path_string(picked) else {
        return Ok(None);
    };
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<Value>, String> {
        let info = service.install_vsix_path(&path)?;
        service.refresh_sidecar(&settings, root.as_deref())?;
        Ok(Some(info))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_uninstall(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.uninstall(&id)?;
        service.refresh_sidecar(&settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_set_enabled(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        service.set_enabled(&id, enabled)?;
        service.refresh_sidecar(&settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_open_folder(state: State<'_, AppState>) -> Result<(), String> {
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || service.open_folder())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_reload(state: State<'_, AppState>) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || service.reload(&settings, root.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_activate_all(state: State<'_, AppState>) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.activate_all(&settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_activate_language(
    state: State<'_, AppState>,
    language_id: String,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.activate_for_language(&settings, root.as_deref(), &language_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_activate_view(
    state: State<'_, AppState>,
    view_id: String,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.activate_for_view(&settings, root.as_deref(), &view_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_execute_command(
    state: State<'_, AppState>,
    id: String,
    args: Option<Vec<Value>>,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.execute_command(&settings, root.as_deref(), &id, args.unwrap_or_default())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_provide_language(
    state: State<'_, AppState>,
    request: Value,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.provide_language(&settings, root.as_deref(), request)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_tree_children(
    state: State<'_, AppState>,
    view_id: String,
    nav_id: Option<String>,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tree_children(&settings, root.as_deref(), &view_id, nav_id.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_resolve_webview_view(
    state: State<'_, AppState>,
    view_id: String,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.resolve_webview_view(&settings, root.as_deref(), &view_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_webview_message(
    state: State<'_, AppState>,
    id: String,
    message: Value,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.webview_message(&settings, root.as_deref(), &id, message)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_webview_disposed(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.webview_disposed(&settings, root.as_deref(), &id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extensions_notify(
    state: State<'_, AppState>,
    event: Value,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.notify(&settings, root.as_deref(), event)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn extensions_respond(
    state: State<'_, AppState>,
    id: String,
    result: Option<Value>,
    error: Option<String>,
) {
    state.extensions.respond(&id, result, error);
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn tests_snapshot(state: State<'_, AppState>) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_snapshot(&settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn tests_activate(state: State<'_, AppState>) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_activate(&settings, root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn tests_run(
    state: State<'_, AppState>,
    controller_key: String,
    profile_id: Option<String>,
    item_ids: Option<Vec<String>>,
) -> Result<Value, String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_run(
            &settings,
            root.as_deref(),
            &controller_key,
            profile_id.as_deref(),
            item_ids,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn tests_resolve(
    state: State<'_, AppState>,
    controller_key: String,
    item_id: Option<String>,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_resolve(&settings, root.as_deref(), &controller_key, item_id.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn tests_refresh(
    state: State<'_, AppState>,
    controller_key: Option<String>,
) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_refresh(&settings, root.as_deref(), controller_key.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn tests_cancel(state: State<'_, AppState>, run_id: String) -> Result<(), String> {
    let (settings, root) = lsp_inputs(&state);
    let service = state.extensions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.tests_cancel(&settings, root.as_deref(), &run_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

/* -------------------------------------------------------------------------- */
/* Performance and diagnostics                                                */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn perf_snapshot(state: State<'_, AppState>) -> Result<Value, String> {
    let perf = state.perf.clone();
    let services = crate::perf::services_snapshot(&state);
    let root = workspace_root_snapshot(&state);
    tauri::async_runtime::spawn_blocking(move || perf.build_snapshot(services, root))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn perf_mark(
    state: State<'_, AppState>,
    name: String,
    renderer_ms: Option<f64>,
) -> Result<(), String> {
    state.perf.add_mark(&name, renderer_ms);
    Ok(())
}

#[tauri::command]
pub fn perf_interactive(
    state: State<'_, AppState>,
    renderer_ready_ms: Option<f64>,
) -> Result<(), String> {
    state.perf.record_interactive(renderer_ready_ms);
    Ok(())
}

#[tauri::command]
pub fn perf_report_metrics(state: State<'_, AppState>, metrics: Value) -> Result<(), String> {
    state.perf.merge_metrics(&metrics);
    Ok(())
}
