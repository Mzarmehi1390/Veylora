use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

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
