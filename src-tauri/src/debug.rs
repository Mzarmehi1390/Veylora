use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};

use crate::json_store::now_millis;
use crate::lsp::{basename, path_to_file_uri, uri_to_path};

const REQUEST_TIMEOUT_MS: u64 = 20_000;
const INSPECTOR_TIMEOUT_MS: u64 = 20_000;
const LAUNCH_TIMEOUT_MS: u64 = 120_000;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const PYTHON_TYPES: &[&str] = &["python", "debugpy", "python-debugpy", "python-debugger"];
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);
static MASK_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DebugBreakpoint {
    pub path: String,
    pub line: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hit_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugSessionInfo {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub request: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports_function_breakpoints: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports_conditional_breakpoints: Option<bool>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugStackFrame {
    pub id: i64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub line: i64,
    pub column: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugScope {
    pub name: String,
    pub variables_reference: i64,
    pub expensive: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugVariable {
    pub name: String,
    pub value: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub variables_reference: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evaluate_name: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugEvaluateResult {
    pub ok: bool,
    pub value: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variables_reference: Option<i64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DebugExceptionFilter {
    pub filter: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "default", skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type")]
pub enum DebugEvent {
    #[serde(rename = "state")]
    State { session: DebugSessionInfo },
    #[serde(rename = "paused")]
    Paused {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        frames: Vec<DebugStackFrame>,
        #[serde(rename = "hitBreakpointIds")]
        hit_breakpoint_ids: Vec<String>,
    },
    #[serde(rename = "resumed")]
    Resumed,
    #[serde(rename = "output")]
    Output { category: String, text: String },
    #[serde(rename = "breakpoints")]
    Breakpoints {
        path: String,
        breakpoints: Vec<DebugBreakpoint>,
    },
    #[serde(rename = "exceptionFilters")]
    ExceptionFilters {
        filters: Vec<DebugExceptionFilter>,
        active: Vec<String>,
    },
    #[serde(rename = "stopped")]
    Stopped {
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    #[serde(rename = "error")]
    Error { message: String },
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

fn log(message: &str) {
    eprintln!("[debug] {message}");
}

fn get_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn get_non_empty_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    get_str(value, key).filter(|text| !text.is_empty())
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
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

fn to_number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok()
            }
        }
        Some(Value::Bool(flag)) => Some(if *flag { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn number_i64(value: Option<&Value>, fallback: i64) -> i64 {
    to_number(value).map(|number| number as i64).unwrap_or(fallback)
}

fn number_value(value: Option<&Value>, fallback: i64) -> i64 {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|value| value as i64))
            .unwrap_or(fallback),
        Some(Value::Bool(flag)) => i64::from(*flag),
        _ => fallback,
    }
}

fn expand_vars(value: &str, root: Option<&str>) -> String {
    let mut expanded = value.to_string();
    if let Some(root) = root {
        expanded = expanded
            .replace("${workspaceFolder}", root)
            .replace("${workspaceRoot}", root);
    }
    let mut out = String::with_capacity(expanded.len());
    let mut rest = expanded.as_str();
    while let Some(start) = rest.find("${env:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 6..];
        if let Some(end) = after.find('}') {
            let name = &after[..end];
            out.push_str(&std::env::var(name).unwrap_or_default());
            rest = &after[end + 1..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

fn normalize_path(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => result.push(prefix.as_os_str()),
            Component::RootDir => result.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                let popped = result.pop();
                if !popped && !result.has_root() {
                    result.push("..");
                }
            }
            Component::Normal(part) => result.push(part),
        }
    }
    result
}

fn resolve_path(value: &str, root: Option<&str>) -> String {
    let expanded = expand_vars(value, root);
    let path = Path::new(&expanded);
    if path.is_absolute() {
        return normalize_path(path).to_string_lossy().to_string();
    }
    let base = root
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_default();
    normalize_path(&base.join(path)).to_string_lossy().to_string()
}

fn dirname(value: &str) -> String {
    match Path::new(value).parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_string_lossy().to_string(),
        Some(_) => ".".to_string(),
        None => value.to_string(),
    }
}

fn cdp_pause_state(filters: &[String]) -> &'static str {
    if filters.iter().any(|filter| filter == "caught" || filter == "all") {
        "all"
    } else if !filters.is_empty() {
        "uncaught"
    } else {
        "none"
    }
}

fn strip_debugger_banner(text: &str) -> String {
    let kept: Vec<&str> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .filter(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return true;
            }
            !(trimmed.starts_with("Debugger listening on")
                || trimmed.starts_with("For help, see:")
                || trimmed == "Debugger attached"
                || trimmed == "Debugger attached."
                || trimmed.starts_with("Debugger ending")
                || trimmed.starts_with("Waiting for the debugger to disconnect"))
        })
        .collect();
    let filtered = kept.join("\n");
    if filtered.trim().is_empty() {
        String::new()
    } else {
        filtered
    }
}

fn find_ws_url(text: &str) -> Option<String> {
    let start = text.find("ws://")?;
    let rest = &text[start..];
    let end = rest
        .find(|character: char| character.is_whitespace() || character == '"' || character == '\'')
        .unwrap_or(rest.len());
    if end <= 5 {
        return None;
    }
    Some(rest[..end].to_string())
}

fn exit_reason(status: &std::process::ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return format!("signal {signal}");
        }
    }
    format!("exit code {}", status.code().unwrap_or(0))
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

/* -------------------------------------------------------------------------- */
/* Breakpoint condition compiler (Chrome DevTools Protocol)                   */
/* -------------------------------------------------------------------------- */

fn log_message_expression(message: &str) -> String {
    let bytes = message.as_bytes();
    let mut pieces: Vec<String> = Vec::new();
    let mut last_index = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'{' {
            let mut end = index + 1;
            while end < bytes.len() && bytes[end] != b'{' && bytes[end] != b'}' {
                end += 1;
            }
            if end < bytes.len() && bytes[end] == b'}' {
                if index > last_index {
                    pieces.push(serde_json::to_string(&message[last_index..index]).unwrap_or_default());
                }
                let expression = message[index + 1..end].trim();
                pieces.push(if expression.is_empty() {
                    "\"\"".to_string()
                } else {
                    format!("({expression})")
                });
                last_index = end + 1;
                index = end + 1;
                continue;
            }
        }
        index += 1;
    }
    if last_index < message.len() {
        pieces.push(serde_json::to_string(&message[last_index..]).unwrap_or_default());
    }
    if pieces.is_empty() {
        pieces.push("\"\"".to_string());
    }
    let body = if pieces.len() == 1 {
        pieces[0].clone()
    } else {
        pieces.join(" + ")
    };
    format!("console.log({body})")
}

fn hit_condition_expression(breakpoint: &DebugBreakpoint) -> Option<String> {
    let raw = breakpoint.hit_condition.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let (operator, digits) = if let Some(rest) = raw.strip_prefix(">=") {
        (">=", rest)
    } else if let Some(rest) = raw.strip_prefix("<=") {
        ("<=", rest)
    } else if let Some(rest) = raw.strip_prefix("==") {
        ("==", rest)
    } else if let Some(rest) = raw.strip_prefix("!=") {
        ("!=", rest)
    } else if let Some(rest) = raw.strip_prefix('>') {
        (">", rest)
    } else if let Some(rest) = raw.strip_prefix('<') {
        ("<", rest)
    } else if let Some(rest) = raw.strip_prefix('%') {
        ("%", rest)
    } else if let Some(rest) = raw.strip_prefix('=') {
        ("=", rest)
    } else {
        ("=", raw)
    };
    let digits = digits.trim_start();
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value: u64 = digits.parse().ok()?;
    let key_raw = format!(
        "{}:{}:{}",
        breakpoint.path,
        breakpoint.line,
        breakpoint.column.unwrap_or(0)
    );
    let key = serde_json::to_string(&key_raw).unwrap_or_else(|_| "\"\"".to_string());
    let store = "(globalThis.__veyloraBreakpointHits = globalThis.__veyloraBreakpointHits || {})";
    let increment = format!("({store}[{key}] = ({store}[{key}] || 0) + 1)");
    let count = format!("{store}[{key}]");
    if operator == "%" {
        if value == 0 {
            return None;
        }
        return Some(format!("({increment}, ({count} % {value}) === 0)"));
    }
    let symbol = match operator {
        "=" | "==" => "===",
        "!=" => "!==",
        other => other,
    };
    Some(format!("({increment}, {count} {symbol} {value})"))
}

fn build_cdp_breakpoint_condition(breakpoint: &DebugBreakpoint) -> Option<String> {
    let mut gates: Vec<String> = Vec::new();
    if let Some(hit) = hit_condition_expression(breakpoint) {
        gates.push(hit);
    }
    if let Some(condition) = breakpoint.condition.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        gates.push(format!("({condition})"));
    }
    if let Some(log_message) = breakpoint.log_message.as_deref().filter(|value| !value.is_empty()) {
        let log = log_message_expression(log_message);
        let gate = if gates.is_empty() {
            String::new()
        } else {
            format!("({}) && ", gates.join(" && "))
        };
        return Some(format!("({gate}{log}, false)"));
    }
    if gates.is_empty() {
        None
    } else {
        Some(gates.join(" && "))
    }
}

/* -------------------------------------------------------------------------- */
/* WebSocket client (Chrome DevTools Protocol transport)                      */
/* -------------------------------------------------------------------------- */

fn random_bytes(len: usize) -> Vec<u8> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let counter = MASK_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut seed = nanos
        ^ ((std::process::id() as u64) << 32)
        ^ counter.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    if seed == 0 {
        seed = 0x1234_5678_9ABC_DEF0;
    }
    let mut out = Vec::with_capacity(len);
    while out.len() < len {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        out.extend_from_slice(&seed.to_le_bytes());
    }
    out.truncate(len);
    out
}

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut hash: [u32; 5] = [0x6745_2301, 0xEFCD_AB89, 0x98BA_DCFE, 0x1032_5476, 0xC3D2_E1F0];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in message.chunks_exact(64) {
        let mut words = [0u32; 80];
        for index in 0..16 {
            words[index] = u32::from_be_bytes([
                chunk[index * 4],
                chunk[index * 4 + 1],
                chunk[index * 4 + 2],
                chunk[index * 4 + 3],
            ]);
        }
        for index in 16..80 {
            words[index] = (words[index - 3]
                ^ words[index - 8]
                ^ words[index - 14]
                ^ words[index - 16])
                .rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (hash[0], hash[1], hash[2], hash[3], hash[4]);
        for index in 0..80 {
            let (f, k) = match index {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDCu32),
                _ => (b ^ c ^ d, 0xCA62_C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(words[index]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        hash[0] = hash[0].wrapping_add(a);
        hash[1] = hash[1].wrapping_add(b);
        hash[2] = hash[2].wrapping_add(c);
        hash[3] = hash[3].wrapping_add(d);
        hash[4] = hash[4].wrapping_add(e);
    }
    let mut out = [0u8; 20];
    for (index, value) in hash.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&value.to_be_bytes());
    }
    out
}

struct WsSocket {
    writer: Mutex<TcpStream>,
    control: TcpStream,
}

impl WsSocket {
    fn send_json(&self, message: &Value) -> Result<(), String> {
        let body = serde_json::to_vec(message).map_err(|error| error.to_string())?;
        self.send_frame(0x1, &body)
    }

    fn send_frame(&self, opcode: u8, payload: &[u8]) -> Result<(), String> {
        let mut stream = self.writer.lock().unwrap_or_else(|error| error.into_inner());
        write_ws_frame(&mut stream, opcode, payload).map_err(|error| error.to_string())
    }

    fn close(&self) {
        let _ = self.control.shutdown(Shutdown::Both);
    }
}

fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> std::io::Result<()> {
    let mask = random_bytes(4);
    let length = payload.len();
    let mut header = Vec::with_capacity(14 + length);
    header.push(0x80 | (opcode & 0x0f));
    if length < 126 {
        header.push(0x80 | length as u8);
    } else if length <= 0xffff {
        header.push(0x80 | 126);
        header.extend_from_slice(&(length as u16).to_be_bytes());
    } else {
        header.push(0x80 | 127);
        header.extend_from_slice(&(length as u64).to_be_bytes());
    }
    header.extend_from_slice(&mask);
    for (index, byte) in payload.iter().enumerate() {
        header.push(byte ^ mask[index % 4]);
    }
    stream.write_all(&header)?;
    stream.flush()
}

struct WsReader {
    stream: TcpStream,
    buffer: Vec<u8>,
    position: usize,
}

impl WsReader {
    fn ensure(&mut self, needed: usize) -> std::io::Result<bool> {
        while self.buffer.len() - self.position < needed {
            let mut chunk = [0u8; 8192];
            match self.stream.read(&mut chunk) {
                Ok(0) => return Ok(self.buffer.len() - self.position >= needed),
                Ok(count) => self.buffer.extend_from_slice(&chunk[..count]),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(true)
    }

    fn read_bytes(&mut self, count: usize) -> std::io::Result<Option<Vec<u8>>> {
        if !self.ensure(count)? {
            return Ok(None);
        }
        let bytes = self.buffer[self.position..self.position + count].to_vec();
        self.position += count;
        if self.position == self.buffer.len() {
            self.buffer.clear();
            self.position = 0;
        }
        Ok(Some(bytes))
    }

    fn read_frame(&mut self) -> std::io::Result<Option<(bool, u8, Vec<u8>)>> {
        let Some(header) = self.read_bytes(2)? else {
            return Ok(None);
        };
        let fin = header[0] & 0x80 != 0;
        let opcode = header[0] & 0x0f;
        let masked = header[1] & 0x80 != 0;
        let mut length = (header[1] & 0x7f) as usize;
        if length == 126 {
            let Some(extended) = self.read_bytes(2)? else {
                return Ok(None);
            };
            length = u16::from_be_bytes([extended[0], extended[1]]) as usize;
        } else if length == 127 {
            let Some(extended) = self.read_bytes(8)? else {
                return Ok(None);
            };
            let mut size_bytes = [0u8; 8];
            size_bytes.copy_from_slice(&extended);
            let size = u64::from_be_bytes(size_bytes);
            if size > MAX_FRAME_BYTES as u64 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "WebSocket frame too large",
                ));
            }
            length = size as usize;
        }
        let mask = if masked { self.read_bytes(4)? } else { None };
        let payload = if length == 0 {
            Some(Vec::new())
        } else {
            self.read_bytes(length)?
        };
        let Some(mut payload) = payload else {
            return Ok(None);
        };
        if let Some(mask) = mask {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
        }
        Ok(Some((fin, opcode, payload)))
    }
}

fn connect_ws(url: &str) -> Result<(WsSocket, WsReader), String> {
    let rest = url
        .strip_prefix("ws://")
        .ok_or_else(|| "Unsupported debugger WebSocket URL.".to_string())?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, "/"),
    };
    let path = if path.is_empty() { "/" } else { path };
    let has_port = if authority.starts_with('[') {
        authority
            .find(']')
            .map(|index| authority[index + 1..].starts_with(':'))
            .unwrap_or(false)
    } else {
        authority.contains(':')
    };
    let address = if has_port {
        authority.to_string()
    } else {
        format!("{authority}:80")
    };
    let addresses: Vec<SocketAddr> = address
        .to_socket_addrs()
        .map_err(|_| "Could not connect to the debugger WebSocket.".to_string())?
        .collect();
    if addresses.is_empty() {
        return Err("Could not connect to the debugger WebSocket.".to_string());
    }
    let connect_deadline = Instant::now() + Duration::from_secs(10);
    let mut stream: Option<TcpStream> = None;
    for addr in addresses {
        let remaining = connect_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(&addr, remaining) {
            Ok(connected) => {
                stream = Some(connected);
                break;
            }
            Err(_) => continue,
        }
    }
    let Some(mut stream) = stream else {
        if Instant::now() >= connect_deadline {
            return Err("Timed out connecting to the debugger WebSocket.".to_string());
        }
        return Err("Could not connect to the debugger WebSocket.".to_string());
    };
    let _ = stream.set_nodelay(true);
    let key = base64::engine::general_purpose::STANDARD.encode(random_bytes(16));
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {authority}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    let handshake_deadline = Instant::now() + Duration::from_secs(10);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    stream
        .write_all(request.as_bytes())
        .map_err(|_| "Could not connect to the debugger WebSocket.".to_string())?;
    let mut received: Vec<u8> = Vec::new();
    let header_end = loop {
        if let Some(index) = received.windows(4).position(|window| window == &b"\r\n\r\n"[..]) {
            break index;
        }
        let remaining = handshake_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Timed out connecting to the debugger WebSocket.".to_string());
        }
        let _ = stream.set_read_timeout(Some(remaining.min(Duration::from_millis(500))));
        let mut chunk = [0u8; 4096];
        match stream.read(&mut chunk) {
            Ok(0) => {
                return Err("The debugger WebSocket closed before it was ready.".to_string());
            }
            Ok(count) => {
                received.extend_from_slice(&chunk[..count]);
                if received.len() > 64 * 1024 {
                    return Err("Could not connect to the debugger WebSocket.".to_string());
                }
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return Err("Could not connect to the debugger WebSocket.".to_string()),
        }
    };
    let header_text = String::from_utf8_lossy(&received[..header_end]).to_string();
    let mut lines = header_text.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    if !status_line.contains("101") {
        return Err("Could not connect to the debugger WebSocket.".to_string());
    }
    let mut accept: Option<String> = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("sec-websocket-accept") {
                accept = Some(value.trim().to_string());
            }
        }
    }
    let expected = base64::engine::general_purpose::STANDARD.encode(sha1(
        format!("{key}{WS_GUID}").as_bytes(),
    ));
    if accept.as_deref() != Some(expected.as_str()) {
        return Err("Could not connect to the debugger WebSocket.".to_string());
    }
    let leftover = received[header_end + 4..].to_vec();
    let writer = stream
        .try_clone()
        .map_err(|_| "Could not connect to the debugger WebSocket.".to_string())?;
    let control = stream
        .try_clone()
        .map_err(|_| "Could not connect to the debugger WebSocket.".to_string())?;
    let _ = writer.set_nodelay(true);
    let _ = stream.set_read_timeout(None);
    Ok((
        WsSocket {
            writer: Mutex::new(writer),
            control,
        },
        WsReader {
            stream,
            buffer: leftover,
            position: 0,
        },
    ))
}

/* -------------------------------------------------------------------------- */
/* HTTP helper (Node inspector discovery)                                     */
/* -------------------------------------------------------------------------- */

fn http_get(host: &str, port: u16, path: &str, timeout: Duration) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    let address = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let addresses: Vec<SocketAddr> = address
        .to_socket_addrs()
        .map_err(|error| error.to_string())?
        .collect();
    let mut last_error = String::from("connection failed");
    let mut stream: Option<TcpStream> = None;
    for addr in addresses {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(&addr, remaining) {
            Ok(connected) => {
                stream = Some(connected);
                break;
            }
            Err(error) => last_error = error.to_string(),
        }
    }
    let Some(mut stream) = stream else {
        return Err(last_error);
    };
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| error.to_string())?;
    let mut response: Vec<u8> = Vec::new();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let _ = stream.set_read_timeout(Some(remaining.min(Duration::from_millis(500))));
        let mut chunk = [0u8; 8192];
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => response.extend_from_slice(&chunk[..count]),
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    let header_end = response
        .windows(4)
        .position(|window| window == &b"\r\n\r\n"[..])
        .ok_or_else(|| "empty response".to_string())?;
    let header_text = String::from_utf8_lossy(&response[..header_end]).to_lowercase();
    let body = &response[header_end + 4..];
    let decoded = if header_text.contains("transfer-encoding: chunked") {
        decode_chunked(body)
    } else if let Some(position) = header_text.find("content-length:") {
        let length = header_text[position + 15..]
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .parse::<usize>()
            .unwrap_or(body.len());
        body[..body.len().min(length)].to_vec()
    } else {
        body.to_vec()
    };
    Ok(String::from_utf8_lossy(&decoded).into_owned())
}

fn decode_chunked(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut index = 0usize;
    while index < body.len() {
        let Some(line_end) = body[index..].windows(2).position(|window| window == &b"\r\n"[..]) else {
            break;
        };
        let line = String::from_utf8_lossy(&body[index..index + line_end]);
        let size_text = line.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(size_text, 16) else {
            break;
        };
        index += line_end + 2;
        if size == 0 {
            break;
        }
        let end = (index + size).min(body.len());
        out.extend_from_slice(&body[index..end]);
        index = end + 2;
    }
    out
}

/* -------------------------------------------------------------------------- */
/* Node.js inspector debugger (Chrome DevTools Protocol)                      */
/* -------------------------------------------------------------------------- */

#[derive(Clone)]
struct CdpScope {
    scope_type: String,
    scope_name: Option<String>,
    object_id: Option<String>,
    expensive: bool,
}

#[derive(Clone)]
struct CdpCallFrame {
    call_frame_id: String,
    function_name: String,
    url: String,
    script_id: String,
    line_number: i64,
    column_number: i64,
    scope_chain: Vec<CdpScope>,
}

struct RefStore {
    next: i64,
    refs: HashMap<i64, String>,
}

struct CdpSession {
    self_ref: Weak<CdpSession>,
    service: Weak<DebugService>,
    app: AppHandle,
    config: Value,
    root: Option<String>,
    info: Mutex<DebugSessionInfo>,
    socket: Mutex<Option<Arc<WsSocket>>>,
    child: Arc<Mutex<Option<Child>>>,
    seq: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    scripts: Mutex<HashMap<String, String>>,
    applied_breakpoints: Mutex<HashMap<String, Vec<String>>>,
    applied_function_breakpoints: Mutex<HashMap<String, String>>,
    call_frames: Mutex<Vec<CdpCallFrame>>,
    refs: Mutex<RefStore>,
    entry_pause_handled: AtomicBool,
    ended: AtomicBool,
    main_context_id: Mutex<Option<i64>>,
    function_breakpoints: Mutex<Vec<String>>,
}

impl CdpSession {
    fn new(
        config: Value,
        root: Option<String>,
        app: AppHandle,
        service: Weak<DebugService>,
        info: DebugSessionInfo,
        function_breakpoints: Vec<String>,
    ) -> Arc<Self> {
        Arc::new_cyclic(|weak| Self {
            self_ref: weak.clone(),
            service,
            app,
            config,
            root,
            info: Mutex::new(info),
            socket: Mutex::new(None),
            child: Arc::new(Mutex::new(None)),
            seq: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
            scripts: Mutex::new(HashMap::new()),
            applied_breakpoints: Mutex::new(HashMap::new()),
            applied_function_breakpoints: Mutex::new(HashMap::new()),
            call_frames: Mutex::new(Vec::new()),
            refs: Mutex::new(RefStore {
                next: 0,
                refs: HashMap::new(),
            }),
            entry_pause_handled: AtomicBool::new(false),
            ended: AtomicBool::new(false),
            main_context_id: Mutex::new(None),
            function_breakpoints: Mutex::new(function_breakpoints),
        })
    }

    fn info(&self) -> DebugSessionInfo {
        self.info
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    fn set_state(&self, state: &str) -> DebugSessionInfo {
        let mut info = self.info.lock().unwrap_or_else(|error| error.into_inner());
        info.state = state.to_string();
        info.clone()
    }

    fn is_ended(&self) -> bool {
        self.ended.load(Ordering::SeqCst)
    }

    fn require_active(&self) -> Result<(), String> {
        if self.is_ended() {
            Err("There is no active debug session.".to_string())
        } else {
            Ok(())
        }
    }

    fn emit(&self, event: DebugEvent) {
        let _ = self.app.emit("debug:event", &event);
    }

    fn log(&self, message: &str) {
        log(message);
    }

    fn update_function_breakpoints(&self, names: Vec<String>) {
        *self
            .function_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = names;
    }

    fn discover_inspector(&self) -> Result<String, String> {
        let host = self
            .config
            .get("host")
            .and_then(Value::as_str)
            .or_else(|| self.config.get("address").and_then(Value::as_str))
            .unwrap_or("127.0.0.1");
        let port = number_value(self.config.get("port"), 0);
        let port = if port > 0 { port } else { 9229 };
        let endpoint = format!("http://{host}:{port}/json/list");
        let body = http_get(host, port as u16, "/json/list", Duration::from_secs(5)).map_err(|error| {
            format!(
                "Could not reach the Node inspector at {endpoint}. Start the target with --inspect and check the port. ({error})"
            )
        })?;
        let list: Value = serde_json::from_str(&body).map_err(|error| {
            format!(
                "Could not reach the Node inspector at {endpoint}. Start the target with --inspect and check the port. ({error})"
            )
        })?;
        if let Some(items) = list.as_array() {
            for entry in items {
                if let Some(url) = entry.get("webSocketDebuggerUrl").and_then(Value::as_str) {
                    if !url.is_empty() {
                        return Ok(url.to_string());
                    }
                }
            }
        }
        Err(format!(
            "No debuggable Node target was found at {endpoint}."
        ))
    }

    fn launch_node(&self) -> Result<String, String> {
        let root = self.root.as_deref();
        let cwd = if let Some(cwd) = get_non_empty_str(&self.config, "cwd") {
            expand_vars(cwd, root)
        } else if let Some(program) = get_non_empty_str(&self.config, "program") {
            dirname(&resolve_path(program, root))
        } else {
            root.map(str::to_string).unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|path| path.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            })
        };
        let program_value = get_non_empty_str(&self.config, "program")
            .ok_or_else(|| "The launch configuration is missing a \"program\" entry.".to_string())?;
        let program = resolve_path(program_value, root);
        let runtime = get_non_empty_str(&self.config, "runtimeExecutable")
            .map(|value| expand_vars(value, root))
            .unwrap_or_else(|| "node".to_string());
        let host = self
            .config
            .get("host")
            .and_then(Value::as_str)
            .unwrap_or("127.0.0.1");
        let port = number_value(self.config.get("port"), 0);
        let mut args: Vec<String> = Vec::new();
        if let Some(runtime_args) = self.config.get("runtimeArgs").and_then(Value::as_array) {
            for arg in runtime_args {
                args.push(expand_vars(&js_string(arg), root));
            }
        }
        args.push(format!("--inspect-brk={host}:{port}"));
        args.push(program);
        if let Some(script_args) = self.config.get("args").and_then(Value::as_array) {
            for arg in script_args {
                args.push(expand_vars(&js_string(arg), root));
            }
        }
        self.log(&format!("Launching {runtime} {}", args.join(" ")));
        let mut command = Command::new(&runtime);
        command
            .args(&args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(env) = self.config.get("env").and_then(Value::as_object) {
            for (key, value) in env {
                if value.is_null() {
                    command.env_remove(key);
                } else {
                    command.env(key, expand_vars(&js_string(value), root));
                }
            }
        }
        hide_console(&mut command);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let message = format!("Could not start {runtime}: {error}");
                self.emit(DebugEvent::Error {
                    message: message.clone(),
                });
                self.finish("failed");
                return Err(message);
            }
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            let mut guard = self.child.lock().unwrap_or_else(|error| error.into_inner());
            *guard = Some(child);
        }
        let session_arc = self.self_ref.upgrade();

        if let Some(stdout) = stdout {
            let app = self.app.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-node-stdout".to_string())
                .spawn(move || {
                    let mut reader = stdout;
                    let mut buffer = [0u8; 4096];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(count) => {
                                let text = String::from_utf8_lossy(&buffer[..count]).into_owned();
                                let _ = app.emit(
                                    "debug:event",
                                    &DebugEvent::Output {
                                        category: "stdout".to_string(),
                                        text,
                                    },
                                );
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                });
        }
        let (discovery_tx, discovery_rx) = mpsc::channel::<String>();
        if let Some(stderr) = stderr {
            let app = self.app.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-node-stderr".to_string())
                .spawn(move || {
                    let mut reader = stderr;
                    let mut buffer = [0u8; 4096];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(count) => {
                                let raw = String::from_utf8_lossy(&buffer[..count]).into_owned();
                                let _ = discovery_tx.send(raw.clone());
                                let clean = strip_debugger_banner(&raw);
                                if !clean.is_empty() {
                                    let _ = app.emit(
                                        "debug:event",
                                        &DebugEvent::Output {
                                            category: "stderr".to_string(),
                                            text: clean,
                                        },
                                    );
                                }
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                });
        }
        let exit_code: Arc<Mutex<Option<Option<i32>>>> = Arc::new(Mutex::new(None));
        if let Some(session) = session_arc {
            let child_handle = self.child.clone();
            let exit_signal = exit_code.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-node-wait".to_string())
                .spawn(move || loop {
                    std::thread::sleep(Duration::from_millis(50));
                    let exit = {
                        let mut guard = child_handle.lock().unwrap_or_else(|error| error.into_inner());
                        match guard.as_mut() {
                            Some(process) => match process.try_wait() {
                                Ok(Some(status)) => Some(Some(status)),
                                Ok(None) => None,
                                Err(_) => Some(None),
                            },
                            None => Some(None),
                        }
                    };
                    match exit {
                        None => continue,
                        Some(status) => {
                            let code = status.as_ref().and_then(|value| value.code());
                            {
                                let mut slot = exit_signal.lock().unwrap_or_else(|error| error.into_inner());
                                *slot = Some(code);
                            }
                            if let Some(status) = status {
                                session.finish(&exit_reason(&status));
                            } else {
                                session.finish("exit code 0");
                            }
                            break;
                        }
                    }
                });
        }

        let deadline = Instant::now() + Duration::from_millis(INSPECTOR_TIMEOUT_MS);
        let mut stderr_buffer = String::new();
        loop {
            if let Some(code) = *exit_code.lock().unwrap_or_else(|error| error.into_inner()) {
                return Err(format!(
                    "The process exited before the debugger attached (code {}).",
                    code.unwrap_or(0)
                ));
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "Timed out waiting for the Node inspector. Make sure \"{runtime}\" supports --inspect and the program starts."
                ));
            }
            match discovery_rx.recv_timeout((deadline - now).min(Duration::from_millis(100))) {
                Ok(text) => {
                    stderr_buffer.push_str(&text);
                    let char_count = stderr_buffer.chars().count();
                    if char_count > 8192 {
                        stderr_buffer = stderr_buffer.chars().skip(char_count - 8192).collect();
                    }
                    if let Some(url) = find_ws_url(&stderr_buffer) {
                        return Ok(url);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
    }

    fn connect(
        &self,
        url: &str,
        initial_breakpoints: &HashMap<String, Vec<DebugBreakpoint>>,
    ) -> Result<(), String> {
        let (socket, reader) = connect_ws(url)?;
        let socket = Arc::new(socket);
        {
            let mut guard = self.socket.lock().unwrap_or_else(|error| error.into_inner());
            *guard = Some(socket.clone());
        }
        if let Some(session) = self.self_ref.upgrade() {
            let _ = std::thread::Builder::new()
                .name("veylora-cdp-reader".to_string())
                .spawn(move || cdp_reader_loop(session, reader));
        }
        self.request("Runtime.enable", None)?;
        self.request("Debugger.enable", None)?;
        self.request("Debugger.setAsyncCallStackDepth", Some(json!({ "maxDepth": 32 })))?;
        let active_filters = {
            match self.service.upgrade() {
                Some(service) => service.exception_filters_snapshot(),
                None => None,
            }
        };
        let filters = active_filters.unwrap_or_else(|| vec!["uncaught".to_string()]);
        self.request(
            "Debugger.setPauseOnExceptions",
            Some(json!({ "state": cdp_pause_state(&filters) })),
        )?;
        for (file, breakpoints) in initial_breakpoints {
            if !breakpoints.is_empty() {
                self.apply_breakpoints(file, breakpoints);
            }
        }
        self.apply_function_breakpoints();
        let _ = self.request("Runtime.runIfWaitingForDebugger", None);
        Ok(())
    }

    fn request(&self, method: &str, params: Option<Value>) -> Result<Value, String> {
        if self.is_ended() {
            return Err("There is no active debug session.".to_string());
        }
        let socket = {
            let guard = self.socket.lock().unwrap_or_else(|error| error.into_inner());
            guard.clone()
        };
        let Some(socket) = socket else {
            return Err("There is no active debug session.".to_string());
        };
        let id = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let (sender, receiver) = mpsc::channel::<Result<Value, String>>();
        {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.insert(id, sender);
        }
        let mut message = json!({ "id": id, "method": method });
        if let Some(params) = params {
            if let Some(object) = message.as_object_mut() {
                object.insert("params".to_string(), params);
            }
        }
        if let Err(error) = socket.send_json(&message) {
            self.pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&id);
            return Err(error);
        }
        match receiver.recv_timeout(Duration::from_millis(REQUEST_TIMEOUT_MS)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let removed = self
                    .pending
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .remove(&id);
                if removed.is_some() {
                    Err(format!("{method} timed out."))
                } else {
                    match receiver.recv_timeout(Duration::from_millis(100)) {
                        Ok(result) => result,
                        Err(_) => Err(format!("{method} timed out.")),
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("The debug session ended.".to_string())
            }
        }
    }

    fn reject_pending(&self, message: &str) {
        let senders: Vec<mpsc::Sender<Result<Value, String>>> = {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.drain().map(|(_, sender)| sender).collect()
        };
        for sender in senders {
            let _ = sender.send(Err(message.to_string()));
        }
    }

    fn finish(&self, reason: &str) {
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(service) = self.service.upgrade() {
            service.cdp_finished(&self.info().id);
        }
        self.reject_pending("The debug session ended.");
        if let Some(socket) = self
            .socket
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        {
            socket.close();
        }
        self.kill_child();
        self.emit(DebugEvent::Stopped {
            reason: Some(reason.to_string()),
        });
    }

    fn dispose(&self, kill: bool) {
        self.ended.store(true, Ordering::SeqCst);
        self.reject_pending("The debug session was stopped.");
        if let Some(socket) = self
            .socket
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        {
            socket.close();
        }
        if kill {
            self.kill_child();
        }
        {
            let mut frames = self.call_frames.lock().unwrap_or_else(|error| error.into_inner());
            frames.clear();
        }
        {
            let mut refs = self.refs.lock().unwrap_or_else(|error| error.into_inner());
            refs.refs.clear();
            refs.next = 0;
        }
    }

    fn kill_child(&self) {
        let mut guard = self.child.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(child) = guard.as_mut() {
            let _ = child.kill();
        }
    }

    fn add_ref(&self, object_id: Option<&str>) -> i64 {
        let Some(object_id) = object_id.filter(|value| !value.is_empty()) else {
            return 0;
        };
        let mut refs = self.refs.lock().unwrap_or_else(|error| error.into_inner());
        refs.next += 1;
        let next = refs.next;
        refs.refs.insert(next, object_id.to_string());
        next
    }

    fn apply_breakpoints(&self, file: &str, breakpoints: &[DebugBreakpoint]) -> Vec<DebugBreakpoint> {
        let url = path_to_file_uri(file);
        let previous = {
            let mut applied = self
                .applied_breakpoints
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            applied.remove(&url).unwrap_or_default()
        };
        for breakpoint_id in previous {
            let _ = self.request(
                "Debugger.removeBreakpoint",
                Some(json!({ "breakpointId": breakpoint_id })),
            );
        }
        let mut assigned: Vec<String> = Vec::new();
        let mut resolved: Vec<DebugBreakpoint> = Vec::new();
        for breakpoint in breakpoints {
            if breakpoint.enabled == Some(false) {
                let mut next = breakpoint.clone();
                next.verified = Some(false);
                resolved.push(next);
                continue;
            }
            let line_number = (breakpoint.line - 1).max(0);
            let column_number = breakpoint
                .column
                .filter(|column| *column > 0)
                .map(|column| column - 1)
                .unwrap_or(0);
            let mut params = Map::new();
            params.insert("url".to_string(), json!(url));
            params.insert("lineNumber".to_string(), json!(line_number));
            params.insert("columnNumber".to_string(), json!(column_number));
            if let Some(condition) = build_cdp_breakpoint_condition(breakpoint) {
                params.insert("condition".to_string(), json!(condition));
            }
            match self.request("Debugger.setBreakpointByUrl", Some(Value::Object(params))) {
                Ok(response) => {
                    let breakpoint_id = response
                        .get("breakpointId")
                        .map(js_string)
                        .unwrap_or_default();
                    let verified = response
                        .get("locations")
                        .and_then(Value::as_array)
                        .map(|locations| !locations.is_empty())
                        .unwrap_or(false);
                    assigned.push(breakpoint_id.clone());
                    let mut next = breakpoint.clone();
                    next.id = Some(breakpoint_id);
                    next.verified = Some(verified);
                    resolved.push(next);
                }
                Err(_) => {
                    let mut next = breakpoint.clone();
                    next.verified = Some(false);
                    resolved.push(next);
                }
            }
        }
        self.applied_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(url, assigned);
        self.emit(DebugEvent::Breakpoints {
            path: file.to_string(),
            breakpoints: resolved.clone(),
        });
        resolved
    }

    fn apply_function_breakpoints(&self) {
        if self.is_ended() {
            return;
        }
        let desired = self
            .function_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let applied_snapshot: Vec<(String, String)> = self
            .applied_function_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .map(|(name, id)| (name.clone(), id.clone()))
            .collect();
        for (name, breakpoint_id) in applied_snapshot {
            if desired.iter().any(|entry| entry == &name) {
                continue;
            }
            let _ = self.request(
                "Debugger.removeBreakpoint",
                Some(json!({ "breakpointId": breakpoint_id })),
            );
            self.applied_function_breakpoints
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&name);
        }
        let pending: Vec<String> = {
            let applied = self
                .applied_function_breakpoints
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            desired
                .iter()
                .filter(|name| !applied.contains_key(name.as_str()))
                .cloned()
                .collect()
        };
        if pending.is_empty() {
            return;
        }
        let _ = self.request(
            "Runtime.releaseObjectGroup",
            Some(json!({ "objectGroup": "veylora-function-breakpoints" })),
        );
        for name in pending {
            let frame_id = self
                .call_frames
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .first()
                .map(|frame| frame.call_frame_id.clone());
            let evaluated = match frame_id {
                Some(frame_id) => self.request(
                    "Debugger.evaluateOnCallFrame",
                    Some(json!({
                        "callFrameId": frame_id,
                        "expression": name,
                        "objectGroup": "veylora-function-breakpoints",
                        "throwOnSideEffect": true
                    })),
                ),
                None => self.request(
                    "Runtime.evaluate",
                    Some(json!({
                        "expression": name,
                        "silent": true,
                        "objectGroup": "veylora-function-breakpoints"
                    })),
                ),
            };
            let Ok(evaluated) = evaluated else {
                continue;
            };
            let Some(object_id) = evaluated
                .pointer("/result/objectId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            else {
                continue;
            };
            if let Ok(response) = self.request(
                "Debugger.setBreakpointOnFunctionCall",
                Some(json!({ "objectId": object_id })),
            ) {
                if let Some(breakpoint_id) = response
                    .get("breakpointId")
                    .filter(|value| !value.is_null())
                    .map(js_string)
                {
                    if !breakpoint_id.is_empty() {
                        self.applied_function_breakpoints
                            .lock()
                            .unwrap_or_else(|error| error.into_inner())
                            .insert(name, breakpoint_id);
                    }
                }
            }
        }
    }

    fn scopes(&self, frame_id: i64) -> Vec<DebugScope> {
        if frame_id < 1 {
            return Vec::new();
        }
        let frame = {
            let frames = self.call_frames.lock().unwrap_or_else(|error| error.into_inner());
            frames.get((frame_id - 1) as usize).cloned()
        };
        let Some(frame) = frame else {
            return Vec::new();
        };
        frame
            .scope_chain
            .iter()
            .map(|scope| DebugScope {
                name: scope_label(&scope.scope_type, scope.scope_name.as_deref()),
                variables_reference: self.add_ref(scope.object_id.as_deref()),
                expensive: scope.expensive,
            })
            .collect()
    }

    fn variables(&self, variables_reference: i64) -> Vec<DebugVariable> {
        let object_id = {
            let refs = self.refs.lock().unwrap_or_else(|error| error.into_inner());
            refs.refs.get(&variables_reference).cloned()
        };
        let Some(object_id) = object_id else {
            return Vec::new();
        };
        let Ok(response) = self.request(
            "Runtime.getProperties",
            Some(json!({
                "objectId": object_id,
                "ownProperties": true,
                "accessorPropertiesOnly": false,
                "generatePreview": true,
                "nonIndexedPropertiesOnly": false
            })),
        ) else {
            return Vec::new();
        };
        let Some(properties) = response.get("result").and_then(Value::as_array) else {
            return Vec::new();
        };
        let mut variables = Vec::new();
        for property in properties {
            if property.get("enumerable").and_then(Value::as_bool) == Some(false) {
                continue;
            }
            if truthy(property.get("symbol")) {
                continue;
            }
            let name = get_str(property, "name").unwrap_or("").to_string();
            let value_option = property.get("value").filter(|value| truthy(Some(*value)));
            if value_option.is_none() && truthy(property.get("get")) {
                variables.push(DebugVariable {
                    name,
                    value: "(getter)".to_string(),
                    kind: Some("accessor".to_string()),
                    variables_reference: 0,
                    evaluate_name: None,
                });
                continue;
            }
            let value = property.get("value");
            let object_id = value.and_then(|entry| entry.get("objectId")).and_then(Value::as_str);
            variables.push(DebugVariable {
                name: name.clone(),
                value: describe_remote(value, false),
                kind: value
                    .and_then(|entry| entry.get("type"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                variables_reference: if object_id.map(|id| !id.is_empty()).unwrap_or(false) {
                    self.add_ref(object_id)
                } else {
                    0
                },
                evaluate_name: Some(name),
            });
        }
        variables
    }

    fn evaluate(&self, expression: &str, frame_id: Option<i64>) -> DebugEvaluateResult {
        let frame = frame_id
            .filter(|id| *id > 0)
            .and_then(|id| {
                let frames = self.call_frames.lock().unwrap_or_else(|error| error.into_inner());
                frames.get((id - 1) as usize).cloned()
            });
        let response = match frame {
            Some(frame) => self.request(
                "Debugger.evaluateOnCallFrame",
                Some(json!({
                    "callFrameId": frame.call_frame_id,
                    "expression": expression,
                    "generatePreview": true,
                    "includeCommandLineAPI": true,
                    "throwOnSideEffect": false,
                    "silent": false
                })),
            ),
            None => self.request(
                "Runtime.evaluate",
                Some(json!({
                    "expression": expression,
                    "generatePreview": true,
                    "includeCommandLineAPI": true,
                    "awaitPromise": true,
                    "silent": false
                })),
            ),
        };
        let response = match response {
            Ok(response) => response,
            Err(message) => {
                return DebugEvaluateResult {
                    ok: false,
                    value: message,
                    kind: None,
                    variables_reference: None,
                };
            }
        };
        if let Some(details) = response.get("exceptionDetails").filter(|value| truthy(Some(*value))) {
            return DebugEvaluateResult {
                ok: false,
                value: exception_text(details),
                kind: None,
                variables_reference: None,
            };
        }
        let result = response.get("result");
        let object_id = result
            .and_then(|entry| entry.get("objectId"))
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty());
        DebugEvaluateResult {
            ok: true,
            value: describe_remote(result, false),
            kind: result
                .and_then(|entry| entry.get("type"))
                .and_then(Value::as_str)
                .map(str::to_string),
            variables_reference: Some(match object_id {
                Some(object_id) => self.add_ref(Some(object_id)),
                None => 0,
            }),
        }
    }

    fn handle_message(&self, message: Value) {
        if let Some(id) = message.get("id").and_then(Value::as_u64) {
            let sender = self
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&id);
            if let Some(sender) = sender {
                if let Some(error) = message.get("error").filter(|value| !value.is_null()) {
                    let text = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let _ = sender.send(Err(text));
                } else {
                    let result = message.get("result").cloned().unwrap_or_else(|| json!({}));
                    let _ = sender.send(Ok(result));
                }
            }
            return;
        }
        let Some(method) = message.get("method").and_then(Value::as_str).map(str::to_string) else {
            return;
        };
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        self.handle_event(&method, &params);
    }

    fn handle_event(&self, method: &str, params: &Value) {
        match method {
            "Runtime.executionContextCreated" => {
                let mut main = self
                    .main_context_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if main.is_none() {
                    let context = params.get("context");
                    if let Some(id) = context
                        .and_then(|entry| entry.get("id"))
                        .and_then(|entry| entry.as_i64())
                    {
                        let aux = context.and_then(|entry| entry.get("auxData"));
                        let is_default = aux.and_then(|entry| entry.get("isDefault"));
                        let aux_type = aux.and_then(|entry| entry.get("type")).and_then(Value::as_str);
                        let qualifies = match is_default {
                            Some(Value::Bool(false)) => aux_type == Some("node"),
                            _ => true,
                        };
                        if qualifies {
                            *main = Some(id);
                        }
                    }
                }
            }
            "Runtime.executionContextDestroyed" => {
                let id = to_number(params.get("executionContextId")).map(|value| value as i64);
                let should_finish = {
                    let main = self
                        .main_context_id
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    match *main {
                        None => true,
                        Some(main_id) => id == Some(main_id),
                    }
                };
                if should_finish {
                    self.finish("exited");
                }
            }
            "Debugger.scriptParsed" => {
                let script_id = params.get("scriptId").map(js_string).unwrap_or_default();
                let url = params.get("url").and_then(Value::as_str).unwrap_or("").to_string();
                if !script_id.is_empty() && !url.is_empty() {
                    self.scripts
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .insert(script_id, url);
                }
            }
            "Debugger.paused" => self.handle_paused(params),
            "Debugger.resumed" => {
                {
                    let mut frames = self.call_frames.lock().unwrap_or_else(|error| error.into_inner());
                    frames.clear();
                }
                {
                    let mut refs = self.refs.lock().unwrap_or_else(|error| error.into_inner());
                    refs.refs.clear();
                    refs.next = 0;
                }
                if !self.is_ended() {
                    let info = self.set_state("running");
                    self.emit(DebugEvent::State { session: info });
                }
                self.emit(DebugEvent::Resumed);
            }
            "Runtime.consoleAPICalled" => {
                let args = params.get("args").and_then(Value::as_array);
                let text = match args {
                    Some(items) => items
                        .iter()
                        .map(|arg| describe_remote(Some(arg), true))
                        .collect::<Vec<_>>()
                        .join(" "),
                    None => String::new(),
                };
                self.emit(DebugEvent::Output {
                    category: "console".to_string(),
                    text: format!("{text}\n"),
                });
            }
            "Runtime.exceptionThrown" => {
                if let Some(details) = params.get("exceptionDetails").filter(|value| truthy(Some(*value))) {
                    self.emit(DebugEvent::Output {
                        category: "stderr".to_string(),
                        text: format!("{}\n", exception_text(details)),
                    });
                }
            }
            _ => {}
        }
    }

    fn handle_paused(&self, params: &Value) {
        let call_frames: Vec<CdpCallFrame> = params
            .get("callFrames")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(parse_call_frame).collect())
            .unwrap_or_default();
        let reason = params
            .get("reason")
            .filter(|value| !value.is_null())
            .map(js_string)
            .unwrap_or_else(|| "other".to_string());
        let hit_breakpoints: Vec<String> = params
            .get("hitBreakpoints")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(js_string).collect())
            .unwrap_or_default();
        *self.call_frames.lock().unwrap_or_else(|error| error.into_inner()) = call_frames.clone();
        {
            let mut refs = self.refs.lock().unwrap_or_else(|error| error.into_inner());
            refs.refs.clear();
            refs.next = 0;
        }
        if !self.entry_pause_handled.swap(true, Ordering::SeqCst) {
            let stop_on_entry = self
                .config
                .get("stopOnEntry")
                .and_then(Value::as_bool)
                == Some(true);
            if !stop_on_entry
                && hit_breakpoints.is_empty()
                && reason != "exception"
                && reason != "promiseRejection"
            {
                if let Some(session) = self.self_ref.upgrade() {
                    let _ = std::thread::Builder::new()
                        .name("veylora-debug-resume".to_string())
                        .spawn(move || {
                            let _ = session.request("Debugger.resume", None);
                        });
                }
                return;
            }
        }
        let info = self.set_state("paused");
        self.emit(DebugEvent::State { session: info });
        let frames: Vec<DebugStackFrame> = call_frames
            .iter()
            .enumerate()
            .map(|(index, frame)| self.to_frame(frame, index))
            .collect();
        self.emit(DebugEvent::Paused {
            reason: reason.clone(),
            description: pause_description(&reason, params.get("data")),
            frames,
            hit_breakpoint_ids: hit_breakpoints,
        });
        let has_function_breakpoints = !self
            .function_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_empty();
        if has_function_breakpoints {
            if let Some(session) = self.self_ref.upgrade() {
                let _ = std::thread::Builder::new()
                    .name("veylora-debug-fnbp".to_string())
                    .spawn(move || session.apply_function_breakpoints());
            }
        }
    }

    fn to_frame(&self, frame: &CdpCallFrame, index: usize) -> DebugStackFrame {
        let url = if !frame.url.is_empty() {
            frame.url.clone()
        } else {
            self.scripts
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .get(&frame.script_id)
                .cloned()
                .unwrap_or_default()
        };
        let path = if url.starts_with("file://") {
            uri_to_path(&url)
        } else {
            None
        };
        DebugStackFrame {
            id: (index as i64) + 1,
            name: if frame.function_name.is_empty() {
                "(anonymous)".to_string()
            } else {
                frame.function_name.clone()
            },
            path,
            line: frame.line_number + 1,
            column: frame.column_number + 1,
        }
    }
}

fn cdp_reader_loop(session: Arc<CdpSession>, mut reader: WsReader) {
    let mut fragmented: Vec<u8> = Vec::new();
    loop {
        match reader.read_frame() {
            Ok(Some((fin, opcode, payload))) => match opcode {
                0x1 | 0x2 => {
                    if fin {
                        handle_cdp_payload(&session, payload);
                    } else {
                        fragmented = payload;
                    }
                }
                0x0 => {
                    fragmented.extend_from_slice(&payload);
                    if fin {
                        let data = std::mem::take(&mut fragmented);
                        handle_cdp_payload(&session, data);
                    }
                }
                0x8 => break,
                0x9 => {
                    let socket = {
                        let guard = session.socket.lock().unwrap_or_else(|error| error.into_inner());
                        guard.clone()
                    };
                    if let Some(socket) = socket {
                        let _ = socket.send_frame(0xa, &payload);
                    }
                }
                _ => {}
            },
            Ok(None) => break,
            Err(_) => break,
        }
    }
    if !session.is_ended() {
        session.finish("disconnected");
    }
}

fn handle_cdp_payload(session: &CdpSession, payload: Vec<u8>) {
    let text = String::from_utf8_lossy(&payload);
    if let Ok(message) = serde_json::from_str::<Value>(&text) {
        session.handle_message(message);
    }
}

fn parse_call_frame(value: &Value) -> CdpCallFrame {
    let location = value.get("location");
    let scope_chain = value
        .get("scopeChain")
        .and_then(Value::as_array)
        .map(|scopes| {
            scopes
                .iter()
                .map(|scope| CdpScope {
                    scope_type: get_str(scope, "type").unwrap_or("").to_string(),
                    scope_name: get_str(scope, "name").map(str::to_string),
                    object_id: scope
                        .pointer("/object/objectId")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    expensive: scope
                        .get("expensive")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                })
                .collect()
        })
        .unwrap_or_default();
    CdpCallFrame {
        call_frame_id: get_str(value, "callFrameId").unwrap_or("").to_string(),
        function_name: get_str(value, "functionName").unwrap_or("").to_string(),
        url: get_str(value, "url").unwrap_or("").to_string(),
        script_id: location
            .and_then(|entry| get_str(entry, "scriptId"))
            .unwrap_or("")
            .to_string(),
        line_number: number_i64(location.and_then(|entry| entry.get("lineNumber")), 0),
        column_number: number_i64(location.and_then(|entry| entry.get("columnNumber")), 0),
        scope_chain,
    }
}

fn describe_remote(value: Option<&Value>, raw: bool) -> String {
    let Some(value) = value else {
        return "undefined".to_string();
    };
    if get_str(value, "type") == Some("undefined") {
        return "undefined".to_string();
    }
    if get_str(value, "subtype") == Some("null") {
        return "null".to_string();
    }
    if let Some(unserializable) = get_str(value, "unserializableValue") {
        return unserializable.to_string();
    }
    if let Some(inner) = value.get("value") {
        return match inner {
            Value::String(text) => {
                if raw {
                    text.clone()
                } else {
                    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_string())
                }
            }
            Value::Null => "null".to_string(),
            Value::Bool(flag) => flag.to_string(),
            Value::Number(number) => js_string(&Value::Number(number.clone())),
            other => js_string(other),
        };
    }
    if let Some(description) = get_str(value, "description") {
        return description.to_string();
    }
    if let Some(properties) = value
        .pointer("/preview/properties")
        .and_then(Value::as_array)
        .filter(|properties| !properties.is_empty())
    {
        let items: Vec<String> = properties
            .iter()
            .take(5)
            .map(|property| {
                let name = get_str(property, "name").unwrap_or("");
                let rendered = property
                    .get("value")
                    .filter(|entry| !entry.is_null())
                    .map(js_string)
                    .unwrap_or_else(|| {
                        property
                            .get("type")
                            .filter(|entry| !entry.is_null())
                            .map(js_string)
                            .unwrap_or_else(|| "undefined".to_string())
                    });
                format!("{name}: {rendered}")
            })
            .collect();
        let overflow = value
            .pointer("/preview/overflow")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let suffix = if overflow || properties.len() > 5 {
            ", …"
        } else {
            ""
        };
        let base = get_str(value, "description")
            .map(str::to_string)
            .unwrap_or_else(|| {
                if get_str(value, "subtype") == Some("array") {
                    "Array".to_string()
                } else {
                    "Object".to_string()
                }
            });
        return format!("{base} {{{}{suffix}}}", items.join(", "));
    }
    if get_str(value, "subtype") == Some("array") {
        return "Array".to_string();
    }
    if get_str(value, "type") == Some("function") {
        let description = get_str(value, "description").unwrap_or("anonymous");
        return format!("ƒ {description}");
    }
    get_str(value, "type").unwrap_or("undefined").to_string()
}

fn exception_text(details: &Value) -> String {
    if let Some(exception) = details.get("exception").filter(|value| truthy(Some(*value))) {
        return describe_remote(Some(exception), true);
    }
    get_str(details, "text").unwrap_or("Exception").to_string()
}

fn pause_description(reason: &str, data: Option<&Value>) -> Option<String> {
    if let Some(data) = data.filter(|value| truthy(Some(*value))) {
        if let Some(description) = get_str(data, "description") {
            return Some(description.to_string());
        }
        if let Some(value) = get_str(data, "value") {
            return Some(value.to_string());
        }
    }
    if reason == "exception" || reason == "promiseRejection" {
        return Some("Paused on an exception".to_string());
    }
    if reason == "Break on start" || reason == "entry" {
        return Some("Paused on entry".to_string());
    }
    None
}

fn scope_label(scope_type: &str, name: Option<&str>) -> String {
    let label = match scope_type {
        "local" => "Local",
        "closure" => "Closure",
        "global" => "Global",
        "block" => "Block",
        "script" => "Script",
        "with" => "With",
        "catch" => "Catch",
        "module" => "Module",
        "eval" => "Eval",
        _ => "",
    };
    if !label.is_empty() {
        return label.to_string();
    }
    match name {
        Some(name) if !name.is_empty() => name.to_string(),
        _ => scope_type.to_string(),
    }
}

/* -------------------------------------------------------------------------- */
/* Debug Adapter Protocol session                                             */
/* -------------------------------------------------------------------------- */

struct DapSession {
    self_ref: Weak<DapSession>,
    service: Weak<DebugService>,
    app: AppHandle,
    info: Mutex<DebugSessionInfo>,
    session_key: String,
    config: Value,
    root: Option<String>,
    capabilities: Mutex<Value>,
    initialized: AtomicBool,
    init_lock: Mutex<()>,
    init_cond: Condvar,
    adapter_ready: AtomicBool,
    ended: AtomicBool,
    stopping: AtomicBool,
    last_thread_id: Mutex<Option<i64>>,
    stopped_thread_id: Mutex<Option<i64>>,
    output_buffers: Mutex<HashMap<String, String>>,
    breakpoints_by_file: Mutex<HashMap<String, Vec<DebugBreakpoint>>>,
    function_breakpoints: Mutex<Vec<String>>,
    recent_terminal_output: Mutex<HashMap<String, (i64, Instant)>>,
    python_interpreter: Mutex<Option<String>>,
    exception_filters: Mutex<Vec<String>>,
    has_explicit_filters: bool,
    exception_filter_list: Mutex<Vec<DebugExceptionFilter>>,
    writer: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    child: Arc<Mutex<Option<Child>>>,
    socket_shutdown: Mutex<Option<TcpStream>>,
    terminals: Mutex<Vec<Arc<Mutex<Option<Child>>>>>,
    seq: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
}

impl DapSession {
    fn new(
        app: AppHandle,
        service: Weak<DebugService>,
        config: Value,
        breakpoints: &HashMap<String, Vec<DebugBreakpoint>>,
        root: Option<String>,
        initial_exception_filters: Option<Vec<String>>,
        initial_function_breakpoints: Vec<String>,
    ) -> Arc<Self> {
        let configured_filters = filters_from_config(&config);
        let explicit = initial_exception_filters.is_some()
            || !configured_filters.is_empty()
            || get_str(&config, "exceptions") == Some("none")
            || get_str(&config, "exceptionBreakpoints") == Some("none");
        let exception_filters = initial_exception_filters.unwrap_or(configured_filters);
        let kind = get_str(&config, "type").unwrap_or("").to_string();
        let name = get_str(&config, "name")
            .filter(|value| !value.is_empty())
            .unwrap_or("Debug")
            .to_string();
        let request = get_str(&config, "request").unwrap_or("launch").to_string();
        let id = format!(
            "{kind}:{}-{}",
            now_millis(),
            SESSION_COUNTER.fetch_add(1, Ordering::Relaxed) + 1
        );
        let info = DebugSessionInfo {
            id: id.clone(),
            name,
            kind: kind.clone(),
            request,
            state: "starting".to_string(),
            program: get_str(&config, "program").map(str::to_string),
            cwd: get_str(&config, "cwd")
                .map(str::to_string)
                .or_else(|| root.clone()),
            supports_function_breakpoints: None,
            supports_conditional_breakpoints: None,
        };
        let mut breakpoints_by_file = HashMap::new();
        for (file, list) in breakpoints {
            if !list.is_empty() {
                breakpoints_by_file.insert(file.clone(), list.clone());
            }
        }
        Arc::new_cyclic(|weak| Self {
            self_ref: weak.clone(),
            service,
            app,
            info: Mutex::new(info),
            session_key: id,
            config,
            root,
            capabilities: Mutex::new(json!({})),
            initialized: AtomicBool::new(false),
            init_lock: Mutex::new(()),
            init_cond: Condvar::new(),
            adapter_ready: AtomicBool::new(false),
            ended: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            last_thread_id: Mutex::new(None),
            stopped_thread_id: Mutex::new(None),
            output_buffers: Mutex::new(HashMap::new()),
            breakpoints_by_file: Mutex::new(breakpoints_by_file),
            function_breakpoints: Mutex::new(initial_function_breakpoints),
            recent_terminal_output: Mutex::new(HashMap::new()),
            python_interpreter: Mutex::new(None),
            exception_filters: Mutex::new(exception_filters),
            has_explicit_filters: explicit,
            exception_filter_list: Mutex::new(Vec::new()),
            writer: Mutex::new(None),
            child: Arc::new(Mutex::new(None)),
            socket_shutdown: Mutex::new(None),
            terminals: Mutex::new(Vec::new()),
            seq: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
        })
    }

    fn key(&self) -> &str {
        &self.session_key
    }

    fn info(&self) -> DebugSessionInfo {
        self.info
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    fn is_ended(&self) -> bool {
        self.ended.load(Ordering::SeqCst)
    }

    fn emit(&self, event: DebugEvent) {
        let _ = self.app.emit("debug:event", &event);
    }

    fn set_state(&self, state: &str) -> DebugSessionInfo {
        let mut info = self.info.lock().unwrap_or_else(|error| error.into_inner());
        info.state = state.to_string();
        info.clone()
    }

    fn start(&self) -> Result<DebugSessionInfo, String> {
        let info = self.info();
        self.emit(DebugEvent::State { session: info });
        let result = self.start_inner();
        match result {
            Ok(info) => Ok(info),
            Err(error) => {
                self.ended.store(true, Ordering::SeqCst);
                self.dispose_transport();
                self.reject_pending("The debug adapter failed to start.");
                Err(error)
            }
        }
    }

    fn start_inner(&self) -> Result<DebugSessionInfo, String> {
        self.start_transport()?;
        self.adapter_ready.store(true, Ordering::SeqCst);
        self.initialize()?;
        self.send_launch();
        self.apply_initial_breakpoints();
        self.set_function_breakpoints(None);
        self.set_exception_breakpoints();
        self.configuration_done();
        if !self.is_ended() {
            let info = self.set_state("running");
            self.emit(DebugEvent::State { session: info });
        }
        Ok(self.info())
    }

    fn stop(&self) {
        if self.is_ended() {
            return;
        }
        self.stopping.store(true, Ordering::SeqCst);
        self.flush_output();
        if self.adapter_ready.load(Ordering::SeqCst) {
            let _ = self.request("disconnect", json!({ "terminateDebuggee": true }), 3000);
        }
        self.ended.store(true, Ordering::SeqCst);
        self.reject_pending("The debug session was stopped.");
        self.dispose_transport();
    }

    fn dispose(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.ended.store(true, Ordering::SeqCst);
        self.reject_pending("The debug session was disposed.");
        self.dispose_transport();
    }

    fn finish(&self, reason: &str) {
        if self.stopping.load(Ordering::SeqCst) {
            return;
        }
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        self.flush_output();
        self.reject_pending("The debug session ended.");
        self.dispose_transport();
        self.emit(DebugEvent::Stopped {
            reason: Some(reason.to_string()),
        });
        if let Some(service) = self.service.upgrade() {
            service.dap_finished(&self.session_key);
        }
    }

    fn start_transport(&self) -> Result<(), String> {
        let server = resolve_server(&self.config);
        let command = resolve_adapter_command(&self.config, self.root.as_deref());
        if PYTHON_TYPES.contains(&get_str(&self.config, "type").unwrap_or("")) {
            if let Some(command) = &command {
                *self
                    .python_interpreter
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = Some(command.0.clone());
            }
        }
        if command.is_none() && server.is_none() {
            let kind = get_str(&self.config, "type").unwrap_or("");
            return Err(format!(
                "No debug adapter is configured for type \"{kind}\". Add \"debugServer\" or \"adapterCommand\" to the launch configuration, or install an extension that provides this debugger."
            ));
        }
        if let Some((host, port)) = server {
            return self.connect_socket(&host, port);
        }
        if let Some((adapter, args)) = command {
            return self.spawn_adapter(&adapter, &args);
        }
        Err("Unable to start the debug adapter.".to_string())
    }

    fn spawn_adapter(&self, adapter: &str, args: &[String]) -> Result<(), String> {
        let root = self.root.as_deref();
        let cwd = match get_non_empty_str(&self.config, "cwd") {
            Some(cwd) => resolve_path(cwd, root),
            None => root
                .map(str::to_string)
                .unwrap_or_else(|| {
                    std::env::current_dir()
                        .map(|path| path.to_string_lossy().to_string())
                        .unwrap_or_else(|_| ".".to_string())
                }),
        };
        log(&format!("Starting debug adapter: {adapter} {}", args.join(" ")));
        let mut command = Command::new(adapter);
        command
            .args(args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(env) = self.config.get("env").and_then(Value::as_object) {
            for (key, value) in env {
                if !value.is_null() {
                    command.env(key, expand_vars(&js_string(value), root));
                }
            }
        }
        hide_console(&mut command);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let message = format!("Could not start the debug adapter: {error}");
                self.emit(DebugEvent::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
        };
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            let mut guard = self.child.lock().unwrap_or_else(|error| error.into_inner());
            *guard = Some(child);
        }
        if let Some(stdin) = stdin {
            let (tx, rx) = mpsc::channel::<Vec<u8>>();
            *self.writer.lock().unwrap_or_else(|error| error.into_inner()) = Some(tx);
            let _ = std::thread::Builder::new()
                .name("veylora-dap-writer".to_string())
                .spawn(move || writer_loop(rx, stdin));
        }
        let Some(session) = self.self_ref.upgrade() else {
            return Err("The debug adapter failed to start.".to_string());
        };
        if let Some(stdout) = stdout {
            let reader_session = session.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-dap-reader".to_string())
                .spawn(move || {
                    let mut reader = BufReader::new(stdout);
                    while let Some(message) = read_dap_frame(&mut reader) {
                        reader_session.handle_message(message);
                    }
                });
        }
        if let Some(stderr) = stderr {
            let app = self.app.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-dap-stderr".to_string())
                .spawn(move || {
                    let mut reader = stderr;
                    let mut buffer = [0u8; 4096];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(count) => {
                                let text = String::from_utf8_lossy(&buffer[..count]).into_owned();
                                if !text.trim().is_empty() {
                                    let _ = app.emit(
                                        "debug:event",
                                        &DebugEvent::Output {
                                            category: "stderr".to_string(),
                                            text: text.clone(),
                                        },
                                    );
                                }
                                let lower = text.to_lowercase();
                                if let Some(index) = lower.find("no module named") {
                                    let tail = lower[index + "no module named".len()..].trim_start();
                                    let tail = tail
                                        .strip_prefix('"')
                                        .or_else(|| tail.strip_prefix('\''))
                                        .unwrap_or(tail);
                                    if tail.starts_with("debugpy") {
                                        let _ = app.emit(
                                            "debug:event",
                                            &DebugEvent::Error {
                                                message: "The Python debugger requires the \"debugpy\" package. Install it with: python -m pip install debugpy".to_string(),
                                            },
                                        );
                                    }
                                }
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                });
        }
        let child_handle = self.child.clone();
        let wait_session = session;
        let _ = std::thread::Builder::new()
            .name("veylora-dap-wait".to_string())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(50));
                let exit = {
                    let mut guard = child_handle.lock().unwrap_or_else(|error| error.into_inner());
                    match guard.as_mut() {
                        Some(process) => match process.try_wait() {
                            Ok(Some(status)) => Some(Some(status)),
                            Ok(None) => None,
                            Err(_) => Some(None),
                        },
                        None => Some(None),
                    }
                };
                let Some(status) = exit else {
                    continue;
                };
                if !wait_session.is_ended() {
                    let reason = match status {
                        Some(status) => format!(
                            "adapter exited with code {}",
                            status.code().unwrap_or(0)
                        ),
                        None => "adapter exited with code 0".to_string(),
                    };
                    wait_session.finish(&reason);
                }
                break;
            });
        Ok(())
    }

    fn connect_socket(&self, host: &str, port: i64) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut last_error: Option<String> = None;
        let mut connected: Option<TcpStream> = None;
        let address = format!("{host}:{port}");
        while Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let mut attempt_error = format!("connection failed");
            let mut success = None;
            if let Ok(addresses) = address.to_socket_addrs() {
                for addr in addresses {
                    let per_attempt = remaining.min(Duration::from_secs(2)).max(Duration::from_millis(1));
                    match TcpStream::connect_timeout(&addr, per_attempt) {
                        Ok(stream) => {
                            success = Some(stream);
                            break;
                        }
                        Err(error) => attempt_error = error.to_string(),
                    }
                }
            } else {
                attempt_error = format!("could not resolve {host}");
            }
            if let Some(stream) = success {
                connected = Some(stream);
                break;
            }
            last_error = Some(attempt_error);
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            std::thread::sleep(remaining.min(Duration::from_millis(250)));
        }
        let Some(stream) = connected else {
            let suffix = last_error
                .map(|error| format!(" ({error})"))
                .unwrap_or_default();
            return Err(format!(
                "Could not connect to the debug adapter at {host}:{port}{suffix}."
            ));
        };
        let _ = stream.set_nodelay(true);
        let Ok(write_stream) = stream.try_clone() else {
            return Err("Could not connect to the debug adapter.".to_string());
        };
        let Ok(read_stream) = stream.try_clone() else {
            return Err("Could not connect to the debug adapter.".to_string());
        };
        let _ = stream.set_nodelay(true);
        {
            let mut guard = self
                .socket_shutdown
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            *guard = Some(stream);
        }
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        *self.writer.lock().unwrap_or_else(|error| error.into_inner()) = Some(tx);
        let _ = std::thread::Builder::new()
            .name("veylora-dap-writer".to_string())
            .spawn(move || writer_loop(rx, write_stream));
        let Some(session) = self.self_ref.upgrade() else {
            return Err("The debug adapter failed to start.".to_string());
        };
        let _ = std::thread::Builder::new()
            .name("veylora-dap-reader".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(read_stream);
                while let Some(message) = read_dap_frame(&mut reader) {
                    session.handle_message(message);
                }
                if !session.is_ended() {
                    session.finish("disconnected");
                }
            });
        log(&format!("Connected to debug adapter at {host}:{port}"));
        Ok(())
    }

    fn initialize(&self) -> Result<(), String> {
        let kind = get_str(&self.config, "type").unwrap_or("");
        let response = self.request(
            "initialize",
            json!({
                "clientID": "veylora",
                "clientName": "Veylora",
                "adapterID": kind,
                "locale": "en-US",
                "linesStartAt1": true,
                "columnsStartAt1": true,
                "pathFormat": "path",
                "supportsVariableType": true,
                "supportsVariablePaging": true,
                "supportsRunInTerminalRequest": true,
                "supportsMemoryReferences": false,
                "supportsInvalidatedEvent": true,
                "supportsProgressReporting": true,
                "supportsANSIStyling": false
            }),
            REQUEST_TIMEOUT_MS,
        )?;
        {
            let mut capabilities = self
                .capabilities
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            *capabilities = response.clone();
        }
        let info = {
            let mut info = self.info.lock().unwrap_or_else(|error| error.into_inner());
            info.supports_function_breakpoints =
                Some(response.get("supportsFunctionBreakpoints").and_then(Value::as_bool) == Some(true));
            info.supports_conditional_breakpoints =
                Some(response.get("supportsConditionalBreakpoints").and_then(Value::as_bool) != Some(false));
            info.clone()
        };
        self.emit(DebugEvent::State { session: info });
        if let Some(raw_filters) = response.get("exceptionBreakpointFilters").and_then(Value::as_array) {
            let filters: Vec<DebugExceptionFilter> = raw_filters
                .iter()
                .filter_map(|entry| {
                    let object = entry.as_object()?;
                    let filter = object
                        .get("filter")
                        .filter(|value| !value.is_null())
                        .map(js_string)
                        .unwrap_or_default();
                    if filter.is_empty() {
                        return None;
                    }
                    let label = object
                        .get("label")
                        .filter(|value| !value.is_null())
                        .map(js_string)
                        .or_else(|| {
                            object
                                .get("filter")
                                .filter(|value| !value.is_null())
                                .map(js_string)
                        })
                        .unwrap_or_else(|| "Exceptions".to_string());
                    let description = object
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let is_default = object.get("default").and_then(Value::as_bool) == Some(true);
                    Some(DebugExceptionFilter {
                        filter,
                        label,
                        description,
                        is_default: Some(is_default),
                    })
                })
                .collect();
            if !self.has_explicit_filters {
                let defaults: Vec<String> = filters
                    .iter()
                    .filter(|entry| entry.is_default == Some(true))
                    .map(|entry| entry.filter.clone())
                    .collect();
                *self
                    .exception_filters
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = defaults;
            }
            if !filters.is_empty() {
                *self
                    .exception_filter_list
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = filters.clone();
                let active = self
                    .exception_filters
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .clone();
                self.emit(DebugEvent::ExceptionFilters { filters, active });
            }
        }
        if !self.initialized.load(Ordering::SeqCst) {
            self.wait_for_initialized(Duration::from_millis(5000));
        }
        Ok(())
    }

    fn wait_for_initialized(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let mut guard = self.init_lock.lock().unwrap_or_else(|error| error.into_inner());
        while !self.initialized.load(Ordering::SeqCst) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next, result) = self
                .init_cond
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|error| error.into_inner());
            guard = next;
            if result.timed_out() {
                break;
            }
        }
    }

    fn send_launch(&self) {
        let command = if get_str(&self.config, "request") == Some("attach") {
            "attach"
        } else {
            "launch"
        };
        let args = self.launch_arguments();
        match self.begin_request(command, args) {
            Ok((id, receiver)) => {
                if let Some(session) = self.self_ref.upgrade() {
                    let command = command.to_string();
                    let _ = std::thread::Builder::new()
                        .name("veylora-dap-launch".to_string())
                        .spawn(move || {
                            let result = session.wait_response(&id, &receiver, &command, LAUNCH_TIMEOUT_MS);
                            if let Err(error) = result {
                                if session.ended.load(Ordering::SeqCst)
                                    || session.stopping.load(Ordering::SeqCst)
                                {
                                    return;
                                }
                                session.emit(DebugEvent::Error { message: error });
                                session.finish("failed");
                            }
                        });
                }
            }
            Err(error) => {
                if !self.is_ended() && !self.stopping.load(Ordering::SeqCst) {
                    self.emit(DebugEvent::Error { message: error });
                    self.finish("failed");
                }
            }
        }
    }

    fn launch_arguments(&self) -> Value {
        let root = self.root.as_deref();
        let mut args = Map::new();
        if let Some(config) = self.config.as_object() {
            for (key, value) in config {
                if key == "name" || key == "type" || key == "request" {
                    continue;
                }
                if matches!(
                    key.as_str(),
                    "debugServer"
                        | "adapterCommand"
                        | "debugAdapterExecutable"
                        | "adapterProcess"
                        | "preLaunchTask"
                        | "postDebugTask"
                ) {
                    continue;
                }
                let rendered = match value {
                    Value::String(text) => Value::String(expand_vars(text, root)),
                    other => other.clone(),
                };
                args.insert(key.clone(), rendered);
            }
        }
        args.insert(
            "name".to_string(),
            json!(get_str(&self.config, "name").unwrap_or("Debug")),
        );
        args.insert(
            "type".to_string(),
            json!(get_str(&self.config, "type").unwrap_or("")),
        );
        args.insert(
            "request".to_string(),
            json!(get_str(&self.config, "request").unwrap_or("launch")),
        );
        if truthy(self.config.get("program")) {
            args.insert(
                "program".to_string(),
                json!(resolve_path(&js_string(self.config.get("program").unwrap_or(&Value::Null)), root)),
            );
        }
        if truthy(self.config.get("cwd")) {
            args.insert(
                "cwd".to_string(),
                json!(resolve_path(&js_string(self.config.get("cwd").unwrap_or(&Value::Null)), root)),
            );
        }
        if !args.contains_key("console") {
            args.insert("console".to_string(), json!("internalConsole"));
        }
        if !args.contains_key("redirectOutput") {
            args.insert("redirectOutput".to_string(), json!(true));
        }
        let kind = get_str(&self.config, "type").unwrap_or("");
        if PYTHON_TYPES.contains(&kind) {
            if !args.contains_key("justMyCode") {
                args.insert("justMyCode".to_string(), json!(true));
            }
            let interpreter = self
                .python_interpreter
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone()
                .or_else(|| get_non_empty_str(&self.config, "pythonPath").map(str::to_string))
                .or_else(|| get_non_empty_str(&self.config, "runtimeExecutable").map(str::to_string));
            if let Some(interpreter) = interpreter {
                args.insert(
                    "pythonPath".to_string(),
                    json!(expand_vars(&interpreter, root)),
                );
            }
        }
        Value::Object(args)
    }

    fn apply_initial_breakpoints(&self) {
        let entries: Vec<(String, Vec<DebugBreakpoint>)> = {
            let map = self
                .breakpoints_by_file
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            map.iter()
                .filter(|(_, list)| !list.is_empty())
                .map(|(file, list)| (file.clone(), list.clone()))
                .collect()
        };
        for (file, list) in entries {
            let _ = self.set_breakpoints(file, list);
        }
    }

    fn set_breakpoints(&self, file: String, breakpoints: Vec<DebugBreakpoint>) -> Vec<DebugBreakpoint> {
        self.breakpoints_by_file
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(file.clone(), breakpoints.clone());
        if !self.adapter_ready.load(Ordering::SeqCst) || self.is_ended() {
            return breakpoints
                .iter()
                .map(|breakpoint| {
                    let mut next = breakpoint.clone();
                    next.verified = Some(false);
                    next
                })
                .collect();
        }
        let mapped: Vec<Value> = breakpoints
            .iter()
            .filter(|breakpoint| breakpoint.enabled != Some(false))
            .map(|breakpoint| {
                let mut entry = Map::new();
                entry.insert("line".to_string(), json!(breakpoint.line));
                if let Some(column) = breakpoint.column {
                    entry.insert("column".to_string(), json!(column));
                }
                if let Some(condition) = breakpoint
                    .condition
                    .as_deref()
                    .filter(|value| !value.is_empty())
                {
                    entry.insert("condition".to_string(), json!(condition));
                }
                if let Some(hit) = breakpoint
                    .hit_condition
                    .as_deref()
                    .filter(|value| !value.is_empty())
                {
                    entry.insert("hitCondition".to_string(), json!(hit));
                }
                if let Some(log) = breakpoint
                    .log_message
                    .as_deref()
                    .filter(|value| !value.is_empty())
                {
                    entry.insert("logMessage".to_string(), json!(log));
                }
                Value::Object(entry)
            })
            .collect();
        let response = self.request(
            "setBreakpoints",
            json!({
                "source": { "path": file, "name": basename(&file) },
                "breakpoints": mapped
            }),
            REQUEST_TIMEOUT_MS,
        );
        let resolved: Vec<DebugBreakpoint> = match response {
            Ok(response) => {
                let assigned = response
                    .get("breakpoints")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut index = 0usize;
                let mut resolved = Vec::new();
                for breakpoint in &breakpoints {
                    if breakpoint.enabled == Some(false) {
                        let mut next = breakpoint.clone();
                        next.verified = Some(false);
                        resolved.push(next);
                        continue;
                    }
                    let entry = assigned.get(index);
                    index += 1;
                    let verified = entry
                        .and_then(|entry| entry.get("verified"))
                        .and_then(Value::as_bool)
                        == Some(true);
                    let id = match entry.and_then(|entry| entry.get("id")) {
                        Some(Value::Null) => Some("null".to_string()),
                        Some(value) => Some(js_string(value)),
                        None => breakpoint.id.clone(),
                    };
                    let mut next = breakpoint.clone();
                    next.verified = Some(verified);
                    next.id = id;
                    resolved.push(next);
                }
                resolved
            }
            Err(_) => breakpoints
                .iter()
                .map(|breakpoint| {
                    let mut next = breakpoint.clone();
                    next.verified = Some(false);
                    next
                })
                .collect(),
        };
        self.emit(DebugEvent::Breakpoints {
            path: file,
            breakpoints: resolved.clone(),
        });
        resolved
    }

    fn set_function_breakpoints(&self, names: Option<Vec<String>>) {
        if let Some(names) = names {
            *self
                .function_breakpoints
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = names;
        }
        if !self.adapter_ready.load(Ordering::SeqCst) || self.is_ended() {
            return;
        }
        let names: Vec<Value> = self
            .function_breakpoints
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .map(|name| name.trim())
            .filter(|name| !name.is_empty())
            .map(|name| json!({ "name": name }))
            .collect();
        if let Err(error) = self.request(
            "setFunctionBreakpoints",
            json!({ "breakpoints": names }),
            REQUEST_TIMEOUT_MS,
        ) {
            log(&format!("Unable to set function breakpoints: {error}"));
        }
    }

    fn set_exception_breakpoints(&self) {
        let filters = self
            .exception_filters
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let _ = self.request(
            "setExceptionBreakpoints",
            json!({ "filters": filters }),
            5000,
        );
    }

    fn update_exception_filters(&self, filters: Vec<String>) {
        *self
            .exception_filters
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = filters;
        if !self.adapter_ready.load(Ordering::SeqCst) || self.is_ended() {
            return;
        }
        self.set_exception_breakpoints();
        let list = self
            .exception_filter_list
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        if !list.is_empty() {
            let active = self
                .exception_filters
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            self.emit(DebugEvent::ExceptionFilters {
                filters: list,
                active,
            });
        }
    }

    fn configuration_done(&self) {
        let supports = self
            .capabilities
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get("supportsConfigurationDoneRequest")
            .and_then(Value::as_bool);
        if supports == Some(false) {
            return;
        }
        let _ = self.request("configurationDone", json!({}), 30_000);
    }

    fn thread_id_for_request(&self) -> Option<i64> {
        if let Some(stopped) = *self
            .stopped_thread_id
            .lock()
            .unwrap_or_else(|error| error.into_inner())
        {
            if self.info().state == "paused" {
                return Some(stopped);
            }
        }
        if let Some(last) = *self
            .last_thread_id
            .lock()
            .unwrap_or_else(|error| error.into_inner())
        {
            return Some(last);
        }
        let response = self
            .request("threads", json!({}), REQUEST_TIMEOUT_MS)
            .ok()?;
        let id = response
            .get("threads")
            .and_then(Value::as_array)
            .and_then(|threads| threads.first())
            .and_then(|thread| thread.get("id"))
            .and_then(|id| id.as_i64())?;
        *self
            .last_thread_id
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(id);
        Some(id)
    }

    fn continue_debug(&self) -> Result<(), String> {
        let thread_id = self
            .thread_id_for_request()
            .ok_or_else(|| "The debug adapter did not report a thread to continue.".to_string())?;
        self.request("continue", json!({ "threadId": thread_id }), REQUEST_TIMEOUT_MS)
            .map(|_| ())
    }

    fn pause(&self) -> Result<(), String> {
        let thread_id = self
            .thread_id_for_request()
            .ok_or_else(|| "The debug adapter did not report a thread to pause.".to_string())?;
        self.request("pause", json!({ "threadId": thread_id }), REQUEST_TIMEOUT_MS)
            .map(|_| ())
    }

    fn step(&self, kind: &str) -> Result<(), String> {
        let thread_id = self
            .thread_id_for_request()
            .ok_or_else(|| "The debug adapter did not report a thread to step.".to_string())?;
        let command = match kind {
            "over" => "next",
            "into" => "stepIn",
            _ => "stepOut",
        };
        self.request(command, json!({ "threadId": thread_id }), REQUEST_TIMEOUT_MS)
            .map(|_| ())
    }

    fn scopes(&self, frame_id: i64) -> Vec<DebugScope> {
        let Ok(response) = self.request(
            "scopes",
            json!({ "frameId": frame_id }),
            REQUEST_TIMEOUT_MS,
        ) else {
            return Vec::new();
        };
        response
            .get("scopes")
            .and_then(Value::as_array)
            .map(|scopes| {
                scopes
                    .iter()
                    .map(|scope| DebugScope {
                        name: get_str(scope, "name").unwrap_or("").to_string(),
                        variables_reference: number_value(scope.get("variablesReference"), 0),
                        expensive: scope.get("expensive").and_then(Value::as_bool) == Some(true),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn variables(&self, variables_reference: i64) -> Vec<DebugVariable> {
        let Ok(response) = self.request(
            "variables",
            json!({
                "variablesReference": variables_reference,
                "start": 0,
                "count": 0
            }),
            REQUEST_TIMEOUT_MS,
        ) else {
            return Vec::new();
        };
        response
            .get("variables")
            .and_then(Value::as_array)
            .map(|variables| {
                variables
                    .iter()
                    .map(|variable| DebugVariable {
                        name: get_str(variable, "name").unwrap_or("").to_string(),
                        value: get_str(variable, "value").unwrap_or("").to_string(),
                        kind: get_str(variable, "type").map(str::to_string),
                        variables_reference: number_value(variable.get("variablesReference"), 0),
                        evaluate_name: get_str(variable, "evaluateName").map(str::to_string),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn evaluate(&self, expression: &str, frame_id: Option<i64>) -> DebugEvaluateResult {
        let mut args = Map::new();
        args.insert("expression".to_string(), json!(expression));
        args.insert("context".to_string(), json!("repl"));
        if let Some(frame_id) = frame_id.filter(|id| *id != 0) {
            args.insert("frameId".to_string(), json!(frame_id));
        }
        match self.request("evaluate", Value::Object(args), REQUEST_TIMEOUT_MS) {
            Ok(response) => DebugEvaluateResult {
                ok: true,
                value: get_str(&response, "result").unwrap_or("").to_string(),
                kind: get_str(&response, "type").map(str::to_string),
                variables_reference: Some(number_value(response.get("variablesReference"), 0)),
            },
            Err(error) => DebugEvaluateResult {
                ok: false,
                value: error,
                kind: None,
                variables_reference: None,
            },
        }
    }

    fn begin_request(
        &self,
        command: &str,
        args: Value,
    ) -> Result<(u64, mpsc::Receiver<Result<Value, String>>), String> {
        if self.is_ended() {
            return Err("There is no active debug session.".to_string());
        }
        let id = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let (sender, receiver) = mpsc::channel::<Result<Value, String>>();
        {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.insert(id, sender);
        }
        let message = json!({
            "seq": id,
            "type": "request",
            "command": command,
            "arguments": args
        });
        if let Err(error) = self.write_message(&message) {
            self.pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&id);
            return Err(error);
        }
        Ok((id, receiver))
    }

    fn wait_response(
        &self,
        id: &u64,
        receiver: &mpsc::Receiver<Result<Value, String>>,
        command: &str,
        timeout_ms: u64,
    ) -> Result<Value, String> {
        match receiver.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let removed = self
                    .pending
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .remove(id);
                if removed.is_some() {
                    Err(format!("{command} timed out."))
                } else {
                    match receiver.recv_timeout(Duration::from_millis(100)) {
                        Ok(result) => result,
                        Err(_) => Err(format!("{command} timed out.")),
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("The debug session ended.".to_string())
            }
        }
    }

    fn request(&self, command: &str, args: Value, timeout_ms: u64) -> Result<Value, String> {
        let (id, receiver) = self.begin_request(command, args)?;
        self.wait_response(&id, &receiver, command, timeout_ms)
    }

    fn write_message(&self, message: &Value) -> Result<(), String> {
        let body = serde_json::to_vec(message).map_err(|error| error.to_string())?;
        let mut frame = Vec::with_capacity(body.len() + 24);
        frame.extend_from_slice(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes());
        frame.extend_from_slice(&body);
        let sender = self
            .writer
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        match sender {
            Some(sender) => sender
                .send(frame)
                .map_err(|_| "The debug adapter is not connected.".to_string()),
            None => Err("The debug adapter is not connected.".to_string()),
        }
    }

    fn reject_pending(&self, message: &str) {
        let senders: Vec<mpsc::Sender<Result<Value, String>>> = {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.drain().map(|(_, sender)| sender).collect()
        };
        for sender in senders {
            let _ = sender.send(Err(message.to_string()));
        }
    }

    fn handle_message(&self, message: Value) {
        match get_str(&message, "type") {
            Some("response") => {
                let Some(request_seq) = message
                    .get("request_seq")
                    .and_then(|value| value.as_u64().or_else(|| value.as_i64().and_then(|v| u64::try_from(v).ok())))
                else {
                    return;
                };
                let sender = self
                    .pending
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .remove(&request_seq);
                let Some(sender) = sender else {
                    return;
                };
                if message.get("success").and_then(Value::as_bool) == Some(false) {
                    let command = get_str(&message, "command").unwrap_or("the request");
                    let text = get_str(&message, "message")
                        .filter(|value| !value.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            format!("The debug adapter rejected {command}.")
                        });
                    let _ = sender.send(Err(text));
                } else {
                    let body = message
                        .get("body")
                        .filter(|value| !value.is_null())
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let _ = sender.send(Ok(body));
                }
            }
            Some("event") => {
                let Some(event) = get_str(&message, "event").map(str::to_string) else {
                    return;
                };
                let body = message
                    .get("body")
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                if event == "stopped" {
                    if let Some(session) = self.self_ref.upgrade() {
                        let _ = std::thread::Builder::new()
                            .name("veylora-dap-stopped".to_string())
                            .spawn(move || session.handle_event(&event, &body));
                    }
                } else {
                    self.handle_event(&event, &body);
                }
            }
            Some("request") => self.respond_to_reverse_request(&message),
            _ => {}
        }
    }

    fn respond_to_reverse_request(&self, message: &Value) {
        let Some(command) = get_str(message, "command").map(str::to_string) else {
            return;
        };
        if command == "runInTerminal" {
            self.run_in_terminal(message);
            return;
        }
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let request_seq = message.get("seq").cloned().unwrap_or_else(|| json!(0));
        let _ = self.write_message(&json!({
            "seq": seq,
            "type": "response",
            "request_seq": request_seq,
            "command": command,
            "success": false,
            "message": format!("Veylora does not support the \"{command}\" reverse request.")
        }));
    }

    fn run_in_terminal(&self, message: &Value) {
        let request_seq = message.get("seq").cloned().unwrap_or_else(|| json!(0));
        let command = get_str(message, "command").unwrap_or("runInTerminal").to_string();
        let arguments = message.get("arguments").cloned().unwrap_or_else(|| json!({}));
        let argv: Vec<String> = arguments
            .get("args")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(js_string).collect())
            .unwrap_or_default();
        let fail = |reason: String| {
            let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
            let _ = self.write_message(&json!({
                "seq": seq,
                "type": "response",
                "request_seq": request_seq,
                "command": command.clone(),
                "success": false,
                "message": reason
            }));
        };
        if argv.is_empty() {
            fail("No command was supplied to runInTerminal.".to_string());
            return;
        }
        let cwd = match get_non_empty_str(&arguments, "cwd") {
            Some(cwd) => resolve_path(cwd, None),
            None => self.root.clone().unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|path| path.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            }),
        };
        let mut child_command = Command::new(&argv[0]);
        child_command
            .args(&argv[1..])
            .current_dir(&cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(env) = arguments.get("env").and_then(Value::as_object) {
            for (key, value) in env {
                if !value.is_null() {
                    child_command.env(key, js_string(value));
                }
            }
        }
        hide_console(&mut child_command);
        let mut child = match child_command.spawn() {
            Ok(child) => child,
            Err(error) => {
                self.emit(DebugEvent::Error {
                    message: format!("Failed to run {}: {error}", argv[0]),
                });
                fail(error.to_string());
                return;
            }
        };
        let process_id = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let child_handle = Arc::new(Mutex::new(Some(child)));
        self.terminals
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(child_handle.clone());
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = self.write_message(&json!({
            "seq": seq,
            "type": "response",
            "request_seq": request_seq,
            "command": command.clone(),
            "success": true,
            "body": { "processId": process_id, "shellProcessId": process_id }
        }));
        if let (Some(stdout), Some(session)) = (stdout, self.self_ref.upgrade()) {
            let _ = std::thread::Builder::new()
                .name("veylora-dap-term-out".to_string())
                .spawn(move || {
                    let mut reader = stdout;
                    let mut buffer = [0u8; 4096];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(count) => {
                                let text = String::from_utf8_lossy(&buffer[..count]).into_owned();
                                session.emit_output("stdout", &text, true);
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                });
        }
        if let (Some(stderr), Some(session)) = (stderr, self.self_ref.upgrade()) {
            let _ = std::thread::Builder::new()
                .name("veylora-dap-term-err".to_string())
                .spawn(move || {
                    let mut reader = stderr;
                    let mut buffer = [0u8; 4096];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(count) => {
                                let text = String::from_utf8_lossy(&buffer[..count]).into_owned();
                                session.emit_output("stderr", &text, true);
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                });
        }
        if let Some(session) = self.self_ref.upgrade() {
            let terminals_handle = child_handle.clone();
            let _ = std::thread::Builder::new()
                .name("veylora-dap-term-wait".to_string())
                .spawn(move || loop {
                    std::thread::sleep(Duration::from_millis(100));
                    let exit = {
                        let mut guard = terminals_handle
                            .lock()
                            .unwrap_or_else(|error| error.into_inner());
                        match guard.as_mut() {
                            Some(process) => match process.try_wait() {
                                Ok(Some(_)) => true,
                                Ok(None) => false,
                                Err(_) => true,
                            },
                            None => true,
                        }
                    };
                    if !exit {
                        continue;
                    }
                    {
                        let mut terminals = session
                            .terminals
                            .lock()
                            .unwrap_or_else(|error| error.into_inner());
                        terminals.retain(|entry| !Arc::ptr_eq(entry, &terminals_handle));
                    }
                    session.flush_output();
                    break;
                });
        }
    }

    fn handle_event(&self, event: &str, body: &Value) {
        match event {
            "initialized" => {
                self.initialized.store(true, Ordering::SeqCst);
                let _guard = self.init_lock.lock().unwrap_or_else(|error| error.into_inner());
                self.init_cond.notify_all();
            }
            "capabilities" => {
                let mut capabilities = self
                    .capabilities
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if let (Some(target), Some(source)) =
                    (capabilities.as_object_mut(), body.as_object())
                {
                    for (key, value) in source {
                        target.insert(key.clone(), value.clone());
                    }
                }
            }
            "stopped" => {
                self.flush_output();
                let reason = get_str(body, "reason").unwrap_or("other").to_string();
                let thread_id = match body.get("threadId").and_then(|value| value.as_i64()) {
                    Some(id) => Some(id),
                    None => *self
                        .last_thread_id
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()),
                };
                if let Some(thread_id) = thread_id {
                    *self
                        .last_thread_id
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()) = Some(thread_id);
                    *self
                        .stopped_thread_id
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()) = Some(thread_id);
                }
                let hit: Vec<String> = body
                    .get("hitBreakpointIds")
                    .and_then(Value::as_array)
                    .map(|items| items.iter().map(js_string).collect())
                    .unwrap_or_default();
                let stop_on_entry = self
                    .config
                    .get("stopOnEntry")
                    .and_then(Value::as_bool)
                    == Some(true);
                if !stop_on_entry && reason == "entry" && hit.is_empty() {
                    let _ = self.continue_debug();
                    return;
                }
                let info = self.set_state("paused");
                self.emit(DebugEvent::State { session: info });
                let frames = match thread_id {
                    Some(thread_id) => self.stack_frames(thread_id),
                    None => Vec::new(),
                };
                self.emit(DebugEvent::Paused {
                    reason: reason.clone(),
                    description: describe_stop(&reason, body),
                    frames,
                    hit_breakpoint_ids: hit,
                });
            }
            "continued" => {
                self.flush_output();
                *self
                    .stopped_thread_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = None;
                let info = self.set_state("running");
                self.emit(DebugEvent::State { session: info });
                self.emit(DebugEvent::Resumed);
            }
            "thread" => {
                let reason = get_str(body, "reason").unwrap_or("");
                let thread_id = body.get("threadId").and_then(|value| value.as_i64());
                if let Some(thread_id) = thread_id {
                    if reason == "started" || reason == "exited" {
                        *self
                            .last_thread_id
                            .lock()
                            .unwrap_or_else(|error| error.into_inner()) = Some(thread_id);
                    }
                }
            }
            "output" => {
                let category = get_str(body, "category").unwrap_or("console");
                if category == "telemetry" {
                    return;
                }
                let text = get_str(body, "output").unwrap_or("");
                if text.is_empty() {
                    return;
                }
                match category {
                    "stderr" => self.emit_output("stderr", text, false),
                    "stdout" => self.emit_output("stdout", text, false),
                    _ => self.emit_output("console", text, false),
                }
            }
            "breakpoint" => {
                let Some(breakpoint) = body.get("breakpoint").filter(|value| truthy(Some(*value))) else {
                    return;
                };
                let Some(id_value) = breakpoint.get("id") else {
                    return;
                };
                let id_text = js_string(id_value);
                let verified = breakpoint.get("verified").and_then(Value::as_bool) == Some(true);
                let new_line = breakpoint.get("line").and_then(|value| value.as_i64());
                let mut update: Option<(String, Vec<DebugBreakpoint>)> = None;
                {
                    let mut map = self
                        .breakpoints_by_file
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    for (file, list) in map.iter_mut() {
                        let Some(index) = list
                            .iter()
                            .position(|item| item.id.as_deref() == Some(id_text.as_str()))
                        else {
                            continue;
                        };
                        let next: Vec<DebugBreakpoint> = list
                            .iter()
                            .enumerate()
                            .map(|(item_index, item)| {
                                if item_index == index {
                                    let mut updated = item.clone();
                                    updated.verified = Some(verified);
                                    if let Some(line) = new_line {
                                        updated.line = line;
                                    }
                                    updated
                                } else {
                                    item.clone()
                                }
                            })
                            .collect();
                        *list = next.clone();
                        update = Some((file.clone(), next));
                        break;
                    }
                }
                if let Some((file, list)) = update {
                    self.emit(DebugEvent::Breakpoints {
                        path: file,
                        breakpoints: list,
                    });
                }
            }
            "exited" => {
                if let Some(code) = body.get("exitCode").filter(|value| !value.is_null()) {
                    log(&format!("Debuggee exited with code {}", js_string(code)));
                }
            }
            "terminated" => {
                self.flush_output();
                if !self.is_ended() && !self.stopping.load(Ordering::SeqCst) {
                    self.finish("exited");
                }
            }
            _ => {}
        }
    }

    fn stack_frames(&self, thread_id: i64) -> Vec<DebugStackFrame> {
        let levels = {
            let raw = self.config.get("stackTraceLevels");
            let value = to_number(raw).map(|number| number as i64).unwrap_or(0);
            if value > 0 { value } else { 24 }
        };
        let Ok(response) = self.request(
            "stackTrace",
            json!({
                "threadId": thread_id,
                "startFrame": 0,
                "levels": levels
            }),
            REQUEST_TIMEOUT_MS,
        ) else {
            return Vec::new();
        };
        response
            .get("stackFrames")
            .and_then(Value::as_array)
            .map(|frames| {
                frames
                    .iter()
                    .map(|frame| DebugStackFrame {
                        id: number_value(frame.get("id"), 0),
                        name: get_str(frame, "name").unwrap_or("").to_string(),
                        path: frame
                            .pointer("/source/path")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        line: number_value(frame.get("line"), 1),
                        column: number_value(frame.get("column"), 1),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn emit_output(&self, category: &str, text: &str, terminal: bool) {
        let ready_and_rest: Option<(String, String)> = {
            let mut buffers = self
                .output_buffers
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let buffer = buffers.get(category).cloned().unwrap_or_default();
            let combined = format!("{buffer}{text}");
            match combined.rfind('\n') {
                Some(index) => {
                    let ready = combined[..=index].to_string();
                    let rest = combined[index + 1..].to_string();
                    buffers.insert(category.to_string(), rest);
                    Some((ready, String::new()))
                }
                None => {
                    buffers.insert(category.to_string(), combined);
                    None
                }
            }
        };
        let Some((ready, _)) = ready_and_rest else {
            return;
        };
        let now = Instant::now();
        let mut output = String::new();
        {
            let mut recent = self
                .recent_terminal_output
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            recent.retain(|_, entry| now.duration_since(entry.1) <= Duration::from_millis(3000));
            for line in ready.split_inclusive('\n') {
                let key = line.replace('\r', "").trim_end().to_string();
                let mut suppress = false;
                let mut remove = false;
                if !key.is_empty() {
                    if terminal {
                        let entry = recent.entry(key.clone()).or_insert((0, now));
                        entry.0 += 1;
                        entry.1 = now;
                    } else if let Some(entry) = recent.get_mut(&key) {
                        if entry.0 > 0 {
                            entry.0 -= 1;
                            suppress = true;
                            remove = entry.0 == 0;
                        }
                    }
                    if remove {
                        recent.remove(&key);
                    }
                }
                if suppress {
                    continue;
                }
                output.push_str(line);
            }
        }
        if !output.is_empty() {
            self.emit(DebugEvent::Output {
                category: category.to_string(),
                text: output,
            });
        }
    }

    fn flush_output(&self) {
        for category in ["stdout", "stderr", "console"] {
            let pending = {
                let mut buffers = self
                    .output_buffers
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let value = buffers.remove(category).unwrap_or_default();
                value
            };
            if !pending.is_empty() {
                self.emit(DebugEvent::Output {
                    category: category.to_string(),
                    text: pending,
                });
            }
        }
    }

    fn dispose_transport(&self) {
        let terminals: Vec<Arc<Mutex<Option<Child>>>> = {
            let mut guard = self.terminals.lock().unwrap_or_else(|error| error.into_inner());
            guard.drain(..).collect()
        };
        for terminal in terminals {
            let mut guard = terminal.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        self.writer
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        {
            let mut guard = self.child.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        if let Some(stream) = self
            .socket_shutdown
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
}

fn writer_loop(rx: mpsc::Receiver<Vec<u8>>, mut writer: impl Write) {
    while let Ok(frame) = rx.recv() {
        if writer.write_all(&frame).is_err() {
            break;
        }
        let _ = writer.flush();
    }
}

fn read_dap_frame<R: BufRead>(reader: &mut R) -> Option<Value> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = Vec::new();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => return None,
            Ok(_) => {}
            Err(_) => return None,
        }
        let text = String::from_utf8_lossy(&line);
        let trimmed = text.trim_end_matches(|character| character == '\r' || character == '\n');
        if trimmed.is_empty() {
            break;
        }
        if let Some((key, value)) = trimmed.split_once(':') {
            if key.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let length = content_length?;
    if length > MAX_FRAME_BYTES {
        return None;
    }
    let mut body = vec![0u8; length];
    if reader.read_exact(&mut body).is_err() {
        return None;
    }
    serde_json::from_slice::<Value>(&body).ok()
}

fn filters_from_config(config: &Value) -> Vec<String> {
    let raw = config
        .get("exceptions")
        .filter(|value| !value.is_null())
        .or_else(|| config.get("exceptionBreakpoints").filter(|value| !value.is_null()));
    match raw {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        Some(Value::String(text)) if text != "none" => vec![text.clone()],
        _ => Vec::new(),
    }
}

fn resolve_adapter_command(config: &Value, root: Option<&str>) -> Option<(String, Vec<String>)> {
    if PYTHON_TYPES.contains(&get_str(config, "type").unwrap_or("")) {
        return Some((
            resolve_python_interpreter(config, root),
            vec!["-m".to_string(), "debugpy.adapter".to_string()],
        ));
    }
    let raw = config
        .get("adapterCommand")
        .filter(|value| !value.is_null())
        .or_else(|| config.get("debugAdapterExecutable").filter(|value| !value.is_null()))
        .or_else(|| config.get("adapterProcess").filter(|value| !value.is_null()))
        .or_else(|| config.get("adapter").filter(|value| !value.is_null()));
    match raw {
        Some(Value::String(text)) if !text.trim().is_empty() => {
            let parts = split_command(text);
            if parts.is_empty() {
                None
            } else {
                Some((parts[0].clone(), parts[1..].to_vec()))
            }
        }
        Some(Value::Array(items)) if !items.is_empty() => Some((
            js_string(&items[0]),
            items[1..].iter().map(js_string).collect(),
        )),
        _ => None,
    }
}

fn resolve_python_interpreter(config: &Value, root: Option<&str>) -> String {
    if let Some(configured) = get_non_empty_str(config, "pythonPath")
        .or_else(|| get_non_empty_str(config, "runtimeExecutable"))
    {
        return expand_vars(configured, root);
    }
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(virtual_env) = std::env::var("VIRTUAL_ENV") {
        if !virtual_env.is_empty() {
            if cfg!(windows) {
                candidates.push(
                    Path::new(&virtual_env)
                        .join("Scripts")
                        .join("python.exe")
                        .to_string_lossy()
                        .to_string(),
                );
            } else {
                candidates.push(
                    Path::new(&virtual_env)
                        .join("bin")
                        .join("python3")
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }
    if let Some(root) = root {
        for name in [".venv", "venv", "env"] {
            if cfg!(windows) {
                candidates.push(
                    Path::new(root)
                        .join(name)
                        .join("Scripts")
                        .join("python.exe")
                        .to_string_lossy()
                        .to_string(),
                );
            } else {
                candidates.push(
                    Path::new(root)
                        .join(name)
                        .join("bin")
                        .join("python3")
                        .to_string_lossy()
                        .to_string(),
                );
                candidates.push(
                    Path::new(root)
                        .join(name)
                        .join("bin")
                        .join("python")
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }
    for candidate in candidates {
        if Path::new(&candidate).exists() {
            return candidate;
        }
    }
    "python".to_string()
}

fn resolve_server(config: &Value) -> Option<(String, i64)> {
    if let Some(debug_server) = config.get("debugServer") {
        match debug_server {
            Value::Number(number) => {
                if let Some(port) = number.as_i64().or_else(|| number.as_f64().map(|v| v as i64)) {
                    if port > 0 {
                        let host = get_str(config, "host").unwrap_or("127.0.0.1");
                        return Some((host.to_string(), port));
                    }
                }
            }
            Value::String(text) => {
                let value = text.trim();
                if !value.is_empty() {
                    let (host, port_text) = match value.split_once(':') {
                        Some((host, port)) => (
                            if host.is_empty() { "127.0.0.1" } else { host },
                            port,
                        ),
                        None => ("127.0.0.1", value),
                    };
                    let port = port_text.parse::<f64>().map(|v| v as i64).unwrap_or(0);
                    if port > 0 {
                        return Some((host.to_string(), port));
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(connect) = config.get("connect").filter(|value| truthy(Some(*value))) {
        let port = to_number(connect.get("port")).map(|value| value as i64).unwrap_or(0);
        if port > 0 {
            let host = get_str(connect, "host").unwrap_or("127.0.0.1");
            return Some((host.to_string(), port));
        }
    }
    if get_str(config, "request") == Some("attach") {
        let port = to_number(config.get("port")).map(|value| value as i64).unwrap_or(0);
        if port > 0 {
            let host = get_str(config, "host").unwrap_or("127.0.0.1");
            return Some((host.to_string(), port));
        }
    }
    None
}

fn split_command(value: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in value.chars() {
        match quote {
            Some(active) => {
                if character == active {
                    quote = None;
                } else {
                    current.push(character);
                }
            }
            None => {
                if character == '"' || character == '\'' {
                    quote = Some(character);
                } else if character.is_whitespace() {
                    if !current.is_empty() {
                        parts.push(std::mem::take(&mut current));
                    }
                } else {
                    current.push(character);
                }
            }
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts.into_iter().filter(|part| !part.is_empty()).collect()
}

fn describe_stop(reason: &str, body: &Value) -> Option<String> {
    if let Some(description) = get_str(body, "description") {
        return Some(description.to_string());
    }
    if let Some(text) = get_str(body, "text") {
        return Some(text.to_string());
    }
    match reason {
        "exception" => Some("Paused on exception".to_string()),
        "breakpoint" => Some("Paused on breakpoint".to_string()),
        "step" => Some("Paused after stepping".to_string()),
        "entry" => Some("Paused on entry".to_string()),
        "pause" => Some("Paused".to_string()),
        _ => None,
    }
}

/* -------------------------------------------------------------------------- */
/* Debug service                                                              */
/* -------------------------------------------------------------------------- */

enum ActiveSession {
    Cdp(Arc<CdpSession>),
    Dap(Arc<DapSession>),
}

struct LastStart {
    config: Value,
}

struct ServiceState {
    session: Option<ActiveSession>,
    breakpoints: HashMap<String, Vec<DebugBreakpoint>>,
    last_start: Option<LastStart>,
    exception_filters: Option<Vec<String>>,
    function_breakpoints: Vec<String>,
}

pub struct DebugService {
    self_ref: Weak<DebugService>,
    app: AppHandle,
    state: Mutex<ServiceState>,
}

impl DebugService {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new_cyclic(|weak| Self {
            self_ref: weak.clone(),
            app,
            state: Mutex::new(ServiceState {
                session: None,
                breakpoints: HashMap::new(),
                last_start: None,
                exception_filters: None,
                function_breakpoints: Vec::new(),
            }),
        })
    }

    fn emit(&self, event: DebugEvent) {
        let _ = self.app.emit("debug:event", &event);
    }

    fn exception_filters_snapshot(&self) -> Option<Vec<String>> {
        self.state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .exception_filters
            .clone()
    }

    pub(crate) fn cdp_finished(&self, id: &str) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(ActiveSession::Cdp(current)) = state.session.as_ref() {
            if current.info().id == id {
                state.session = None;
            }
        }
    }

    pub(crate) fn dap_finished(&self, key: &str) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(ActiveSession::Dap(current)) = state.session.as_ref() {
            if current.key() == key {
                state.session = None;
            }
        }
    }

    pub fn session(&self) -> Option<DebugSessionInfo> {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.session.as_ref().map(|session| match session {
            ActiveSession::Cdp(cdp) => cdp.info(),
            ActiveSession::Dap(dap) => dap.info(),
        })
    }

    pub fn start(
        &self,
        mut config: Value,
        breakpoints: HashMap<String, Vec<DebugBreakpoint>>,
        function_breakpoints: Vec<String>,
        workspace_root: Option<String>,
    ) -> Result<DebugSessionInfo, String> {
        self.stop();
        if !config.is_object() {
            config = json!({});
        }
        if !truthy(config.get("name")) {
            if let Some(object) = config.as_object_mut() {
                object.insert("name".to_string(), json!("Debug"));
            }
        }
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.function_breakpoints = function_breakpoints.clone();
            state.breakpoints = breakpoints.clone();
            state.last_start = Some(LastStart {
                config: config.clone(),
            });
        }
        let kind = get_str(&config, "type").unwrap_or("").to_string();
        if kind != "node" && kind != "pwa-node" {
            return self.start_dap(config, breakpoints, workspace_root);
        }

        let id = format!(
            "node-{}-{}",
            now_millis(),
            SESSION_COUNTER.fetch_add(1, Ordering::Relaxed) + 1
        );
        let request = get_str(&config, "request").unwrap_or("launch").to_string();
        let info = DebugSessionInfo {
            id: id.clone(),
            name: get_str(&config, "name").unwrap_or("Debug").to_string(),
            kind: kind.clone(),
            request: request.clone(),
            state: "starting".to_string(),
            program: get_str(&config, "program").map(str::to_string),
            cwd: get_str(&config, "cwd")
                .map(str::to_string)
                .or_else(|| workspace_root.clone()),
            supports_function_breakpoints: Some(true),
            supports_conditional_breakpoints: Some(true),
        };
        let session = CdpSession::new(
            config,
            workspace_root,
            self.app.clone(),
            self.self_ref.clone(),
            info.clone(),
            function_breakpoints,
        );
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.session = Some(ActiveSession::Cdp(session.clone()));
        }
        self.emit(DebugEvent::State { session: info });
        let active_filters = self
            .exception_filters_snapshot()
            .unwrap_or_else(|| vec!["uncaught".to_string()]);
        self.emit(DebugEvent::ExceptionFilters {
            filters: vec![
                DebugExceptionFilter {
                    filter: "uncaught".to_string(),
                    label: "Uncaught Exceptions".to_string(),
                    description: None,
                    is_default: Some(true),
                },
                DebugExceptionFilter {
                    filter: "caught".to_string(),
                    label: "Caught Exceptions".to_string(),
                    description: None,
                    is_default: None,
                },
            ],
            active: active_filters,
        });
        let current_breakpoints = self
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .breakpoints
            .clone();
        let result = if request == "attach" {
            session
                .discover_inspector()
                .and_then(|url| session.connect(&url, &current_breakpoints))
        } else {
            session
                .launch_node()
                .and_then(|url| session.connect(&url, &current_breakpoints))
        };
        match result {
            Ok(()) => {
                let current = session.info();
                if current.state != "paused" {
                    session.set_state("running");
                    self.emit(DebugEvent::State {
                        session: session.info(),
                    });
                }
                Ok(session.info())
            }
            Err(error) => {
                self.cdp_finished(&id);
                session.dispose(true);
                self.emit(DebugEvent::Stopped {
                    reason: Some("failed".to_string()),
                });
                Err(error)
            }
        }
    }

    fn start_dap(
        &self,
        config: Value,
        breakpoints: HashMap<String, Vec<DebugBreakpoint>>,
        workspace_root: Option<String>,
    ) -> Result<DebugSessionInfo, String> {
        let initial_filters = self.exception_filters_snapshot();
        let initial_function_breakpoints = self
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .function_breakpoints
            .clone();
        let dap = DapSession::new(
            self.app.clone(),
            self.self_ref.clone(),
            config,
            &breakpoints,
            workspace_root,
            initial_filters,
            initial_function_breakpoints,
        );
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.session = Some(ActiveSession::Dap(dap.clone()));
        }
        match dap.start() {
            Ok(info) => Ok(info),
            Err(error) => {
                self.dap_finished(dap.key());
                dap.dispose();
                self.emit(DebugEvent::Stopped {
                    reason: Some("failed".to_string()),
                });
                Err(error)
            }
        }
    }

    pub fn stop(&self) {
        let session = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.session.take()
        };
        let Some(session) = session else {
            return;
        };
        match session {
            ActiveSession::Dap(dap) => {
                dap.stop();
            }
            ActiveSession::Cdp(cdp) => {
                cdp.dispose(true);
            }
        }
        self.emit(DebugEvent::Stopped {
            reason: Some("stopped".to_string()),
        });
        log("Debug session stopped");
    }

    pub fn restart(&self, workspace_root: Option<String>) -> Result<(), String> {
        let last = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            match &state.last_start {
                Some(last) => Some(last.config.clone()),
                None => None,
            }
        };
        let Some(config) = last else {
            return Err("There is no debug session to restart.".to_string());
        };
        let (breakpoints, function_breakpoints) = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            (state.breakpoints.clone(), state.function_breakpoints.clone())
        };
        self.stop();
        self.start(config, breakpoints, function_breakpoints, workspace_root)?;
        Ok(())
    }

    fn current_session(&self) -> Result<ActiveSession, String> {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        match &state.session {
            Some(ActiveSession::Dap(dap)) => Ok(ActiveSession::Dap(dap.clone())),
            Some(ActiveSession::Cdp(cdp)) => Ok(ActiveSession::Cdp(cdp.clone())),
            None => Err("There is no active debug session.".to_string()),
        }
    }

    pub fn continue_debug(&self) -> Result<(), String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => dap.continue_debug(),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                cdp.request("Debugger.resume", None).map(|_| ())
            }
        }
    }

    pub fn pause(&self) -> Result<(), String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => dap.pause(),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                cdp.request("Debugger.pause", None).map(|_| ())
            }
        }
    }

    pub fn step(&self, kind: &str) -> Result<(), String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => dap.step(kind),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                let method = match kind {
                    "over" => "Debugger.stepOver",
                    "into" => "Debugger.stepInto",
                    _ => "Debugger.stepOut",
                };
                cdp.request(method, None).map(|_| ())
            }
        }
    }

    pub fn set_breakpoints(
        &self,
        file: String,
        breakpoints: Vec<DebugBreakpoint>,
    ) -> Result<Vec<DebugBreakpoint>, String> {
        let session = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state
                .breakpoints
                .insert(file.clone(), breakpoints.clone());
            state.session.as_ref().map(|session| match session {
                ActiveSession::Cdp(cdp) => ActiveSession::Cdp(cdp.clone()),
                ActiveSession::Dap(dap) => ActiveSession::Dap(dap.clone()),
            })
        };
        match session {
            Some(ActiveSession::Dap(dap)) => Ok(dap.set_breakpoints(file, breakpoints)),
            Some(ActiveSession::Cdp(cdp)) if !cdp.is_ended() => {
                Ok(cdp.apply_breakpoints(&file, &breakpoints))
            }
            _ => Ok(breakpoints),
        }
    }

    pub fn set_function_breakpoints(&self, names: Vec<String>) -> Result<(), String> {
        let session = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.function_breakpoints = names.clone();
            state.session.as_ref().map(|session| match session {
                ActiveSession::Cdp(cdp) => ActiveSession::Cdp(cdp.clone()),
                ActiveSession::Dap(dap) => ActiveSession::Dap(dap.clone()),
            })
        };
        match session {
            Some(ActiveSession::Dap(dap)) => {
                dap.set_function_breakpoints(Some(names));
                Ok(())
            }
            Some(ActiveSession::Cdp(cdp)) if !cdp.is_ended() => {
                cdp.update_function_breakpoints(names);
                cdp.apply_function_breakpoints();
                Ok(())
            }
            _ => Ok(()),
        }
    }

    pub fn set_exception_breakpoints(&self, filters: Vec<String>) -> Result<(), String> {
        let session = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.exception_filters = Some(filters.clone());
            state.session.as_ref().map(|session| match session {
                ActiveSession::Cdp(cdp) => ActiveSession::Cdp(cdp.clone()),
                ActiveSession::Dap(dap) => ActiveSession::Dap(dap.clone()),
            })
        };
        match session {
            Some(ActiveSession::Dap(dap)) => {
                dap.update_exception_filters(filters);
                Ok(())
            }
            Some(ActiveSession::Cdp(cdp)) if !cdp.is_ended() => {
                let state = cdp_pause_state(&filters);
                let _ = cdp.request(
                    "Debugger.setPauseOnExceptions",
                    Some(json!({ "state": state })),
                );
                Ok(())
            }
            _ => Ok(()),
        }
    }

    pub fn scopes(&self, frame_id: i64) -> Result<Vec<DebugScope>, String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => Ok(dap.scopes(frame_id)),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                Ok(cdp.scopes(frame_id))
            }
        }
    }

    pub fn variables(&self, variables_reference: i64) -> Result<Vec<DebugVariable>, String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => Ok(dap.variables(variables_reference)),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                Ok(cdp.variables(variables_reference))
            }
        }
    }

    pub fn evaluate(
        &self,
        expression: String,
        frame_id: Option<i64>,
    ) -> Result<DebugEvaluateResult, String> {
        match self.current_session()? {
            ActiveSession::Dap(dap) => Ok(dap.evaluate(&expression, frame_id)),
            ActiveSession::Cdp(cdp) => {
                cdp.require_active()?;
                Ok(cdp.evaluate(&expression, frame_id))
            }
        }
    }

    pub fn dispose(&self) {
        let session = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.session.take()
        };
        if let Some(session) = session {
            match session {
                ActiveSession::Dap(dap) => dap.dispose(),
                ActiveSession::Cdp(cdp) => cdp.dispose(true),
            }
        }
    }
}
