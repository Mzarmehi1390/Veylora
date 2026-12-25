use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::fs_ops::{
    decode_text, encode_text, BinaryResult, FileEntry, FileStat, ReadFileResult, WriteResult,
};
use crate::json_store::{now_millis, read_json, write_json};
use crate::search::{ReplaceResponse, SearchFileResult, SearchMatch, SearchOptions, SearchResponse};

const SSH_CONNECT_TIMEOUT: &str = "10";
const MAX_REMOTE_TEXT: u64 = 25 * 1024 * 1024;
const MAX_SSH_OUTPUT: usize = 64 * 1024 * 1024;
const MAX_LIST_FILES: usize = 40_000;
const SEARCH_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "out",
    "build",
    "coverage",
    ".next",
    ".cache",
];

static NEXT_PROFILE: AtomicU64 = AtomicU64::new(0);
static REMOTE_GLOBAL: OnceLock<Arc<RemoteService>> = OnceLock::new();

fn default_port() -> u16 {
    22
}

pub fn service() -> Option<Arc<RemoteService>> {
    REMOTE_GLOBAL.get().cloned()
}

pub fn is_virtual(path: &str) -> bool {
    path.starts_with("ssh://")
}

/// Splits a virtual path (`ssh://<profileId>/remote/path`) into the profile id
/// and the POSIX path on the remote machine.
pub fn parse_virtual(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix("ssh://")?;
    match rest.find('/') {
        Some(index) => {
            let profile = rest[..index].to_string();
            if profile.is_empty() {
                return None;
            }
            let remote = rest[index..].to_string();
            Some((profile, normalize_remote_path(&remote)))
        }
        None if !rest.is_empty() => Some((rest.to_string(), "/".to_string())),
        None => None,
    }
}

pub fn virtual_path_for(profile_id: &str, remote_path: &str) -> String {
    format!("ssh://{}{}", profile_id, normalize_remote_path(remote_path))
}

pub fn remote_path_of(virtual_path: &str) -> Option<String> {
    parse_virtual(virtual_path).map(|(_, remote)| remote)
}

pub fn normalize_remote_path(path: &str) -> String {
    let trimmed = path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return "/".to_string();
    }
    let mut result = String::with_capacity(trimmed.len() + 1);
    if !trimmed.starts_with('/') {
        result.push('/');
    }
    result.push_str(&trimmed);
    while result.len() > 1 && result.ends_with('/') {
        result.pop();
    }
    result
}

pub fn shell_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for character in value.chars() {
        if character == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(character);
        }
    }
    out.push('\'');
    out
}

fn expand_home(value: &str) -> String {
    if value == "~" || value.starts_with("~/") || value.starts_with("~\\") {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_default();
        if value.len() > 1 {
            let sep = if home.contains('\\') { "\\" } else { "/" };
            let rest = value[1..].trim_start_matches(['/', '\\']);
            return format!("{}{}{}", home.trim_end_matches(['/', '\\']), sep, rest);
        }
        return home;
    }
    value.to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProfile {
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default)]
    pub user: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub identity_file: Option<String>,
    #[serde(default)]
    pub default_path: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub user: String,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub default_path: Option<String>,
    pub password: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub reconnecting: bool,
    pub reconnected: bool,
}

#[derive(Clone)]
struct SessionState {
    profile_id: Option<String>,
    root: Option<String>,
    state: String,
    error: Option<String>,
    reconnecting: bool,
}

impl SessionState {
    fn disconnected() -> Self {
        Self {
            profile_id: None,
            root: None,
            state: "disconnected".to_string(),
            error: None,
            reconnecting: false,
        }
    }
}

pub struct RemoteService {
    app: AppHandle,
    profiles_file: PathBuf,
    profiles: Mutex<Vec<RemoteProfile>>,
    session: Mutex<SessionState>,
    generation: AtomicU64,
    reconnect_running: AtomicBool,
}

pub(crate) struct SshOutput {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl SshOutput {
    pub fn stdout_text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_text(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

fn read_all(reader: &mut impl Read) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buffer = [0u8; 16_384];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if out.len() < MAX_SSH_OUTPUT {
                    let take = count.min(MAX_SSH_OUTPUT - out.len());
                    out.extend_from_slice(&buffer[..take]);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    out
}

pub(crate) fn ssh_args(profile: &RemoteProfile, remote_command: &str, tty: bool) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    args.push(if tty { "-tt".to_string() } else { "-T".to_string() });
    for option in [
        format!("ConnectTimeout={SSH_CONNECT_TIMEOUT}"),
        "ServerAliveInterval=15".to_string(),
        "ServerAliveCountMax=3".to_string(),
        "StrictHostKeyChecking=accept-new".to_string(),
        "LogLevel=ERROR".to_string(),
    ] {
        args.push("-o".to_string());
        args.push(option);
    }
    let has_password = profile
        .password
        .as_deref()
        .map(|value| !value.is_empty())
        .unwrap_or(false);
    if !has_password {
        args.push("-o".to_string());
        args.push("BatchMode=yes".to_string());
    }
    args.push("-p".to_string());
    args.push(profile.port.to_string());
    if let Some(identity) = profile
        .identity_file
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        args.push("-i".to_string());
        args.push(expand_home(identity));
    }
    let user = profile.user.trim();
    if !user.is_empty() {
        args.push("-l".to_string());
        args.push(user.to_string());
    }
    args.push(profile.host.trim().to_string());
    args.push(remote_command.to_string());
    args
}

pub(crate) fn ssh_env(profile: &RemoteProfile) -> Vec<(String, String)> {
    let mut env = Vec::new();
    if let Some(password) = profile
        .password
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        if let Ok(executable) = std::env::current_exe() {
            env.push((
                "SSH_ASKPASS".to_string(),
                executable.to_string_lossy().to_string(),
            ));
            env.push(("SSH_ASKPASS_REQUIRE".to_string(), "force".to_string()));
            env.push(("DISPLAY".to_string(), "veylora:0".to_string()));
            env.push(("VEYLORA_SSH_ASKPASS".to_string(), "1".to_string()));
            env.push(("VEYLORA_SSH_PASSWORD".to_string(), password.to_string()));
        }
    }
    env
}

fn run_ssh(
    profile: &RemoteProfile,
    remote_command: &str,
    stdin_data: Option<Vec<u8>>,
) -> Result<SshOutput, String> {
    let mut command = Command::new("ssh");
    command.args(ssh_args(profile, remote_command, false));
    for (key, value) in ssh_env(profile) {
        command.env(key, value);
    }
    command
        .stdin(if stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Unable to start ssh: {error}"))?;
    let stdin_thread = if let Some(data) = stdin_data {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Unable to open ssh input.".to_string())?;
        Some(std::thread::spawn(move || {
            let _ = stdin.write_all(&data);
            let _ = stdin.flush();
        }))
    } else {
        None
    };
    let stdout_handle = child
        .stdout
        .take()
        .map(|mut reader| std::thread::spawn(move || read_all(&mut reader)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|mut reader| std::thread::spawn(move || read_all(&mut reader)));
    let status = child.wait().map_err(|error| error.to_string())?;
    if let Some(handle) = stdin_thread {
        let _ = handle.join();
    }
    let stdout = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    Ok(SshOutput {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr,
    })
}

fn looks_connection_error(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "connection refused",
        "connection reset",
        "connection timed out",
        "timed out",
        "could not resolve",
        "no route to host",
        "network is unreachable",
        "broken pipe",
        "reset by peer",
        "permission denied",
        "host key verification failed",
        "connection closed",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn human_ssh_error(stderr: &str) -> String {
    let line = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("SSH connection failed");
    line.to_string()
}

fn command_error(context: &str, output: &SshOutput) -> String {
    let stderr = output.stderr_text();
    let trimmed = stderr.trim();
    if output.code == 44 {
        return format!("{context}: not found on the remote host.");
    }
    if !trimmed.is_empty() {
        let line = trimmed
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or(trimmed);
        format!("{context}: {line}")
    } else {
        format!("{context} (exit code {}).", output.code)
    }
}

fn decode_base64(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = bytes
        .iter()
        .copied()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    base64::engine::general_purpose::STANDARD
        .decode(&clean)
        .map_err(|error| error.to_string())
}

fn mime_for(path: &str) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}

fn join_virtual(root: &str, relative: &str) -> String {
    let base = root.trim_end_matches('/');
    let rel = relative.trim_start_matches('/');
    if rel.is_empty() {
        return root.to_string();
    }
    format!("{base}/{rel}")
}

fn compile_globs(input: &str) -> Result<Vec<Regex>, String> {
    let mut regexes = Vec::new();
    for part in input.split(|character| character == ',' || character == '\n') {
        let glob = part.trim();
        if glob.is_empty() {
            continue;
        }
        let normalized = glob.replace('\\', "/");
        let has_slash = normalized.contains('/');
        let pattern = normalized.strip_prefix('/').unwrap_or(&normalized);
        let chars: Vec<char> = pattern.chars().collect();
        let mut body = String::new();
        let mut index = 0usize;
        while index < chars.len() {
            let character = chars[index];
            if character == '*' {
                if index + 1 < chars.len() && chars[index + 1] == '*' {
                    body.push_str(".*");
                    index += 2;
                    if index < chars.len() && chars[index] == '/' {
                        index += 1;
                    }
                } else {
                    body.push_str("[^/]*");
                    index += 1;
                }
            } else if character == '?' {
                body.push_str("[^/]");
                index += 1;
            } else {
                body.push_str(&regex::escape(&character.to_string()));
                index += 1;
            }
        }
        let prefix = if has_slash { "" } else { "(?:.*/)?" };
        let text = format!("^{prefix}{body}$");
        regexes.push(Regex::new(&text).map_err(|error| error.to_string())?);
    }
    Ok(regexes)
}

fn is_default_ignored(relative: &str) -> bool {
    for component in relative.split('/') {
        if SEARCH_IGNORED_DIRS.contains(&component) {
            return true;
        }
    }
    relative.to_ascii_lowercase().ends_with(".min.js")
}

fn build_line_regex(options: &SearchOptions) -> Result<Regex, String> {
    let base = if options.is_regex {
        options.query.clone()
    } else {
        regex::escape(&options.query)
    };
    let pattern = if options.whole_word {
        format!(r"\b(?:{base})\b")
    } else {
        base
    };
    regex::RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|error| error.to_string())
}

fn build_preview(line: &str, start_byte: usize, end_byte: usize) -> (String, usize, usize, usize, usize) {
    let chars: Vec<char> = line.chars().collect();
    let start_char = line
        .get(..start_byte)
        .map(|text| text.chars().count())
        .unwrap_or(0);
    let end_char = line
        .get(..end_byte)
        .map(|text| text.chars().count())
        .unwrap_or(start_char);
    let window_start = start_char.saturating_sub(80);
    let window_end = (window_start + 240).min(chars.len());
    let preview: String = chars[window_start..window_end].iter().collect();
    let preview_start = start_char - window_start;
    let length = end_char.saturating_sub(start_char);
    (
        preview,
        start_char + 1,
        preview_start,
        preview_start + length,
        length.max(1),
    )
}

fn preserve_case(replacement: &str, original: &str) -> String {
    if replacement.is_empty() {
        return replacement.to_string();
    }
    let letters: Vec<char> = original.chars().filter(|character| character.is_alphabetic()).collect();
    if letters.is_empty() {
        return replacement.to_string();
    }
    if letters.iter().all(|character| character.is_uppercase()) {
        return replacement.to_uppercase();
    }
    if let Some(first) = original.chars().next() {
        if first.is_uppercase() {
            let mut chars = replacement.chars();
            if let Some(head) = chars.next() {
                return format!("{}{}", head.to_uppercase(), chars.as_str());
            }
        }
    }
    replacement.to_string()
}

pub struct RemoteTerminalSpec {
    pub file: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub name: String,
    pub shell_label: String,
    pub remote_cwd: String,
}

pub fn terminal_spec(virtual_cwd: &str) -> Option<RemoteTerminalSpec> {
    let (profile_id, remote_path) = parse_virtual(virtual_cwd)?;
    let service = service()?;
    let profile = service.profile(&profile_id).ok()?;
    let remote_cwd = normalize_remote_path(&remote_path);
    let remote_command = format!(
        "cd {} && exec \"${{SHELL:-/bin/sh}}\" -l",
        shell_quote(&remote_cwd)
    );
    let args = ssh_args(&profile, &remote_command, true);
    let env = ssh_env(&profile);
    let display_name = if profile.name.trim().is_empty() {
        profile.host.clone()
    } else {
        profile.name.clone()
    };
    let shell_label = if profile.user.trim().is_empty() {
        format!("ssh {}", profile.host)
    } else {
        format!("ssh {}@{}", profile.user.trim(), profile.host)
    };
    Some(RemoteTerminalSpec {
        file: "ssh".to_string(),
        args,
        env,
        name: format!("SSH: {display_name}"),
        shell_label,
        remote_cwd,
    })
}

pub fn lsp_command(
    root_virtual: &str,
    program: &str,
    args: &[String],
    env: &HashMap<String, String>,
) -> Option<Command> {
    let (profile_id, remote_root) = parse_virtual(root_virtual)?;
    let service = service()?;
    let profile = service.profile(&profile_id).ok()?;
    let mut line = format!(
        "cd {} && ",
        shell_quote(&normalize_remote_path(&remote_root))
    );
    if !env.is_empty() {
        line.push_str("env ");
        for (key, value) in env {
            line.push_str(&format!("{}={} ", key, shell_quote(value)));
        }
    }
    line.push_str(&shell_quote(program));
    for arg in args {
        line.push(' ');
        line.push_str(&shell_quote(arg));
    }
    let mut command = Command::new("ssh");
    command.args(ssh_args(&profile, &line, false));
    for (key, value) in ssh_env(&profile) {
        command.env(key, value);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    Some(command)
}

pub fn file_uri_to_remote_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    if !authority.is_empty() && !authority.eq_ignore_ascii_case("localhost") {
        return None;
    }
    let bytes = path.as_bytes();
    let mut decoded: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                decoded.push(((high << 4) | low) as u8);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    let text = String::from_utf8_lossy(&decoded).into_owned();
    if text.starts_with('/') {
        Some(text)
    } else {
        None
    }
}

pub fn git_command_output(root_virtual: &str, args: &[String]) -> Result<(i32, String, String), String> {
    let (profile_id, remote_root) = parse_virtual(root_virtual).ok_or_else(|| "Invalid remote workspace path.".to_string())?;
    let service = service().ok_or_else(|| "Remote service is unavailable.".to_string())?;
    let mut line = format!(
        "cd {} && GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 git",
        shell_quote(&normalize_remote_path(&remote_root))
    );
    for arg in args {
        line.push(' ');
        line.push_str(&shell_quote(arg));
    }
    let output = service.exec_profile(&profile_id, &line, None)?;
    Ok((
        output.code,
        output.stdout_text(),
        output.stderr_text(),
    ))
}

pub fn read_remote_raw(virtual_path: &str) -> Result<Vec<u8>, String> {
    let (profile_id, remote) = parse_virtual(virtual_path).ok_or_else(|| "Invalid remote path.".to_string())?;
    let service = service().ok_or_else(|| "Remote service is unavailable.".to_string())?;
    service.read_raw(&profile_id, &remote)
}

pub fn delete_remote_path(virtual_path: &str) -> Result<(), String> {
    let service = service().ok_or_else(|| "Remote service is unavailable.".to_string())?;
    service.delete_path_virtual(virtual_path)
}

pub fn run_shell(root_virtual: &str, command: &str, cwd: Option<&str>) -> Result<Value, String> {
    let line = command.trim();
    if line.is_empty() {
        return Err("The command is empty.".to_string());
    }
    let (profile_id, remote_root) = parse_virtual(root_virtual).ok_or_else(|| "Invalid remote workspace.".to_string())?;
    let service = service().ok_or_else(|| "Remote service is unavailable.".to_string())?;
    let base = normalize_remote_path(&remote_root);
    let directory = match cwd.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) if value == "." => base.clone(),
        Some(value) => {
            let candidate = if is_virtual(value) {
                remote_path_of(value).unwrap_or_else(|| base.clone())
            } else if value.starts_with('/') {
                normalize_remote_path(value)
            } else {
                normalize_remote_path(&format!("{}/{}", base.trim_end_matches('/'), value))
            };
            let base_trimmed = base.trim_end_matches('/');
            let inside = base == "/"
                || candidate == base
                || candidate.starts_with(&format!("{base_trimmed}/"));
            if !inside {
                return Err("The command directory is outside the remote workspace.".to_string());
            }
            candidate
        }
        None => base.clone(),
    };
    let script = format!("cd {} && {}", shell_quote(&directory), line);
    let output = service.exec_profile(&profile_id, &script, None)?;
    let stdout = output.stdout_text();
    let stderr = output.stderr_text();
    let mut combined = stdout.trim_end().to_string();
    if !stderr.trim().is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(stderr.trim_end());
    }
    let truncated = combined.chars().count() > 200_000;
    if truncated {
        combined = combined.chars().take(200_000).collect();
    }
    Ok(json!({
        "ok": output.code == 0,
        "exitCode": output.code,
        "output": combined,
        "truncated": truncated,
        "timedOut": false,
    }))
}

impl RemoteService {
    pub fn new(app: AppHandle, user_data: &std::path::Path) -> Arc<Self> {
        let profiles_file = user_data.join("remote-profiles.json");
        let stored = read_json(&profiles_file).unwrap_or(Value::Null);
        let profiles = stored
            .get("profiles")
            .cloned()
            .and_then(|value| serde_json::from_value::<Vec<RemoteProfile>>(value).ok())
            .unwrap_or_default();
        let service = Arc::new(Self {
            app,
            profiles_file,
            profiles: Mutex::new(profiles),
            session: Mutex::new(SessionState::disconnected()),
            generation: AtomicU64::new(0),
            reconnect_running: AtomicBool::new(false),
        });
        let _ = REMOTE_GLOBAL.set(service.clone());
        service
    }

    fn persist(&self, profiles: &[RemoteProfile]) -> Result<(), String> {
        write_json(&self.profiles_file, &json!({ "profiles": profiles }))
    }

    pub fn profiles(&self) -> Vec<RemoteProfile> {
        self.profiles
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn profile(&self, id: &str) -> Result<RemoteProfile, String> {
        self.profiles
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .find(|profile| profile.id == id)
            .cloned()
            .ok_or_else(|| format!("Remote profile not found: {id}"))
    }

    pub fn save_profile(&self, input: RemoteProfileInput) -> Result<RemoteProfile, String> {
        let host = input.host.trim().to_string();
        if host.is_empty() {
            return Err("Host is required.".to_string());
        }
        let port = input.port.unwrap_or(22);
        if port == 0 {
            return Err("Port must be between 1 and 65535.".to_string());
        }
        let name = if input.name.trim().is_empty() {
            host.clone()
        } else {
            input.name.trim().to_string()
        };
        let default_path = normalize_remote_path(input.default_path.as_deref().unwrap_or("/"));
        let identity_file = input
            .identity_file
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let password = input.password.filter(|value| !value.is_empty());
        let id = match input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(value) => value.to_string(),
            None => format!(
                "p_{:x}_{}",
                now_millis(),
                NEXT_PROFILE.fetch_add(1, Ordering::SeqCst) + 1
            ),
        };
        let profile = RemoteProfile {
            id,
            name,
            host,
            user: input.user.trim().to_string(),
            port,
            identity_file,
            default_path: Some(default_path),
            password,
        };
        let mut profiles = self
            .profiles
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(existing) = profiles.iter_mut().find(|entry| entry.id == profile.id) {
            *existing = profile.clone();
        } else {
            profiles.push(profile.clone());
        }
        self.persist(&profiles)?;
        Ok(profile)
    }

    pub fn delete_profile(&self, id: &str) -> Result<(), String> {
        let mut profiles = self
            .profiles
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        profiles.retain(|profile| profile.id != id);
        self.persist(&profiles)?;
        drop(profiles);
        let active = {
            let session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            session.profile_id.as_deref() == Some(id)
        };
        if active {
            self.disconnect();
        }
        Ok(())
    }

    pub fn status(&self) -> RemoteStatus {
        self.status_snapshot(false)
    }

    fn status_snapshot(&self, reconnected: bool) -> RemoteStatus {
        let session = self
            .session
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let (name, host) = match session.profile_id.as_deref() {
            Some(id) => {
                let profiles = self
                    .profiles
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                match profiles.iter().find(|profile| profile.id == id) {
                    Some(profile) => (Some(profile.name.clone()), Some(profile.host.clone())),
                    None => (None, None),
                }
            }
            None => (None, None),
        };
        RemoteStatus {
            state: session.state,
            profile_id: session.profile_id,
            profile_name: name,
            host,
            root: session.root,
            error: session.error,
            reconnecting: session.reconnecting,
            reconnected,
        }
    }

    fn emit_status_with(&self, reconnected: bool) {
        let status = self.status_snapshot(reconnected);
        let _ = self.app.emit("remote:status", &status);
    }

    fn emit_status(&self) {
        self.emit_status_with(false);
    }

    pub fn connect(&self, profile_id: &str, path: Option<String>) -> Result<String, String> {
        let profile = self.profile(profile_id)?;
        let raw = path
            .or_else(|| profile.default_path.clone())
            .unwrap_or_else(|| "/".to_string());
        let remote_path = normalize_remote_path(&raw);
        let quoted = shell_quote(&remote_path);
        let script = format!(
            "if [ -d {quoted} ]; then printf OK; elif [ -e {quoted} ]; then printf NOTDIR; else printf MISSING; fi"
        );
        let output = run_ssh(&profile, &script, None)
            .map_err(|error| format!("SSH connection failed: {error}"))?;
        let text = output.stdout_text();
        let marker = text.trim();
        if output.code == 255 || looks_connection_error(&output.stderr_text()) {
            let message = human_ssh_error(&output.stderr_text());
            self.record_disconnected(Some(profile_id), Some(&profile.name), Some(&profile.host), &message);
            return Err(format!("SSH connection failed: {message}"));
        }
        if marker == "NOTDIR" {
            return Err(format!("Remote path is not a folder: {remote_path}"));
        }
        if marker != "OK" {
            return Err(format!("Remote folder does not exist: {remote_path}"));
        }
        let virtual_root = virtual_path_for(profile_id, &remote_path);
        self.generation.fetch_add(1, Ordering::SeqCst);
        {
            let mut session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            *session = SessionState {
                profile_id: Some(profile_id.to_string()),
                root: Some(virtual_root.clone()),
                state: "connected".to_string(),
                error: None,
                reconnecting: false,
            };
        }
        self.emit_status();
        Ok(virtual_root)
    }

    fn record_disconnected(
        &self,
        profile_id: Option<&str>,
        _name: Option<&str>,
        _host: Option<&str>,
        error: &str,
    ) {
        if let Some(profile_id) = profile_id {
            let mut session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(current) = session.profile_id.as_deref() {
                if current != profile_id {
                    return;
                }
            } else {
                session.profile_id = Some(profile_id.to_string());
            }
            session.state = "disconnected".to_string();
            session.error = Some(error.to_string());
            session.reconnecting = false;
            drop(session);
            self.emit_status();
        }
    }

    pub fn prepare_workspace(&self, target: &str) -> Result<String, String> {
        let (profile_id, remote_path) = parse_virtual(target)
            .ok_or_else(|| format!("Invalid remote workspace path: {target}"))?;
        let remote_path = normalize_remote_path(&remote_path);
        let virtual_root = virtual_path_for(&profile_id, &remote_path);
        {
            let session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if session.state == "connected"
                && session.profile_id.as_deref() == Some(profile_id.as_str())
                && session.root.as_deref() == Some(virtual_root.as_str())
            {
                return Ok(virtual_root);
            }
        }
        self.connect(&profile_id, Some(remote_path))
    }

    pub fn disconnect(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.reconnect_running.store(false, Ordering::SeqCst);
        {
            let mut session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            *session = SessionState::disconnected();
        }
        self.emit_status();
    }

    pub fn reconnect_now(&self) -> Result<RemoteStatus, String> {
        let (profile_id, root) = {
            let session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            let Some(profile_id) = session.profile_id else {
                return Err("No remote connection to reconnect.".to_string());
            };
            let Some(root) = session.root else {
                return Err("No remote workspace is active.".to_string());
            };
            (profile_id, root)
        };
        let (_, remote_path) = parse_virtual(&root).ok_or_else(|| "Invalid remote workspace path.".to_string())?;
        self.connect(&profile_id, Some(remote_path))?;
        Ok(self.status_snapshot(true))
    }

    pub fn exec_profile(
        &self,
        profile_id: &str,
        script: &str,
        stdin_data: Option<Vec<u8>>,
    ) -> Result<SshOutput, String> {
        let profile = self.profile(profile_id)?;
        match run_ssh(&profile, script, stdin_data) {
            Ok(output) => {
                let stderr = output.stderr_text();
                if output.code == 255 && looks_connection_error(&stderr) {
                    self.handle_failure(profile_id, &human_ssh_error(&stderr));
                }
                Ok(output)
            }
            Err(error) => {
                self.handle_failure(profile_id, &error);
                Err(error)
            }
        }
    }

    fn handle_failure(&self, profile_id: &str, error: &str) {
        let generation = self.generation.load(Ordering::SeqCst);
        {
            let mut session = self
                .session
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if session.profile_id.as_deref() != Some(profile_id) || session.root.is_none() {
                return;
            }
            if session.state == "reconnecting" {
                return;
            }
            session.state = "reconnecting".to_string();
            session.reconnecting = true;
            session.error = Some(error.to_string());
        }
        self.emit_status();
        if self.reconnect_running.swap(true, Ordering::SeqCst) {
            return;
        }
        let Some(global) = REMOTE_GLOBAL.get() else {
            self.reconnect_running.store(false, Ordering::SeqCst);
            return;
        };
        let service = Arc::clone(global);
        let profile_id = profile_id.to_string();
        std::thread::spawn(move || {
            service.reconnect_loop(profile_id, generation);
            service.reconnect_running.store(false, Ordering::SeqCst);
        });
    }

    fn reconnect_loop(&self, profile_id: String, generation: u64) {
        let mut delay = 1u64;
        for _attempt in 1..=20u32 {
            if self.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            std::thread::sleep(Duration::from_secs(delay));
            if self.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            let profile = match self.profile(&profile_id) {
                Ok(profile) => profile,
                Err(_) => return,
            };
            let probe = run_ssh(&profile, "true", None);
            let success = matches!(&probe, Ok(output) if output.code == 0);
            if success {
                {
                    let mut session = self
                        .session
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    if self.generation.load(Ordering::SeqCst) != generation
                        || session.profile_id.as_deref() != Some(profile_id.as_str())
                    {
                        return;
                    }
                    session.state = "connected".to_string();
                    session.reconnecting = false;
                    session.error = None;
                }
                self.emit_status_with(true);
                return;
            }
            let message = match probe {
                Ok(output) => human_ssh_error(&output.stderr_text()),
                Err(error) => error,
            };
            {
                let mut session = self
                    .session
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if self.generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                session.error = Some(message);
            }
            self.emit_status();
            delay = (delay * 2).min(10);
        }
        let mut session = self
            .session
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if self.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        session.state = "disconnected".to_string();
        session.reconnecting = false;
        session.error = Some("Automatic reconnect failed.".to_string());
        drop(session);
        self.emit_status();
    }

    fn mark_changed(&self, paths: &[String]) {
        let _ = self.app.emit("fs:changed", paths);
        let _ = self.app.emit("git:changed", ());
    }

    fn read_raw(&self, profile_id: &str, remote: &str) -> Result<Vec<u8>, String> {
        let quoted = shell_quote(remote);
        let script = format!(
            "if [ -f {quoted} ]; then base64 < {quoted}; else exit 44; fi"
        );
        let output = self.exec_profile(profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to read remote file", &output));
        }
        decode_base64(&output.stdout)
    }

    fn write_raw(&self, profile_id: &str, remote: &str, bytes: &[u8]) -> Result<(), String> {
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let quoted = shell_quote(remote);
        let script = format!("base64 -d > {quoted}");
        let output = self.exec_profile(profile_id, &script, Some(encoded.into_bytes()))?;
        if output.code != 0 {
            return Err(command_error("Unable to write remote file", &output));
        }
        Ok(())
    }

    fn virtual_target(&self, virtual_path: &str) -> Result<(String, String), String> {
        parse_virtual(virtual_path).ok_or_else(|| format!("Invalid remote path: {virtual_path}"))
    }

    pub fn fs_read_file(&self, virtual_path: &str) -> Result<ReadFileResult, String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!(
            "if [ -f {quoted} ]; then s=$(wc -c < {quoted}); echo \"$s\"; if [ \"$s\" -le {MAX_REMOTE_TEXT} ]; then base64 < {quoted}; fi; else exit 44; fi"
        );
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to read remote file", &output));
        }
        let text = output.stdout_text();
        let mut lines = text.splitn(2, '\n');
        let size_line = lines.next().unwrap_or("0").trim();
        let size = size_line.parse::<u64>().unwrap_or(0);
        if size > MAX_REMOTE_TEXT {
            return Ok(ReadFileResult {
                path: virtual_path.to_string(),
                content: String::new(),
                eol: "LF".to_string(),
                bom: false,
                size,
                mtime: now_millis() as f64,
                binary: false,
                too_large: true,
                encoding: "utf8".to_string(),
            });
        }
        let bytes = decode_base64(lines.next().unwrap_or("").as_bytes())?;
        let decoded = decode_text(&bytes);
        Ok(ReadFileResult {
            path: virtual_path.to_string(),
            content: decoded.content,
            eol: decoded.eol,
            bom: decoded.bom,
            size,
            mtime: now_millis() as f64,
            binary: decoded.binary,
            too_large: false,
            encoding: "utf8".to_string(),
        })
    }

    pub fn fs_write_file(
        &self,
        virtual_path: &str,
        content: &str,
        eol: Option<&str>,
        bom: Option<bool>,
    ) -> Result<WriteResult, String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let eol_value = eol.unwrap_or("LF");
        let bom_value = bom.unwrap_or(false);
        let encoded = encode_text(content, eol_value, bom_value);
        self.write_raw(&profile_id, &remote, encoded.as_bytes())?;
        let size = encoded.as_bytes().len() as u64;
        self.mark_changed(&[virtual_path.to_string()]);
        Ok(WriteResult {
            mtime: now_millis() as f64,
            size,
        })
    }

    pub fn fs_create_file(&self, virtual_path: &str, content: &str) -> Result<(), String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!(
            "f={quoted}; dir=$(dirname \"$f\"); mkdir -p \"$dir\"; if [ -e \"$f\" ]; then exit 45; fi; base64 -d > \"$f\""
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(content.as_bytes());
        let output = self.exec_profile(&profile_id, &script, Some(encoded.into_bytes()))?;
        if output.code == 45 {
            return Err(format!("A file or folder already exists at {virtual_path}"));
        }
        if output.code != 0 {
            return Err(command_error("Unable to create remote file", &output));
        }
        self.mark_changed(&[virtual_path.to_string()]);
        Ok(())
    }

    pub fn fs_read_dir(&self, virtual_path: &str) -> Result<Vec<FileEntry>, String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!(
            "d={quoted}; if [ ! -d \"$d\" ]; then exit 44; fi; for entry in \"$d\"/* \"$d\"/.[!.]* \"$d\"/..?*; do if [ -e \"$entry\" ] || [ -L \"$entry\" ]; then name=${{entry##*/}}; if [ -L \"$entry\" ]; then link=1; else link=0; fi; if [ -d \"$entry\" ]; then type=d; else type=f; fi; size=$(wc -c < \"$entry\" 2>/dev/null || echo 0); mtime=$(stat -c %Y \"$entry\" 2>/dev/null || stat -f %m \"$entry\" 2>/dev/null || echo 0); printf '%s|%s|%s|%s|%s\\n' \"$type\" \"$link\" \"$size\" \"$mtime\" \"$name\"; fi; done"
        );
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to read remote folder", &output));
        }
        let base = virtual_path.trim_end_matches('/');
        let mut entries: Vec<FileEntry> = Vec::new();
        for line in output.stdout_text().lines() {
            let mut parts = line.splitn(5, '|');
            let kind = parts.next().unwrap_or("");
            let link = parts.next().unwrap_or("0");
            let size = parts.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
            let mtime_seconds = parts.next().unwrap_or("0").parse::<f64>().unwrap_or(0.0);
            let name = parts.next().unwrap_or("");
            if name.is_empty() || kind.is_empty() {
                continue;
            }
            entries.push(FileEntry {
                name: name.to_string(),
                path: format!("{base}/{name}"),
                is_directory: kind == "d",
                is_symbolic_link: link == "1",
                size,
                mtime: mtime_seconds * 1000.0,
            });
        }
        entries.sort_by(|left, right| {
            if left.is_directory != right.is_directory {
                if left.is_directory {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                }
            } else {
                left.name
                    .to_lowercase()
                    .cmp(&right.name.to_lowercase())
                    .then_with(|| left.name.cmp(&right.name))
            }
        });
        Ok(entries)
    }

    pub fn fs_exists(&self, virtual_path: &str) -> bool {
        let Ok((profile_id, remote)) = self.virtual_target(virtual_path) else {
            return false;
        };
        let quoted = shell_quote(&remote);
        let script = format!("if [ -e {quoted} ] || [ -L {quoted} ]; then printf 1; else printf 0; fi");
        match self.exec_profile(&profile_id, &script, None) {
            Ok(output) => output.stdout_text().trim() == "1",
            Err(_) => false,
        }
    }

    pub fn fs_stat(&self, virtual_path: &str) -> Result<FileStat, String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!(
            "f={quoted}; if [ ! -e \"$f\" ] && [ ! -L \"$f\" ]; then exit 44; fi; if [ -d \"$f\" ]; then t=d; else t=f; fi; s=$(wc -c < \"$f\" 2>/dev/null || echo 0); m=$(stat -c %Y \"$f\" 2>/dev/null || stat -f %m \"$f\" 2>/dev/null || echo 0); printf '%s|%s|%s\\n' \"$t\" \"$s\" \"$m\""
        );
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to stat remote path", &output));
        }
        let text = output.stdout_text();
        let mut parts = text.trim().split('|');
        let is_directory = parts.next().unwrap_or("") == "d";
        let size = parts.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
        let mtime = parts.next().unwrap_or("0").parse::<f64>().unwrap_or(0.0) * 1000.0;
        Ok(FileStat {
            path: virtual_path.to_string(),
            is_directory,
            size,
            mtime,
            ctime: mtime,
        })
    }

    pub fn fs_read_binary(&self, virtual_path: &str) -> Result<BinaryResult, String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let bytes = self.read_raw(&profile_id, &remote)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(BinaryResult {
            data_url: format!("data:{};base64,{encoded}", mime_for(virtual_path)),
            size: bytes.len(),
        })
    }

    pub fn fs_create_dir(&self, virtual_path: &str) -> Result<(), String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!("if [ -e {quoted} ]; then exit 45; fi; mkdir {quoted}");
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code == 45 {
            return Err(format!("A file or folder already exists at {virtual_path}"));
        }
        if output.code != 0 {
            return Err(command_error("Unable to create remote folder", &output));
        }
        self.mark_changed(&[virtual_path.to_string()]);
        Ok(())
    }

    pub fn fs_rename(&self, from: &str, to: &str) -> Result<(), String> {
        let (from_profile, from_remote) = self.virtual_target(from)?;
        let (to_profile, to_remote) = self.virtual_target(to)?;
        if from_profile != to_profile {
            return Err("Cannot move files between different remote hosts.".to_string());
        }
        let from_quoted = shell_quote(&from_remote);
        let to_quoted = shell_quote(&to_remote);
        let script = format!(
            "if [ {from_quoted} != {to_quoted} ] && [ -e {to_quoted} ]; then exit 45; fi; mv {from_quoted} {to_quoted}"
        );
        let output = self.exec_profile(&from_profile, &script, None)?;
        if output.code == 45 {
            return Err(format!("A file or folder already exists at {to}"));
        }
        if output.code != 0 {
            return Err(command_error("Unable to move remote path", &output));
        }
        self.mark_changed(&[from.to_string(), to.to_string()]);
        Ok(())
    }

    pub fn fs_delete(&self, virtual_path: &str) -> Result<(), String> {
        let quoted_profile = self.virtual_target(virtual_path)?;
        let (profile_id, remote) = quoted_profile;
        let quoted = shell_quote(&remote);
        let script = format!("if [ ! -e {quoted} ] && [ ! -L {quoted} ]; then exit 44; fi; rm -rf {quoted}");
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to delete remote path", &output));
        }
        self.mark_changed(&[virtual_path.to_string()]);
        Ok(())
    }

    pub fn delete_path_virtual(&self, virtual_path: &str) -> Result<(), String> {
        let (profile_id, remote) = self.virtual_target(virtual_path)?;
        let quoted = shell_quote(&remote);
        let script = format!("rm -rf {quoted}");
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to delete remote path", &output));
        }
        self.mark_changed(&[virtual_path.to_string()]);
        Ok(())
    }

    pub fn list_files(&self, virtual_root: &str) -> Result<Vec<String>, String> {
        let (profile_id, remote_root) = self.virtual_target(virtual_root)?;
        let quoted = shell_quote(&normalize_remote_path(&remote_root));
        let script = format!(
            "cd {quoted} || exit 44; find . \\( -name node_modules -o -name .git \\) -prune -o -type f -print 2>/dev/null | head -n {MAX_LIST_FILES}"
        );
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Unable to list remote files", &output));
        }
        let root = virtual_root.trim_end_matches('/').to_string();
        let mut files = Vec::new();
        for line in output.stdout_text().lines() {
            let relative = line.trim().trim_start_matches("./");
            if relative.is_empty() {
                continue;
            }
            files.push(join_virtual(&root, relative));
        }
        Ok(files)
    }

    pub fn search(&self, virtual_root: &str, options: &SearchOptions) -> Result<SearchResponse, String> {
        let started = Instant::now();
        let query = options.query.trim();
        if query.is_empty() {
            return Ok(crate::search::empty_response());
        }
        let (profile_id, remote_root) = self.virtual_target(virtual_root)?;
        let mut flags = String::new();
        if !options.case_sensitive {
            flags.push_str(" -i");
        }
        if options.whole_word {
            flags.push_str(" -w");
        }
        flags.push_str(if options.is_regex { " -E" } else { " -F" });
        let pattern = shell_quote(query);
        let script = format!(
            "cd {} || exit 44; grep -r -n -I{} --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=out --exclude-dir=build --exclude-dir=coverage --exclude-dir=.next --exclude-dir=.cache -e {} . 2>/dev/null | head -n 12000; exit 0",
            shell_quote(&normalize_remote_path(&remote_root)),
            flags,
            pattern
        );
        let output = self.exec_profile(&profile_id, &script, None)?;
        if output.code != 0 {
            return Err(command_error("Remote search failed", &output));
        }
        let include = compile_globs(&options.include)?;
        let exclude = compile_globs(&options.exclude)?;
        let regex = build_line_regex(options)?;
        let max_results = options.max_results.unwrap_or(usize::MAX).max(1);
        let mut files: HashMap<String, SearchFileResult> = HashMap::new();
        let mut total_matches = 0usize;
        let mut truncated = false;

        for line in output.stdout_text().lines() {
            let Some(first) = line.find(':') else { continue };
            let file_part = &line[..first];
            let rest = &line[first + 1..];
            let Some(second) = rest.find(':') else { continue };
            let line_number = rest[..second].parse::<usize>().unwrap_or(0);
            if line_number == 0 {
                continue;
            }
            let content = &rest[second + 1..];
            let relative = file_part.trim_start_matches("./").replace('\\', "/");
            if relative.is_empty() || is_default_ignored(&relative) {
                continue;
            }
            if !include.is_empty() && !include.iter().any(|entry| entry.is_match(&relative)) {
                continue;
            }
            if exclude.iter().any(|entry| entry.is_match(&relative)) {
                continue;
            }
            let Some(matched) = regex.find(content) else { continue };
            if total_matches >= max_results {
                truncated = true;
                break;
            }
            let line_text = content.trim_end_matches('\r');
            let (preview, column, match_start, match_end, length) =
                build_preview(line_text, matched.start(), matched.end());
            let path = join_virtual(virtual_root, &relative);
            let file_entry = files.entry(path.clone()).or_insert_with(|| SearchFileResult {
                path: path.clone(),
                matches: Vec::new(),
            });
            file_entry.matches.push(SearchMatch {
                line: line_number,
                column,
                length,
                preview,
                match_start,
                match_end,
            });
            total_matches += 1;
        }

        let mut sorted: Vec<SearchFileResult> = files.into_values().collect();
        sorted.sort_by(|left, right| left.path.cmp(&right.path));
        for file in &mut sorted {
            file.matches.sort_by_key(|entry| (entry.line, entry.column));
        }
        Ok(SearchResponse {
            total_files: sorted.len(),
            files: sorted,
            total_matches,
            truncated,
            took_ms: started.elapsed().as_millis() as u64,
        })
    }

    pub fn replace_all(&self, virtual_root: &str, options: &SearchOptions) -> Result<ReplaceResponse, String> {
        let replacement = options.replace.clone().unwrap_or_default();
        let mut scan_options = options.clone();
        scan_options.replace = None;
        scan_options.max_results = Some(usize::MAX / 2);
        let found = self.search(virtual_root, &scan_options)?;
        let base = if options.is_regex {
            options.query.clone()
        } else {
            regex::escape(&options.query)
        };
        let pattern = if options.whole_word {
            format!(r"\b(?:{base})\b")
        } else {
            base
        };
        let regex = regex::RegexBuilder::new(&pattern)
            .case_insensitive(!options.case_sensitive)
            .build()
            .map_err(|error| error.to_string())?;
        let mut files_changed = 0usize;
        let mut replacements = 0usize;
        for file in found.files {
            let (profile_id, remote) = self.virtual_target(&file.path)?;
            let bytes = self.read_raw(&profile_id, &remote)?;
            let decoded = decode_text(&bytes);
            if decoded.binary {
                continue;
            }
            let mut count = 0usize;
            let replaced = regex
                .replace_all(&decoded.content, |captures: &regex::Captures| {
                    count += 1;
                    let matched = captures.get(0).map(|item| item.as_str()).unwrap_or("");
                    if options.preserve_case {
                        preserve_case(&replacement, matched)
                    } else {
                        replacement.clone()
                    }
                })
                .into_owned();
            if count > 0 && replaced != decoded.content {
                let encoded = encode_text(&replaced, &decoded.eol, decoded.bom);
                self.write_raw(&profile_id, &remote, encoded.as_bytes())?;
                files_changed += 1;
                replacements += count;
            }
        }
        if files_changed > 0 {
            self.mark_changed(&[]);
        }
        Ok(ReplaceResponse {
            files_changed,
            replacements,
        })
    }
}
