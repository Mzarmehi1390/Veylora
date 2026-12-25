use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

/// Streams chat completions from Ollama or an OpenAI-compatible endpoint and
/// forwards every token to the renderer over `ai:chunk` / `ai:done` / `ai:error`.
pub struct AiService {
    app: AppHandle,
    controllers: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl AiService {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            controllers: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn start(&self, request: Value, settings: Value) {
        let id = request
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        if id.is_empty() {
            return;
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        {
            let mut map = self
                .controllers
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            map.insert(id.clone(), cancelled.clone());
        }
        let app = self.app.clone();
        let controllers = self.controllers.clone();
        std::thread::spawn(move || {
            let result = run(&app, &id, &request, &settings, &cancelled);
            let was_aborted = cancelled.load(Ordering::SeqCst);
            if let Ok(mut map) = controllers.lock() {
                map.remove(&id);
            }
            if was_aborted {
                let _ = app.emit("ai:done", json!({ "id": id }));
                return;
            }
            match result {
                Ok(()) => {
                    let _ = app.emit("ai:done", json!({ "id": id }));
                }
                Err(message) => {
                    let _ = app.emit("ai:error", json!({ "id": id, "message": message }));
                }
            }
        });
    }

    pub fn abort(&self, id: &str) {
        let mut map = self
            .controllers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(flag) = map.remove(id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn abort_all(&self) {
        let mut map = self
            .controllers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for (_, flag) in map.drain() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn run(
    app: &AppHandle,
    id: &str,
    request: &Value,
    settings: &Value,
    cancelled: &Arc<AtomicBool>,
) -> Result<(), String> {
    let provider = settings
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("none");
    if provider == "none" {
        return Err(
            "AI is not configured. Open Settings to choose Ollama or an OpenAI-compatible endpoint."
                .to_string(),
        );
    }
    let endpoint = settings
        .get("endpoint")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    let model = settings
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("");
    let api_key = settings
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("");
    let temperature = settings
        .get("temperature")
        .and_then(Value::as_f64)
        .unwrap_or(0.2);
    let messages = request
        .get("messages")
        .cloned()
        .unwrap_or_else(|| json!([]));

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .build();

    if provider == "ollama" {
        let url = format!("{endpoint}/api/chat");
        let body = json!({
            "model": model,
            "messages": messages,
            "stream": true,
            "options": { "temperature": temperature },
        });
        let response = agent
            .post(&url)
            .set("Content-Type", "application/json")
            .send_json(body);
        let response = match response {
            Ok(response) => response,
            Err(ureq::Error::Status(status, response)) => {
                let text = response.into_string().unwrap_or_default();
                return Err(format!("Ollama request failed ({status}): {text}"));
            }
            Err(error) => return Err(error.to_string()),
        };
        let reader = BufReader::new(response.into_reader());
        stream_lines(reader, cancelled, |line| {
            let value: Value = serde_json::from_str(line).ok()?;
            let content = value.pointer("/message/content").and_then(Value::as_str)?;
            if content.is_empty() {
                return Some(());
            }
            send_chunk(app, id, content);
            Some(())
        })?;
        return Ok(());
    }

    let url = if endpoint.ends_with("/chat/completions") {
        endpoint.clone()
    } else {
        format!("{endpoint}/chat/completions")
    };
    let body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "temperature": temperature,
    });
    let mut request_builder = agent.post(&url).set("Content-Type", "application/json");
    if !api_key.is_empty() {
        request_builder = request_builder.set("Authorization", &format!("Bearer {api_key}"));
    }
    let response = match request_builder.send_json(body) {
        Ok(response) => response,
        Err(ureq::Error::Status(status, response)) => {
            let text = response.into_string().unwrap_or_default();
            return Err(format!("AI request failed ({status}): {text}"));
        }
        Err(error) => return Err(error.to_string()),
    };
    let reader = BufReader::new(response.into_reader());
    stream_lines(reader, cancelled, |line| {
        let payload = line.strip_prefix("data:")?.trim();
        if payload.is_empty() || payload == "[DONE]" {
            return Some(());
        }
        let value: Value = serde_json::from_str(payload).ok()?;
        let content = value
            .pointer("/choices/0/delta/content")
            .and_then(Value::as_str)?;
        if content.is_empty() {
            return Some(());
        }
        send_chunk(app, id, content);
        Some(())
    })
}

fn stream_lines<R: Read, F>(
    reader: BufReader<R>,
    cancelled: &Arc<AtomicBool>,
    mut on_line: F,
) -> Result<(), String>
where
    F: FnMut(&str) -> Option<()>,
{
    for line in reader.lines() {
        if cancelled.load(Ordering::SeqCst) {
            return Ok(());
        }
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                if cancelled.load(Ordering::SeqCst) {
                    return Ok(());
                }
                return Err(error.to_string());
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let _ = on_line(trimmed);
    }
    Ok(())
}

fn send_chunk(app: &AppHandle, id: &str, text: &str) {
    let _ = app.emit("ai:chunk", json!({ "id": id, "text": text }));
}

const COMMAND_OUTPUT_LIMIT: usize = 200_000;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(180);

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

fn resolve_inside(base: &Path, candidate: &Path) -> Option<PathBuf> {
    let absolute = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        base.join(candidate)
    };
    let normalized = normalize_path(&absolute);
    let normalized_base = normalize_path(base);
    if normalized == normalized_base || normalized.starts_with(&normalized_base) {
        Some(normalized)
    } else {
        None
    }
}

fn spawn_output_reader<R: Read + Send + 'static>(
    reader: Option<R>,
    sink: Arc<Mutex<(Vec<u8>, bool)>>,
) -> Option<std::thread::JoinHandle<()>> {
    reader.map(|mut reader| {
        std::thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(count) => {
                        let mut guard = sink.lock().unwrap_or_else(|error| error.into_inner());
                        if guard.0.len() < COMMAND_OUTPUT_LIMIT {
                            let take = count.min(COMMAND_OUTPUT_LIMIT - guard.0.len());
                            guard.0.extend_from_slice(&buffer[..take]);
                            if take < count {
                                guard.1 = true;
                            }
                        } else {
                            guard.1 = true;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
    })
}

/// Runs a follow-up shell command proposed by the agent in the workspace and
/// returns its captured output and exit status.
pub fn run_command(root: Option<&str>, command: &str, cwd: Option<&str>) -> Result<Value, String> {
    let line = command.trim();
    if line.is_empty() {
        return Err("The command is empty.".to_string());
    }
    if let Some(root) = root {
        if crate::remote::is_virtual(root) {
            return crate::remote::run_shell(root, line, cwd);
        }
    }
    let base = match root {
        Some(root) => PathBuf::from(root),
        None => std::env::current_dir().unwrap_or_default(),
    };
    let directory = match cwd.map(str::trim).filter(|value| !value.is_empty()) {
        Some(cwd) => {
            let resolved = resolve_inside(&base, Path::new(cwd))
                .ok_or_else(|| "The command directory is outside the workspace.".to_string())?;
            if !resolved.is_dir() {
                return Err(format!(
                    "The command directory does not exist: {}",
                    resolved.to_string_lossy()
                ));
            }
            resolved
        }
        None => base.clone(),
    };

    let mut shell = if cfg!(windows) {
        let mut cmd = Command::new("cmd");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format!("/d /s /c \"{line}\""));
            cmd.creation_flags(0x0800_0000);
        }
        cmd
    } else {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", line]);
        cmd
    };
    shell
        .current_dir(&directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = shell
        .spawn()
        .map_err(|error| format!("Unable to start the command: {error}"))?;

    let sink: Arc<Mutex<(Vec<u8>, bool)>> = Arc::new(Mutex::new((Vec::new(), false)));
    let stdout_handle = spawn_output_reader(child.stdout.take(), sink.clone());
    let stderr_handle = spawn_output_reader(child.stderr.take(), sink.clone());
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if started.elapsed() > COMMAND_TIMEOUT {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().ok();
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => break None,
        }
    };
    if let Some(handle) = stdout_handle {
        let _ = handle.join();
    }
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }
    let (bytes, truncated) = {
        let guard = sink.lock().unwrap_or_else(|error| error.into_inner());
        (guard.0.clone(), guard.1)
    };
    let output = String::from_utf8_lossy(&bytes).trim_end().to_string();
    let ok = status.as_ref().map(|value| value.success()).unwrap_or(false);
    let exit_code = status
        .as_ref()
        .and_then(|value| value.code())
        .unwrap_or(if timed_out { 124 } else { -1 });
    Ok(json!({
        "ok": ok && !timed_out,
        "exitCode": exit_code,
        "output": output,
        "truncated": truncated,
        "timedOut": timed_out,
    }))
}
