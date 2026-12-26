use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use sysinfo::System;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

const BUDGETS_JSON: &str = include_str!("../../src/shared/perf-budgets.json");

static PROCESS_START: OnceLock<Instant> = OnceLock::new();

/// Captures process start as the very first thing in `main`.
pub fn mark_process_start() {
    let _ = PROCESS_START.set(Instant::now());
}

pub fn elapsed_ms() -> f64 {
    PROCESS_START
        .get()
        .map(|start| start.elapsed().as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub fn budgets() -> Value {
    serde_json::from_str::<Value>(BUDGETS_JSON).unwrap_or_else(|_| json!({}))
}

fn budget_f64(budgets: &Value, key: &str) -> Option<f64> {
    budgets.get(key).and_then(Value::as_f64)
}

/// Startup timings, per-process memory, budget status and benchmark mode.
pub struct PerfService {
    app: AppHandle,
    window_created_ms: AtomicU64,
    page_loaded_ms: AtomicU64,
    interactive_ms: AtomicU64,
    marks: Mutex<Vec<Value>>,
    metrics: Mutex<Map<String, Value>>,
    benchmark_report: Mutex<Option<PathBuf>>,
    benchmark_started: AtomicBool,
}

impl PerfService {
    pub fn new(app: AppHandle, benchmark_report: Option<PathBuf>) -> Self {
        Self {
            app,
            window_created_ms: AtomicU64::new(0),
            page_loaded_ms: AtomicU64::new(0),
            interactive_ms: AtomicU64::new(0),
            marks: Mutex::new(Vec::new()),
            metrics: Mutex::new(Map::new()),
            benchmark_report: Mutex::new(benchmark_report),
            benchmark_started: AtomicBool::new(false),
        }
    }

    pub fn window_created(&self) {
        let value = elapsed_ms().max(1.0) as u64;
        let _ = self
            .window_created_ms
            .compare_exchange(0, value, Ordering::SeqCst, Ordering::SeqCst);
    }

    pub fn page_loaded(&self) {
        let value = elapsed_ms().max(1.0) as u64;
        let _ = self
            .page_loaded_ms
            .compare_exchange(0, value, Ordering::SeqCst, Ordering::SeqCst);
    }

    pub fn add_mark(&self, name: &str, renderer_ms: Option<f64>) {
        if name.is_empty() || name.len() > 120 {
            return;
        }
        let mut mark = Map::new();
        mark.insert("name".into(), json!(name));
        mark.insert("atMs".into(), json!(round1(elapsed_ms())));
        if let Some(renderer_ms) = renderer_ms {
            if renderer_ms.is_finite() && renderer_ms >= 0.0 {
                mark.insert("rendererMs".into(), json!(round1(renderer_ms)));
            }
        }
        lock(&self.marks).push(Value::Object(mark));
    }

    pub fn merge_metrics(&self, value: &Value) {
        let Some(incoming) = value.as_object() else {
            return;
        };
        let mut metrics = lock(&self.metrics);
        for (key, entry) in incoming {
            if entry.is_null() {
                continue;
            }
            metrics.insert(key.clone(), entry.clone());
        }
    }

    pub fn record_interactive(&self, renderer_ready_ms: Option<f64>) {
        let value = elapsed_ms().max(1.0) as u64;
        let first = self
            .interactive_ms
            .compare_exchange(0, value, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok();
        if first {
            self.add_mark("interactive", renderer_ready_ms);
            self.maybe_start_benchmark();
        }
    }

    pub fn startup_json(&self) -> Value {
        let window_created = self.window_created_ms.load(Ordering::SeqCst);
        let page_loaded = self.page_loaded_ms.load(Ordering::SeqCst);
        let interactive = self.interactive_ms.load(Ordering::SeqCst);
        let mut startup = Map::new();
        if window_created > 0 {
            startup.insert("windowCreatedMs".into(), json!(window_created));
        }
        if page_loaded > 0 {
            startup.insert("pageLoadedMs".into(), json!(page_loaded));
        }
        if interactive > 0 {
            startup.insert("interactiveMs".into(), json!(interactive));
        }
        startup.insert("marks".into(), Value::Array(lock(&self.marks).clone()));
        Value::Object(startup)
    }

    pub fn build_snapshot(&self, services: Vec<Value>, workspace_root: Option<String>) -> Value {
        let memory = memory_snapshot();
        let metrics = Value::Object(lock(&self.metrics).clone());
        let installer = installer_size_mb();
        let mut snapshot = Map::new();
        snapshot.insert("timestamp".into(), json!(crate::json_store::now_millis()));
        snapshot.insert(
            "version".into(),
            json!(self.app.package_info().version.to_string()),
        );
        snapshot.insert(
            "platform".into(),
            json!(if cfg!(target_os = "windows") {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            }),
        );
        snapshot.insert("startup".into(), self.startup_json());
        snapshot.insert("memory".into(), memory);
        snapshot.insert("services".into(), Value::Array(services));
        snapshot.insert("metrics".into(), metrics);
        snapshot.insert("budgets".into(), budgets());
        snapshot.insert(
            "installerSizeMb".into(),
            installer.map(|size| json!(size)).unwrap_or(Value::Null),
        );
        snapshot.insert(
            "workspaceRoot".into(),
            workspace_root.map(|root| json!(root)).unwrap_or(Value::Null),
        );
        Value::Object(snapshot)
    }

    fn maybe_start_benchmark(&self) {
        let report_path = {
            let mut slot = lock(&self.benchmark_report);
            slot.take()
        };
        let Some(report_path) = report_path else {
            return;
        };
        if self.benchmark_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = self.app.clone();
        std::thread::spawn(move || {
            // Give the UI its idle settle window before sampling memory.
            std::thread::sleep(Duration::from_millis(2500));
            let (services, root) = {
                let state = app.state::<AppState>();
                let root = match state.workspace.lock() {
                    Ok(workspace) => workspace.root(),
                    Err(poisoned) => poisoned.into_inner().root(),
                };
                (services_snapshot(&state), root)
            };
            let workload = run_benchmark_workload();
            let perf = app.state::<AppState>().perf.clone();
            let snapshot = perf.build_snapshot(services, root);
            let mut report = snapshot.as_object().cloned().unwrap_or_default();
            report.insert("benchmark".into(), json!(true));

            let budgets = budgets();
            let interactive_ms = perf.interactive_ms.load(Ordering::SeqCst) as f64;
            let cold_start_ms = if interactive_ms > 0.0 {
                round1(interactive_ms)
            } else {
                round1(elapsed_ms())
            };
            let idle_memory_mb = {
                let memory = report.get("memory").cloned().unwrap_or(Value::Null);
                round1(
                    memory.get("coreMb").and_then(Value::as_f64).unwrap_or(0.0)
                        + memory.get("uiMb").and_then(Value::as_f64).unwrap_or(0.0),
                )
            };
            let large_file_ms = workload
                .get("largeFileOpenMs")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let search_ms = workload
                .get("workspaceSearchMs")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);

            let mut metrics = report
                .get("metrics")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            for key in [
                "largeFileOpenMs",
                "largeFileSizeMb",
                "largeFileOk",
                "workspaceSearchMs",
                "workspaceSearchFiles",
                "workspaceSearchMatches",
                "workspaceSearchOk",
                "workloadFiles",
                "workloadQuery",
            ] {
                if let Some(value) = workload.get(key) {
                    metrics.insert(key.to_string(), value.clone());
                }
            }
            report.insert("metrics".into(), Value::Object(metrics));

            let mut passed = Map::new();
            if let Some(limit) = budget_f64(&budgets, "coldStartMs") {
                passed.insert("coldStartMs".into(), json!(cold_start_ms <= limit));
            }
            if let Some(limit) = budget_f64(&budgets, "idleMemoryMb") {
                passed.insert("idleMemoryMb".into(), json!(idle_memory_mb <= limit));
            }
            if let Some(limit) = budget_f64(&budgets, "largeFileOpenMs") {
                passed.insert(
                    "largeFileOpenMs".into(),
                    json!(workload
                        .get("largeFileOk")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                        && large_file_ms <= limit),
                );
            }
            if let Some(limit) = budget_f64(&budgets, "workspaceSearchMs") {
                passed.insert(
                    "workspaceSearchMs".into(),
                    json!(workload
                        .get("workspaceSearchOk")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                        && search_ms <= limit),
                );
            }
            if let (Some(limit), Some(size)) = (
                budget_f64(&budgets, "installerSizeMb"),
                report.get("installerSizeMb").and_then(Value::as_f64),
            ) {
                passed.insert("installerSizeMb".into(), json!(size <= limit));
            }
            report.insert("passed".into(), Value::Object(passed));
            report.insert("coldStartMs".into(), json!(cold_start_ms));
            report.insert("idleMemoryMb".into(), json!(idle_memory_mb));
            report.insert("largeFileOpenMs".into(), json!(large_file_ms));
            report.insert("workspaceSearchMs".into(), json!(search_ms));

            if let Some(parent) = report_path.parent() {
                if !parent.as_os_str().is_empty() {
                    let _ = fs::create_dir_all(parent);
                }
            }
            if let Ok(text) = serde_json::to_string_pretty(&Value::Object(report)) {
                let _ = fs::write(&report_path, text);
            }
            let _ = app.exit(0);
        });
    }
}

/// Lists which services are actually running so the diagnostics panel can
/// verify that nothing heavy starts eagerly.
pub fn services_snapshot(state: &AppState) -> Vec<Value> {
    let watcher = state
        .watcher
        .lock()
        .map(|guard| !guard.is_empty())
        .unwrap_or(false);
    let terminals = state
        .terminals
        .lock()
        .map(|guard| guard.count())
        .unwrap_or(0);
    let lsp_statuses = state.lsp.status();
    let lsp_ready = lsp_statuses.iter().filter(|entry| entry.state == "ready").count();
    let lsp_starting = lsp_statuses
        .iter()
        .filter(|entry| entry.state == "starting")
        .count();
    let lsp_active = lsp_ready + lsp_starting;
    let sidecar = state.extensions.sidecar_running();
    let tasks = state.tasks.running_tasks().len();
    let debug = state.debug.session().is_some();
    vec![
        json!({
            "name": "Workspace watcher",
            "running": watcher,
            "detail": if watcher { "Watching the open workspace" } else { "Idle until a folder opens" },
        }),
        json!({
            "name": "Extension host sidecar",
            "running": sidecar,
            "detail": if sidecar { "Node process active" } else { "Not started (lazy)" },
        }),
        json!({
            "name": "Language servers",
            "running": lsp_active > 0,
            "detail": format!("{} ready, {} starting of {} configured", lsp_ready, lsp_starting, lsp_statuses.len()),
        }),
        json!({
            "name": "Terminals",
            "running": terminals > 0,
            "detail": format!("{terminals} running"),
        }),
        json!({
            "name": "Tasks",
            "running": tasks > 0,
            "detail": format!("{tasks} running"),
        }),
        json!({
            "name": "Debugger",
            "running": debug,
            "detail": if debug { "Session active" } else { "Idle" },
        }),
    ]
}

fn classify_process(self_pid: bool, name: &str, cmd: &str) -> &'static str {
    if self_pid {
        return "core";
    }
    let lower = name.to_lowercase();
    let cmd_lower = cmd.to_lowercase();
    if cmd_lower.contains("extension-host.mjs") {
        return "extensions";
    }
    if lower.contains("msedgewebview2")
        || lower.contains("webview")
        || lower.contains("webkit")
        || lower.contains("webcontent")
        || lower.contains("webprocess")
    {
        return "ui";
    }
    if [
        "language-server",
        "tsserver",
        "rust-analyzer",
        "pyright",
        "pylsp",
        "clangd",
        "gopls",
        "jdtls",
        "lua-language",
        "yaml-language",
        "json-language",
        "css-language",
        "html-language",
        "bash-language",
        "typescript-language",
        "eslint",
        "vim-language",
        "sourcekit",
    ]
    .iter()
    .any(|keyword| lower.contains(keyword) || cmd_lower.contains(keyword))
    {
        return "language-servers";
    }
    if ["powershell", "pwsh", "cmd.exe", "bash", "zsh", "fish", "sh.exe", "wsl"]
        .iter()
        .any(|keyword| lower == *keyword || lower.ends_with(keyword))
    {
        return "terminals";
    }
    if lower == "node" || lower == "node.exe" {
        return "extensions";
    }
    "other"
}

fn memory_snapshot() -> Value {
    let system = System::new_all();
    let current_pid = std::process::id();
    let mut table: HashMap<u32, (String, u64, Option<u32>, String)> = HashMap::new();
    for (pid, process) in system.processes() {
        table.insert(
            pid.as_u32(),
            (
                process.name().to_string(),
                process.memory(),
                process.parent().map(|parent| parent.as_u32()),
                process.cmd().join(" "),
            ),
        );
    }
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, (_, _, parent, _)) in &table {
        if let Some(parent) = parent {
            children.entry(*parent).or_default().push(*pid);
        }
    }
    let mut visited: HashSet<u32> = HashSet::new();
    let mut queue: VecDeque<u32> = VecDeque::new();
    queue.push_back(current_pid);
    let mut bytes_by_role: HashMap<&'static str, u64> = HashMap::new();
    let mut processes: Vec<Value> = Vec::new();
    let mut process_count = 0usize;
    while let Some(pid) = queue.pop_front() {
        if !visited.insert(pid) {
            continue;
        }
        if let Some((name, memory, _, cmd)) = table.get(&pid) {
            let role = classify_process(pid == current_pid, name, cmd);
            *bytes_by_role.entry(role).or_insert(0) += *memory;
            process_count += 1;
            processes.push(json!({
                "pid": pid,
                "name": name,
                "role": role,
                "memoryMb": round1(*memory as f64 / (1024.0 * 1024.0)),
            }));
        }
        if let Some(list) = children.get(&pid) {
            for child in list {
                queue.push_back(*child);
            }
        }
    }
    processes.sort_by(|left, right| {
        let a = left.get("memoryMb").and_then(Value::as_f64).unwrap_or(0.0);
        let b = right.get("memoryMb").and_then(Value::as_f64).unwrap_or(0.0);
        b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal)
    });
    let role_mb = |role: &str| {
        round1(
            bytes_by_role.get(role).copied().unwrap_or(0) as f64 / (1024.0 * 1024.0),
        )
    };
    let core = role_mb("core");
    let ui = role_mb("ui");
    let extensions = role_mb("extensions");
    let language_servers = role_mb("language-servers");
    let terminals = role_mb("terminals");
    let other = role_mb("other");
    let total = round1(core + ui + extensions + language_servers + terminals + other);
    json!({
        "totalMb": total,
        "coreMb": core,
        "uiMb": ui,
        "extensionsMb": extensions,
        "languageServersMb": language_servers,
        "terminalsMb": terminals,
        "otherMb": other,
        "processCount": process_count,
        "processes": processes,
    })
}

fn installer_size_mb() -> Option<f64> {
    let path = find_installer()?;
    let size = fs::metadata(&path).ok()?.len();
    Some(round2(size as f64 / (1024.0 * 1024.0)))
}

fn find_installer() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("VEYLORA_INSTALLER") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let exe = std::env::current_exe().ok()?;
    let mut dir = exe.parent()?.to_path_buf();
    for _ in 0..5 {
        for relative in ["bundle/nsis", "nsis"] {
            let folder = dir.join(relative);
            let Ok(entries) = fs::read_dir(&folder) else {
                continue;
            };
            let mut best: Option<(u64, PathBuf)> = None;
            for entry in entries.flatten() {
                let path = entry.path();
                if !path
                    .extension()
                    .and_then(|value| value.to_str())
                    .map(|value| value.eq_ignore_ascii_case("exe"))
                    .unwrap_or(false)
                {
                    continue;
                }
                let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
                if best
                    .as_ref()
                    .map(|(best_size, _)| size > *best_size)
                    .unwrap_or(true)
                {
                    best = Some((size, path));
                }
            }
            if let Some((_, path)) = best {
                return Some(path);
            }
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn run_benchmark_workload() -> Value {
    let budgets = budgets();
    let workload = budgets.get("workload").cloned().unwrap_or(Value::Null);
    let large_lines = workload
        .get("largeFileLines")
        .and_then(Value::as_u64)
        .unwrap_or(120_000);
    let large_mb = workload
        .get("largeFileMb")
        .and_then(Value::as_u64)
        .unwrap_or(5);
    let file_count = workload
        .get("workspaceFiles")
        .and_then(Value::as_u64)
        .unwrap_or(1500);
    let file_lines = workload
        .get("workspaceFileLines")
        .and_then(Value::as_u64)
        .unwrap_or(60);
    let query = workload
        .get("searchQuery")
        .and_then(Value::as_str)
        .unwrap_or("needleToken")
        .to_string();

    let dir = std::env::temp_dir().join(format!("veylora-benchmark-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let files_dir = dir.join("files");
    let _ = fs::create_dir_all(&files_dir);

    let target_bytes = large_mb as usize * 1024 * 1024;
    let line_length = (target_bytes / (large_lines as usize).max(1)).clamp(24, 400);
    let padding = "x".repeat(line_length.saturating_sub(17));
    let large_path = dir.join("large.txt");
    if let Ok(file) = fs::File::create(&large_path) {
        let mut writer = std::io::BufWriter::new(file);
        for index in 0..large_lines {
            let _ = writeln!(writer, "line {index:06} {padding} end");
        }
        let _ = writer.flush();
    }

    for index in 0..file_count {
        let path = files_dir.join(format!("file-{index:04}.ts"));
        if let Ok(file) = fs::File::create(&path) {
            let mut writer = std::io::BufWriter::new(file);
            for line in 0..file_lines {
                if index % 120 == 0 && line == file_lines / 2 {
                    let _ = writeln!(writer, "export const value{index} = '{query}:{index}'");
                } else {
                    let _ = writeln!(
                        writer,
                        "export const value{line} = 'placeholder text for search workload {index}'"
                    );
                }
            }
            let _ = writer.flush();
        }
    }

    let large_path_text = large_path.to_string_lossy().to_string();
    let large_start = Instant::now();
    let large_result = crate::fs_ops::read_file(&large_path_text);
    let large_file_open_ms = round1(large_start.elapsed().as_secs_f64() * 1000.0);
    let large_file_size_mb = fs::metadata(&large_path)
        .map(|meta| round2(meta.len() as f64 / (1024.0 * 1024.0)))
        .unwrap_or(0.0);
    let large_file_ok = large_result
        .as_ref()
        .map(|result| !result.binary && !result.too_large)
        .unwrap_or(false);

    let root = dir.to_string_lossy().to_string();
    let options = crate::search::SearchOptions {
        query: query.clone(),
        replace: None,
        is_regex: false,
        case_sensitive: false,
        whole_word: false,
        include: "**/*.ts".to_string(),
        exclude: String::new(),
        max_results: Some(500),
        preserve_case: false,
    };
    let search_start = Instant::now();
    let search_result = crate::search::search(&root, &options);
    let workspace_search_ms = round1(search_start.elapsed().as_secs_f64() * 1000.0);
    let (search_files, search_matches, search_ok) = match search_result {
        Ok(response) => (
            response.total_files as u64,
            response.total_matches as u64,
            true,
        ),
        Err(_) => (0, 0, false),
    };

    let _ = fs::remove_dir_all(&dir);

    json!({
        "largeFileOpenMs": large_file_open_ms,
        "largeFileSizeMb": large_file_size_mb,
        "largeFileOk": large_file_ok,
        "workspaceSearchMs": workspace_search_ms,
        "workspaceSearchFiles": search_files,
        "workspaceSearchMatches": search_matches,
        "workspaceSearchOk": search_ok,
        "workloadFiles": file_count,
        "workloadQuery": query,
    })
}
