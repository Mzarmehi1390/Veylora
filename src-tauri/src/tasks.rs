use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::json_store::now_millis;

const BUILTIN_MATCHERS: &[(&str, &str, Option<&str>, Option<&str>, MatcherPattern)] = &[
    (
        "$tsc",
        "typescript",
        Some("tsc"),
        None,
        MatcherPattern {
            regexp: r"^(?:[^\s].*?)\(([0-9]+),([0-9]+)\):\s+(error|warning|info)\s+TS([0-9]+):\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: Some(4),
            message: Some(5),
        },
    ),
    (
        "$tsc-watch",
        "typescript",
        Some("tsc"),
        None,
        MatcherPattern {
            regexp: r"^(?:[^\s].*?)\(([0-9]+),([0-9]+)\):\s+(error|warning|info)\s+TS([0-9]+):\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: Some(4),
            message: Some(5),
        },
    ),
    (
        "$eslint",
        "eslint",
        Some("eslint"),
        Some("warning"),
        MatcherPattern {
            regexp: r"^\s*([0-9]+):([0-9]+)\s+(error|warning|info)\s{2,}(.*?)\s{2,}(\S.*?)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: Some(5),
            message: Some(4),
        },
    ),
    (
        "$msCompile",
        "msCompile",
        None,
        None,
        MatcherPattern {
            regexp: r"^(.*?)\((\d+),(\d+)\):\s+(error|warning|info)\s+([A-Za-z]+\d+):\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: Some(4),
            message: Some(5),
        },
    ),
    (
        "$gcc",
        "cpp",
        None,
        None,
        MatcherPattern {
            regexp: r"^(.*?):(\d+):(\d+):\s+(error|warning|note|info):\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: None,
            message: Some(4),
        },
    ),
    (
        "$jshint",
        "jshint",
        None,
        None,
        MatcherPattern {
            regexp: r"^(.*?):\s+line\s+(\d+),\s+col\s+(\d+),\s+(.*?)\s+-\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: None,
            message: Some(4),
        },
    ),
    (
        "$node",
        "node",
        None,
        None,
        MatcherPattern {
            regexp: r"^(.*?):(\d+)$",
            file: Some(0),
            line: Some(1),
            column: None,
            severity: Some(3),
            code: None,
            message: Some(0),
        },
    ),
    (
        "$generic",
        "generic",
        None,
        None,
        MatcherPattern {
            regexp: r"^(.*?):(\d+):(\d+)?:?\s*(error|warning|info)?:?\s+(.*)$",
            file: Some(0),
            line: Some(1),
            column: Some(2),
            severity: Some(3),
            code: None,
            message: Some(4),
        },
    ),
];

#[derive(Clone, Copy)]
struct MatcherPattern {
    regexp: &'static str,
    file: Option<usize>,
    line: Option<usize>,
    column: Option<usize>,
    severity: Option<usize>,
    code: Option<usize>,
    message: Option<usize>,
}

struct CompiledMatcher {
    regex: Regex,
    pattern: MatcherPattern,
    owner: String,
    source: Option<String>,
    severity: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskDefinition {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub is_background: bool,
    pub problem_matcher: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub source: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunInfo {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub started_at: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskProblem {
    pub path: String,
    pub line: i64,
    pub column: i64,
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TaskEvent {
    Started { run: TaskRunInfo },
    Output {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        text: String,
    },
    Problems {
        #[serde(rename = "taskId")]
        task_id: String,
        problems: Vec<TaskProblem>,
    },
    Exited {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "exitCode")]
        exit_code: i32,
        failed: bool,
    },
}

struct RunningRecord {
    info: TaskRunInfo,
    task: TaskDefinition,
    child: Option<Arc<Mutex<Option<Child>>>>,
    problems: Vec<TaskProblem>,
}

struct TasksState {
    tasks: Vec<TaskDefinition>,
    loaded_root: Option<String>,
    running: HashMap<String, Arc<Mutex<RunningRecord>>>,
    counter: u64,
}

pub struct TasksService {
    app: AppHandle,
    state: Arc<Mutex<TasksState>>,
}

impl TasksService {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            state: Arc::new(Mutex::new(TasksState {
                tasks: Vec::new(),
                loaded_root: None,
                running: HashMap::new(),
                counter: 0,
            })),
        }
    }

    fn emit(&self, event: TaskEvent) {
        let _ = self.app.emit("tasks:event", &event);
    }

    fn log(message: &str, error: bool) {
        if error {
            eprintln!("[tasks] {message}");
        } else {
            eprintln!("[tasks] {message}");
        }
    }

    /// Discovers tasks from `tasks.json`, `package.json` and common scripts.
    pub fn list(&self, root: Option<&str>, force: bool) -> Vec<TaskDefinition> {
        let Some(root) = root else {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.tasks.clear();
            state.loaded_root = None;
            return Vec::new();
        };
        {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if !force && state.loaded_root.as_deref() == Some(root) && !state.tasks.is_empty() {
                return state.tasks.clone();
            }
        }
        let mut tasks: Vec<TaskDefinition> = Vec::new();
        tasks.extend(read_tasks_json(root));
        tasks.extend(read_package_scripts(root));
        tasks.extend(detect_builtin_tasks(root, &tasks));
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.loaded_root = Some(root.to_string());
        state.tasks = tasks.clone();
        tasks
    }

    pub fn run(&self, root: Option<&str>, task_id: &str) -> Option<TaskRunInfo> {
        let tasks = self.list(root, false);
        let task = tasks.iter().find(|task| task.id == task_id)?.clone();
        self.execute(task, &mut HashSet::new(), &tasks)
    }

    pub fn run_label(&self, root: Option<&str>, label: &str) -> Option<TaskRunInfo> {
        let tasks = self.list(root, false);
        let task = tasks.iter().find(|task| task.label == label)?.clone();
        self.execute(task, &mut HashSet::new(), &tasks)
    }

    fn execute(
        &self,
        task: TaskDefinition,
        visited: &mut HashSet<String>,
        tasks: &[TaskDefinition],
    ) -> Option<TaskRunInfo> {
        if !visited.insert(task.id.clone()) {
            return None;
        }
        for dependency in &task.depends_on {
            if let Some(dependency_task) = tasks
                .iter()
                .find(|item| &item.label == dependency || &item.id == dependency)
            {
                let _ = self.execute(dependency_task.clone(), visited, tasks);
            }
        }
        let run_id = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.counter += 1;
            format!("run_{}_{}", now_millis(), state.counter)
        };
        let info = TaskRunInfo {
            id: run_id.clone(),
            task_id: task.id.clone(),
            label: task.label.clone(),
            state: "running".to_string(),
            exit_code: None,
            started_at: now_millis(),
        };
        let record = Arc::new(Mutex::new(RunningRecord {
            info: info.clone(),
            task: task.clone(),
            child: None,
            problems: Vec::new(),
        }));
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.running.insert(run_id.clone(), record.clone());
        }
        self.emit(TaskEvent::Started { run: info.clone() });
        let command = build_command(task_def(&record));
        self.emit(TaskEvent::Output {
            run_id: run_id.clone(),
            task_id: task.id.clone(),
            text: format!(
                "\x1b[36m> Task {}\x1b[0m\r\n\x1b[90m{} · {}\x1b[0m\r\n\r\n",
                task.label, task.cwd, command
            ),
        });

        let mut child = match spawn_task(&task) {
            Ok(child) => child,
            Err(error) => {
                self.emit(TaskEvent::Output {
                    run_id: run_id.clone(),
                    task_id: task.id.clone(),
                    text: format!("{error}\r\n"),
                });
                self.finish(&run_id, 1);
                return Some(info);
            }
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let child_handle = Arc::new(Mutex::new(Some(child)));
        {
            let mut guard = record.lock().unwrap_or_else(|error| error.into_inner());
            guard.child = Some(child_handle.clone());
        }
        let matchers: Vec<CompiledMatcher> = resolve_matchers(&task);
        if let Some(stdout) = stdout {
            let app = self.app.clone();
            let record = record.clone();
            let matchers = clone_matchers(&matchers);
            let _ = std::thread::Builder::new()
                .name("veylora-task-stdout".to_string())
                .spawn(move || {
                    task_output_loop(app, record, matchers, stdout);
                });
        }
        if let Some(stderr) = stderr {
            let app = self.app.clone();
            let record = record.clone();
            let matchers = clone_matchers(&matchers);
            let _ = std::thread::Builder::new()
                .name("veylora-task-stderr".to_string())
                .spawn(move || {
                    task_output_loop(app, record, matchers, stderr);
                });
        }
        let exit_handle = child_handle;
        let service_app = self.app.clone();
        let run_for_thread = run_id.clone();
        let record_for_thread = record.clone();
        let state_for_thread = self.state.clone();
        let _ = std::thread::Builder::new()
            .name("veylora-task-wait".to_string())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(50));
                let exit = {
                    let mut guard = exit_handle.lock().unwrap_or_else(|error| error.into_inner());
                    match guard.as_mut() {
                        Some(process) => match process.try_wait() {
                            Ok(Some(status)) => Some(status.code().unwrap_or(0)),
                            Ok(None) => None,
                            Err(_) => Some(0),
                        },
                        None => Some(0),
                    }
                };
                let Some(code) = exit else {
                    continue;
                };
                finish_record(
                    &service_app,
                    &state_for_thread,
                    &run_for_thread,
                    code,
                    &record_for_thread,
                );
                break;
            });
        Some(info)
    }

    fn finish(&self, run_id: &str, exit_code: i32) {
        let record = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.running.get(run_id).cloned()
        };
        if let Some(record) = record {
            finish_record(&self.app, &self.state, run_id, exit_code, &record);
        }
    }

    pub fn terminate(&self, run_id: &str) {
        let record = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.running.get(run_id).cloned()
        };
        let Some(record) = record else {
            return;
        };
        let (child_handle, task_id) = {
            let guard = record.lock().unwrap_or_else(|error| error.into_inner());
            (guard.child.clone(), guard.task.id.clone())
        };
        let Some(child_handle) = child_handle else {
            return;
        };
        let pid = {
            let guard = child_handle.lock().unwrap_or_else(|error| error.into_inner());
            guard.as_ref().map(|child| child.id())
        };
        if cfg!(windows) {
            if let Some(pid) = pid {
                let pid_text = pid.to_string();
                let mut command = Command::new("taskkill");
                command.args(["/pid", pid_text.as_str(), "/t", "/f"]);
                hide_console(&mut command);
                let _ = command.output();
            }
        } else if let Some(pid) = pid {
            #[cfg(unix)]
            unsafe {
                if libc::kill(pid as i32, libc::SIGTERM) != 0 {
                    let mut guard = child_handle.lock().unwrap_or_else(|error| error.into_inner());
                    if let Some(child) = guard.as_mut() {
                        let _ = child.kill();
                    }
                }
            }
        }
        let removed = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.running.remove(run_id)
        };
        if removed.is_some() {
            self.emit(TaskEvent::Exited {
                run_id: run_id.to_string(),
                task_id,
                exit_code: 130,
                failed: true,
            });
        }
    }

    pub fn running_tasks(&self) -> Vec<TaskRunInfo> {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state
            .running
            .values()
            .filter_map(|record| {
                let guard = record.lock().ok()?;
                Some(guard.info.clone())
            })
            .collect()
    }

    pub fn terminate_all(&self) {
        let ids: Vec<String> = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.running.keys().cloned().collect()
        };
        for id in ids {
            self.terminate(&id);
        }
    }
}

fn task_def(record: &Arc<Mutex<RunningRecord>>) -> TaskDefinition {
    let guard = record.lock().unwrap_or_else(|error| error.into_inner());
    guard.task.clone()
}

fn clone_matchers(matchers: &[CompiledMatcher]) -> Vec<(Regex, MatcherPattern, String, Option<String>, Option<String>)> {
    matchers
        .iter()
        .map(|matcher| {
            (
                matcher.regex.clone(),
                matcher.pattern,
                matcher.owner.clone(),
                matcher.source.clone(),
                matcher.severity.clone(),
            )
        })
        .collect()
}

type SharedMatcher = (Regex, MatcherPattern, String, Option<String>, Option<String>);

fn task_output_loop(
    app: AppHandle,
    record: Arc<Mutex<RunningRecord>>,
    matchers: Vec<SharedMatcher>,
    mut reader: impl std::io::Read,
) {
    let mut buffer = [0u8; 4096];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                let text = String::from_utf8_lossy(&buffer[..count]).into_owned();
                let (run_id, task_id) = {
                    let guard = record.lock().unwrap_or_else(|error| error.into_inner());
                    (guard.info.id.clone(), guard.task.id.clone())
                };
                let _ = app.emit(
                    "tasks:event",
                    &TaskEvent::Output {
                        run_id,
                        task_id: task_id.clone(),
                        text: text.clone(),
                    },
                );
                collect_problems(&app, &record, &matchers, &text, &task_id);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn collect_problems(
    app: &AppHandle,
    record: &Arc<Mutex<RunningRecord>>,
    matchers: &[SharedMatcher],
    text: &str,
    task_id: &str,
) {
    if matchers.is_empty() {
        return;
    }
    let task_cwd = {
        let guard = record.lock().unwrap_or_else(|error| error.into_inner());
        guard.task.cwd.clone()
    };
    let mut changed = false;
    for line in text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)) {
        if line.trim().is_empty() {
            continue;
        }
        for matcher in matchers {
            let regex = &matcher.0;
            let pattern = &matcher.1;
            let owner = &matcher.2;
            let source = &matcher.3;
            let severity_default = &matcher.4;
            let Some(captures) = regex.captures(line) else {
                continue;
            };
            let Some(file) = pattern.file.and_then(|index| group_text(&captures, index)) else {
                continue;
            };
            if file.is_empty() {
                continue;
            }
            let path = if Path::new(file).is_absolute() {
                file.to_string()
            } else {
                normalize_path(&Path::new(&task_cwd).join(file))
                    .to_string_lossy()
                    .to_string()
            };
            let line_number = pattern
                .line
                .and_then(|index| group_text(&captures, index))
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(1);
            let column = pattern
                .column
                .and_then(|index| group_text(&captures, index))
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(1);
            let severity_value = pattern
                .severity
                .and_then(|index| group_text(&captures, index));
            let severity = severity_from(
                severity_value,
                severity_default.as_deref().unwrap_or("error"),
            );
            let message = pattern
                .message
                .and_then(|index| group_text(&captures, index))
                .map(str::to_string)
                .unwrap_or_else(|| line.to_string());
            let code = pattern
                .code
                .and_then(|index| group_text(&captures, index))
                .map(str::to_string);
            let problem = TaskProblem {
                path,
                line: line_number,
                column,
                severity,
                message,
                code,
                source: Some(source.clone().unwrap_or_else(|| owner.clone())),
            };
            {
                let mut guard = record.lock().unwrap_or_else(|error| error.into_inner());
                guard.problems.push(problem);
            }
            changed = true;
            break;
        }
    }
    if changed {
        let problems = {
            let guard = record.lock().unwrap_or_else(|error| error.into_inner());
            guard.problems.clone()
        };
        let _ = app.emit(
            "tasks:event",
            &TaskEvent::Problems {
                task_id: task_id.to_string(),
                problems,
            },
        );
    }
}

fn finish_record(
    app: &AppHandle,
    state: &Arc<Mutex<TasksState>>,
    run_id: &str,
    exit_code: i32,
    record: &Arc<Mutex<RunningRecord>>,
) {
    let removed = {
        let mut guard = state.lock().unwrap_or_else(|error| error.into_inner());
        guard.running.remove(run_id)
    };
    if removed.is_none() {
        return;
    }
    let (task_id, label, problems) = {
        let guard = record.lock().unwrap_or_else(|error| error.into_inner());
        (
            guard.task.id.clone(),
            guard.task.label.clone(),
            guard.problems.clone(),
        )
    };
    let failed = exit_code != 0;
    let _ = app.emit(
        "tasks:event",
        &TaskEvent::Exited {
            run_id: run_id.to_string(),
            task_id: task_id.clone(),
            exit_code,
            failed,
        },
    );
    let summary = if exit_code == 0 {
        format!("\r\n\x1b[32m✓ Task {label} finished successfully.\x1b[0m\r\n")
    } else {
        format!("\r\n\x1b[31m✗ Task {label} exited with code {exit_code}.\x1b[0m\r\n")
    };
    let _ = app.emit(
        "tasks:event",
        &TaskEvent::Output {
            run_id: run_id.to_string(),
            task_id: task_id.clone(),
            text: summary,
        },
    );
    if !problems.is_empty() {
        let _ = app.emit(
            "tasks:event",
            &TaskEvent::Problems {
                task_id,
                problems,
            },
        );
    }
}

fn resolve_matchers(task: &TaskDefinition) -> Vec<CompiledMatcher> {
    let mut result = Vec::new();
    for name in &task.problem_matcher {
        if let Some(entry) = BUILTIN_MATCHERS
            .iter()
            .find(|entry| entry.0 == name.as_str())
        {
            let pattern = entry.4;
            if let Ok(regex) = Regex::new(pattern.regexp) {
                result.push(CompiledMatcher {
                    regex,
                    pattern,
                    owner: (*entry.1).to_string(),
                    source: entry.2.map(str::to_string),
                    severity: entry.3.map(str::to_string),
                });
            }
            continue;
        }
        if name.starts_with('$') {
            continue;
        }
        if let Some(entry) = BUILTIN_MATCHERS
            .iter()
            .find(|entry| entry.0 == "$generic")
        {
            let pattern = entry.4;
            if let Ok(regex) = Regex::new(pattern.regexp) {
                result.push(CompiledMatcher {
                    regex,
                    pattern,
                    owner: name.clone(),
                    source: Some(name.clone()),
                    severity: entry.3.map(str::to_string),
                });
            }
        }
    }
    result
}

fn group_text<'a>(captures: &'a regex::Captures<'a>, index: usize) -> Option<&'a str> {
    captures.get(index + 1).map(|value| value.as_str())
}

fn severity_from(value: Option<&str>, fallback: &str) -> String {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return fallback.to_string();
    };
    let normalized = value.to_lowercase();
    if normalized.starts_with("warn") {
        "warning".to_string()
    } else if normalized.starts_with("note") || normalized.starts_with("info") {
        "info".to_string()
    } else if normalized.starts_with("err") {
        "error".to_string()
    } else {
        fallback.to_string()
    }
}

fn read_tasks_json(root: &str) -> Vec<TaskDefinition> {
    let candidates = [
        Path::new(root).join(".vscode").join("tasks.json"),
        Path::new(root).join("tasks.json"),
    ];
    for file in candidates {
        let Ok(raw) = fs::read_to_string(&file) else {
            continue;
        };
        if raw.is_empty() {
            continue;
        }
        let parsed = match crate::jsonc::parse(&raw) {
            Ok(value) => value,
            Err(error) => {
                TasksService::log(&format!("tasks.json is not valid JSON: {error}"), true);
                continue;
            }
        };
        let list = parsed
            .get("tasks")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut result = Vec::new();
        for (index, task) in list.iter().enumerate() {
            let Some(object) = task.as_object() else {
                continue;
            };
            let platform_key = if cfg!(windows) {
                "windows"
            } else if cfg!(target_os = "macos") {
                "osx"
            } else {
                "linux"
            };
            let platform = object.get(platform_key).and_then(Value::as_object);
            let command = nullish_string(platform.and_then(|value| value.get("command")))
                .or_else(|| nullish_string(task.get("command")))
                .or_else(|| nullish_string(task.get("script")))
                .unwrap_or_default();
            let label_value = nullish_string(task.get("label"));
            if command.is_empty() && label_value.as_deref().unwrap_or("").is_empty() {
                continue;
            }
            let args_value = platform
                .and_then(|value| value.get("args"))
                .filter(|value| !value.is_null())
                .or_else(|| task.get("args").filter(|value| !value.is_null()));
            let args = normalize_args(args_value);
            let group_value = match task.get("group") {
                Some(Value::String(text)) => Some(text.clone()),
                Some(Value::Object(map)) => map
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                _ => None,
            };
            let group = group_value.filter(|value| value == "build" || value == "test");
            let label = label_value.unwrap_or_else(|| command.clone());
            let id_label = nullish_string(task.get("label")).unwrap_or_else(|| command.clone());
            let kind = match nullish_string(task.get("type")).as_deref() {
                Some("npm") => "npm",
                Some("process") => "process",
                _ => "shell",
            };
            let cwd = object
                .get("options")
                .and_then(|value| value.get("cwd"))
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(|cwd| normalize_path(&Path::new(root).join(cwd)).to_string_lossy().to_string())
                .unwrap_or_else(|| root.to_string());
            let detail = nullish_string(task.get("detail"))
                .or_else(|| nullish_string(platform.and_then(|value| value.get("command"))))
                .or_else(|| nullish_string(task.get("command")));
            result.push(TaskDefinition {
                id: format!("tasks:{index}:{id_label}"),
                label,
                kind: kind.to_string(),
                command,
                args,
                cwd,
                group,
                is_background: truthy(task.get("isBackground")),
                problem_matcher: normalize_matchers(task.get("problemMatcher")),
                detail,
                source: "tasks.json".to_string(),
                depends_on: normalize_args(task.get("dependsOn")),
            });
        }
        return result;
    }
    Vec::new()
}

fn read_package_scripts(root: &str) -> Vec<TaskDefinition> {
    let path = Path::new(root).join("package.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(scripts) = parsed.get("scripts").and_then(Value::as_object) else {
        return Vec::new();
    };
    let manager = detect_package_manager(root);
    let mut result = Vec::new();
    for (name, value) in scripts {
        let command = js_string(value);
        let lower = name.to_lowercase();
        let is_build = ["build", "compile", "bundle", "package"]
            .iter()
            .any(|prefix| lower.starts_with(prefix));
        let is_test = ["test", "e2e", "spec", "lint"]
            .iter()
            .any(|prefix| lower.starts_with(prefix));
        result.push(TaskDefinition {
            id: format!("npm:{name}"),
            label: format!("{manager} {name}"),
            kind: "npm".to_string(),
            command: manager.clone(),
            args: vec!["run".to_string(), name.clone()],
            cwd: root.to_string(),
            group: if is_build {
                Some("build".to_string())
            } else if is_test {
                Some("test".to_string())
            } else {
                None
            },
            is_background: false,
            problem_matcher: guess_matchers(name, &command),
            detail: Some(command),
            source: "npm".to_string(),
            depends_on: Vec::new(),
        });
    }
    result
}

fn detect_builtin_tasks(root: &str, existing: &[TaskDefinition]) -> Vec<TaskDefinition> {
    let mut result = Vec::new();
    let has = |label: &str| existing.iter().any(|task| task.label == label);
    let file_exists = |name: &str| Path::new(root).join(name).exists();
    if file_exists("tsconfig.json") && !has("tsc: build") {
        result.push(TaskDefinition {
            id: "builtin:tsc-build".to_string(),
            label: "tsc: build".to_string(),
            kind: "npm".to_string(),
            command: "npx".to_string(),
            args: vec!["tsc".to_string(), "--noEmit".to_string()],
            cwd: root.to_string(),
            group: Some("build".to_string()),
            is_background: false,
            problem_matcher: vec!["$tsc".to_string()],
            detail: Some("Type-check the workspace with tsc".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    if file_exists("Cargo.toml") && !has("cargo: build") {
        result.push(TaskDefinition {
            id: "builtin:cargo-build".to_string(),
            label: "cargo: build".to_string(),
            kind: "shell".to_string(),
            command: "cargo".to_string(),
            args: vec!["build".to_string()],
            cwd: root.to_string(),
            group: Some("build".to_string()),
            is_background: false,
            problem_matcher: vec!["$msCompile".to_string()],
            detail: Some("cargo build".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
        result.push(TaskDefinition {
            id: "builtin:cargo-test".to_string(),
            label: "cargo: test".to_string(),
            kind: "shell".to_string(),
            command: "cargo".to_string(),
            args: vec!["test".to_string()],
            cwd: root.to_string(),
            group: Some("test".to_string()),
            is_background: false,
            problem_matcher: vec!["$msCompile".to_string()],
            detail: Some("cargo test".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    if file_exists("go.mod") && !has("go: build") {
        result.push(TaskDefinition {
            id: "builtin:go-build".to_string(),
            label: "go: build".to_string(),
            kind: "shell".to_string(),
            command: "go".to_string(),
            args: vec!["build".to_string(), "./...".to_string()],
            cwd: root.to_string(),
            group: Some("build".to_string()),
            is_background: false,
            problem_matcher: vec!["$gcc".to_string()],
            detail: Some("go build ./...".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
        result.push(TaskDefinition {
            id: "builtin:go-test".to_string(),
            label: "go: test".to_string(),
            kind: "shell".to_string(),
            command: "go".to_string(),
            args: vec!["test".to_string(), "./...".to_string()],
            cwd: root.to_string(),
            group: Some("test".to_string()),
            is_background: false,
            problem_matcher: vec!["$gcc".to_string()],
            detail: Some("go test ./...".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    if file_exists("Makefile") && !has("make") {
        result.push(TaskDefinition {
            id: "builtin:make".to_string(),
            label: "make".to_string(),
            kind: "shell".to_string(),
            command: "make".to_string(),
            args: Vec::new(),
            cwd: root.to_string(),
            group: Some("build".to_string()),
            is_background: false,
            problem_matcher: vec!["$gcc".to_string()],
            detail: Some("Build using Makefile".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    if file_exists("CMakeLists.txt") && !has("cmake: build") {
        result.push(TaskDefinition {
            id: "builtin:cmake".to_string(),
            label: "cmake: build".to_string(),
            kind: "shell".to_string(),
            command: "cmake".to_string(),
            args: vec!["--build".to_string(), "build".to_string()],
            cwd: root.to_string(),
            group: Some("build".to_string()),
            is_background: false,
            problem_matcher: vec!["$gcc".to_string()],
            detail: Some("cmake --build build".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    if file_exists("pyproject.toml") && !has("pytest") {
        result.push(TaskDefinition {
            id: "builtin:pytest".to_string(),
            label: "pytest".to_string(),
            kind: "shell".to_string(),
            command: if cfg!(windows) { "python" } else { "python3" }.to_string(),
            args: vec!["-m".to_string(), "pytest".to_string()],
            cwd: root.to_string(),
            group: Some("test".to_string()),
            is_background: false,
            problem_matcher: vec!["$generic".to_string()],
            detail: Some("Run pytest".to_string()),
            source: "builtin".to_string(),
            depends_on: Vec::new(),
        });
    }
    result
}

fn detect_package_manager(root: &str) -> String {
    for (file, manager) in [
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lockb", "bun"),
    ] {
        if Path::new(root).join(file).exists() {
            return manager.to_string();
        }
    }
    "npm".to_string()
}

fn normalize_args(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        Some(Value::String(text)) => text
            .split_whitespace()
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

fn normalize_matchers(value: Option<&Value>) -> Vec<String> {
    match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::String(text)) => {
            if text.is_empty() {
                Vec::new()
            } else {
                vec![text.clone()]
            }
        }
        Some(Value::Array(items)) => items
            .iter()
            .filter(|item| !item.is_null())
            .map(js_string)
            .filter(|text| !text.is_empty())
            .collect(),
        Some(Value::Object(map)) => map
            .get("base")
            .and_then(Value::as_str)
            .map(|base| vec![base.to_string()])
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn guess_matchers(script_name: &str, command: &str) -> Vec<String> {
    let text = format!("{script_name} {command}").to_lowercase();
    if text.contains("tsc") || text.contains("typecheck") || text.contains("type-check") {
        return vec!["$tsc".to_string()];
    }
    if text.contains("eslint") || text.contains("lint") {
        return vec!["$eslint".to_string()];
    }
    if text.contains("cargo") || text.contains("rustc") {
        return vec!["$msCompile".to_string()];
    }
    if text.contains("go build")
        || text.contains("go test")
        || text.contains("gcc")
        || text.contains("clang")
    {
        return vec!["$gcc".to_string()];
    }
    vec!["$generic".to_string()]
}

fn build_command(task: TaskDefinition) -> String {
    if task.command.contains(' ') && task.args.is_empty() {
        return task.command;
    }
    let mut parts = vec![task.command];
    parts.extend(task.args.iter().map(|arg| {
        if arg.chars().any(|character| character.is_whitespace() || character == '"' || character == '\'') {
            serde_json::to_string(arg).unwrap_or_else(|_| arg.clone())
        } else {
            arg.clone()
        }
    }));
    parts.join(" ")
}

fn spawn_task(task: &TaskDefinition) -> Result<Child, String> {
    let mut command = if task.kind == "process" {
        let mut command = Command::new(&task.command);
        command.args(&task.args);
        command
    } else {
        let line = shell_command_line(task);
        shell_command(&line)
    };
    command
        .current_dir(&task.cwd)
        .env("FORCE_COLOR", "1")
        .env("VEYLORA_TASK", &task.label)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    command.spawn().map_err(|error| error.to_string())
}

fn shell_command_line(task: &TaskDefinition) -> String {
    if task.args.is_empty() && task.command.contains(' ') {
        return task.command.clone();
    }
    let mut parts = vec![quote_shell_token(&task.command)];
    parts.extend(task.args.iter().map(|arg| quote_shell_token(arg)));
    parts.join(" ")
}

#[cfg(windows)]
fn quote_shell_token(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_string();
    }
    if !value.chars().any(|character| {
        character.is_whitespace()
            || matches!(character, '"' | '&' | '|' | '<' | '>' | '^' | '(' | ')')
    }) {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('"', "\\\""))
}

#[cfg(not(windows))]
fn quote_shell_token(value: &str) -> String {
    if value.is_empty() {
        return "''".to_string();
    }
    if value
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "-_./:+@%=".contains(character))
    {
        return value.to_string();
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(windows)]
fn shell_command(line: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("cmd");
    command.raw_arg(format!("/d /s /c \"{line}\""));
    command
}

#[cfg(not(windows))]
fn shell_command(line: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", line]);
    command
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

fn nullish_string(value: Option<&Value>) -> Option<String> {
    value
        .filter(|value| !value.is_null())
        .map(js_string)
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                integer.to_string()
            } else if let Some(integer) = number.as_u64() {
                integer.to_string()
            } else if let Some(float) = number.as_f64() {
                if float.fract() == 0.0 && float.abs() < 1e21 {
                    format!("{}", float as i64)
                } else {
                    float.to_string()
                }
            } else {
                number.to_string()
            }
        }
        Value::String(text) => text.clone(),
        Value::Array(items) => items.iter().map(js_string).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|v| v != 0.0).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn normalize_path(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => result.push(prefix.as_os_str()),
            Component::RootDir => result.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !result.pop() && !result.has_root() {
                    result.push("..");
                }
            }
            Component::Normal(part) => result.push(part),
        }
    }
    result
}
