use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::json_store::now_millis;

/// Bytes the backend may have in flight toward the webview before waiting for
/// the frontend to acknowledge what it has already rendered.
const FLOW_WINDOW: usize = 128 * 1024;
/// Largest payload coalesced into a single channel message.
const BATCH_MAX: usize = 16 * 1024;
/// Buffer used for a single read from the pty.
const READ_BUFFER: usize = 16 * 1024;
/// Chunks buffered between the reader and the flusher thread.
const READ_QUEUE: usize = 32;
/// How long the flusher waits for the process exit code once output ended.
const EXIT_WAIT: Duration = Duration::from_secs(3);

static NEXT_SESSION: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateOptions {
    pub cwd: String,
    #[serde(default)]
    pub cols: Option<f64>,
    #[serde(default)]
    pub rows: Option<f64>,
    #[serde(default)]
    pub shell: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub profile_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub name: String,
    pub shell: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TerminalProfile {
    pub id: String,
    pub label: String,
    pub shell: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
}

/// Messages streamed over the per-session Tauri channel: terminal output and,
/// once the process is gone, its exit code. Ordering is guaranteed by the
/// channel so the exit never overtakes the last chunk of output.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalEvent {
    Data { data: String, bytes: usize },
    Exit { code: i32 },
}

/// Flow-control window shared by the pty output thread and the frontend.
struct Flow {
    state: Mutex<FlowState>,
    cond: Condvar,
}

struct FlowState {
    unacked: usize,
    closed: bool,
}

impl Flow {
    fn new() -> Self {
        Self {
            state: Mutex::new(FlowState {
                unacked: 0,
                closed: false,
            }),
            cond: Condvar::new(),
        }
    }

    fn is_closed(&self) -> bool {
        self.state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .closed
    }

    /// Reserves `amount` bytes of the window, waiting until the frontend has
    /// acknowledged enough previous output. Returns false once the session has
    /// been closed.
    fn acquire(&self, amount: usize) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        loop {
            if state.closed {
                return false;
            }
            if state.unacked == 0 || state.unacked.saturating_add(amount) <= FLOW_WINDOW {
                state.unacked = state.unacked.saturating_add(amount);
                return true;
            }
            state = self
                .cond
                .wait(state)
                .unwrap_or_else(|error| error.into_inner());
        }
    }

    fn ack(&self, amount: usize) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.unacked = state.unacked.saturating_sub(amount);
        self.cond.notify_all();
    }

    fn close(&self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.closed = true;
        self.cond.notify_all();
    }
}

/// Holds the exit code produced by the waiter thread until the flusher has
/// sent every buffered output chunk.
struct ExitSlot {
    code: Mutex<Option<i32>>,
    cond: Condvar,
}

impl ExitSlot {
    fn new() -> Self {
        Self {
            code: Mutex::new(None),
            cond: Condvar::new(),
        }
    }

    fn set(&self, code: i32) {
        let mut slot = self.code.lock().unwrap_or_else(|error| error.into_inner());
        *slot = Some(code);
        self.cond.notify_all();
    }

    fn wait(&self, timeout: Duration) -> Option<i32> {
        let deadline = Instant::now() + timeout;
        let mut slot = self.code.lock().unwrap_or_else(|error| error.into_inner());
        loop {
            if let Some(code) = *slot {
                return Some(code);
            }
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            let (guard, result) = self
                .cond
                .wait_timeout(slot, deadline - now)
                .unwrap_or_else(|error| error.into_inner());
            slot = guard;
            if result.timed_out() && slot.is_none() {
                return None;
            }
        }
    }
}

/// Decodes pty output as UTF-8, keeping an incomplete trailing sequence for
/// the next read instead of losing it.
#[derive(Default)]
struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    fn decode(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        let mut start = 0usize;
        loop {
            let rest = &self.pending[start..];
            if rest.is_empty() {
                break;
            }
            match std::str::from_utf8(rest) {
                Ok(text) => {
                    out.push_str(text);
                    start = self.pending.len();
                    break;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    if valid > 0 {
                        if let Ok(text) = std::str::from_utf8(&rest[..valid]) {
                            out.push_str(text);
                        }
                        start += valid;
                    }
                    match error.error_len() {
                        Some(invalid) => {
                            out.push('\u{FFFD}');
                            start += invalid;
                        }
                        None => break,
                    }
                }
            }
        }
        if start > 0 {
            self.pending.drain(..start);
        }
        out
    }

    fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let tail = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        tail
    }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    writer: mpsc::Sender<Vec<u8>>,
    flow: Arc<Flow>,
}

pub struct TerminalManager {
    sessions: HashMap<String, Session>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            sessions: HashMap::new(),
        }
    }

    pub fn write(&self, id: &str, data: &str) {
        if let Some(session) = self.sessions.get(id) {
            let _ = session.writer.send(data.as_bytes().to_vec());
        }
    }

    pub fn resize(&self, id: &str, cols: f64, rows: f64) {
        let Some(session) = self.sessions.get(id) else {
            return;
        };
        let size = PtySize {
            rows: clamp_dim(rows, 24),
            cols: clamp_dim(cols, 80),
            pixel_width: 0,
            pixel_height: 0,
        };
        let _ = session.master.resize(size);
    }

    pub fn ack(&self, id: &str, bytes: usize) {
        if let Some(session) = self.sessions.get(id) {
            session.flow.ack(bytes);
        }
    }

    pub fn count(&self) -> usize {
        self.sessions.len()
    }

    pub fn kill(&mut self, id: &str) {
        if let Some(session) = self.sessions.remove(id) {
            session.flow.close();
            let mut killer = session.killer.lock().unwrap_or_else(|error| error.into_inner());
            let _ = killer.kill();
        }
    }

    pub fn kill_all(&mut self) {
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            self.kill(&id);
        }
    }
}

pub fn create(
    manager: &Arc<Mutex<TerminalManager>>,
    options: TerminalCreateOptions,
    channel: Channel<TerminalEvent>,
) -> Result<TerminalInfo, String> {
    let TerminalCreateOptions {
        cwd,
        cols,
        rows,
        shell,
        args,
        name,
        profile_id,
    } = options;

    let is_remote = crate::remote::is_virtual(&cwd);
    let (spec, cwd, remote_env, shell_label) = if is_remote {
        let remote = crate::remote::terminal_spec(&cwd).ok_or_else(|| {
            "The SSH profile for this remote workspace is unavailable.".to_string()
        })?;
        (
            ShellSpec {
                file: remote.file,
                args: remote.args,
                name: remote.name,
            },
            remote.remote_cwd,
            remote.env,
            remote.shell_label,
        )
    } else {
        let spec = match shell
            .as_deref()
            .map(str::trim)
            .filter(|shell| !shell.is_empty())
        {
            Some(shell) => ShellSpec {
                file: shell.to_string(),
                args: args.unwrap_or_default(),
                name: name
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| basename(shell)),
            },
            None => detect_shell(),
        };
        let label = spec.file.clone();
        let resolved = resolve_cwd(&cwd);
        (spec, resolved, Vec::new(), label)
    };

    let id = format!(
        "term_{}_{}",
        now_millis(),
        NEXT_SESSION.fetch_add(1, Ordering::Relaxed) + 1
    );
    let cols = clamp_dim(cols.unwrap_or(80.0), 80);
    let rows = clamp_dim(rows.unwrap_or(24.0), 24);
    let flow = Arc::new(Flow::new());
    let exit_slot = Arc::new(ExitSlot::new());

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Unable to open a terminal: {error}"))?;

    let mut command = CommandBuilder::new(&spec.file);
    command.args(&spec.args);
    if !is_remote {
        command.cwd(&cwd);
    }
    for (key, value) in &remote_env {
        command.env(key.as_str(), value.as_str());
    }
    command.env_remove("ELECTRON_RUN_AS_NODE");
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "Veylora");
    command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));

    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Unable to start {}: {error}", spec.file))?;
    drop(pair.slave);

    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(error) => {
            let _ = child.kill();
            return Err(format!("Unable to read terminal output: {error}"));
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(error) => {
            let _ = child.kill();
            return Err(format!("Unable to write to the terminal: {error}"));
        }
    };

    let killer = Arc::new(Mutex::new(child.clone_killer()));
    let (read_tx, read_rx) = mpsc::sync_channel::<String>(READ_QUEUE);
    let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>();

    let info = TerminalInfo {
        id: id.clone(),
        name: spec.name,
        shell: shell_label,
        cwd,
        profile_id,
    };

    {
        let mut guard = manager.lock().unwrap_or_else(|error| error.into_inner());
        guard.sessions.insert(
            id.clone(),
            Session {
                master: pair.master,
                killer: killer.clone(),
                writer: write_tx,
                flow: flow.clone(),
            },
        );
    }

    if let Err(error) = start_threads(
        id.clone(),
        reader,
        writer,
        child,
        read_tx,
        read_rx,
        write_rx,
        channel,
        flow,
        killer,
        exit_slot,
        manager.clone(),
    ) {
        let mut guard = manager.lock().unwrap_or_else(|error| error.into_inner());
        guard.kill(&id);
        return Err(error);
    }

    Ok(info)
}

/// Available shells for the terminal profile picker.
pub fn profiles() -> Vec<TerminalProfile> {
    let default_shell = detect_shell();
    let mut profiles: Vec<TerminalProfile> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    if cfg!(windows) {
        if is_on_path("pwsh.exe") {
            push_profile(
                &mut profiles,
                &mut seen,
                "pwsh",
                "PowerShell 7",
                "pwsh.exe",
                &["-NoLogo"],
            );
        }
        if is_on_path("powershell.exe") {
            push_profile(
                &mut profiles,
                &mut seen,
                "powershell",
                "Windows PowerShell",
                "powershell.exe",
                &["-NoLogo"],
            );
        }
        let comspec = comspec();
        push_profile(
            &mut profiles,
            &mut seen,
            "cmd",
            "Command Prompt",
            &comspec,
            &[],
        );
        for candidate in [
            "C:\\Program Files\\Git\\bin\\bash.exe",
            "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
        ] {
            if Path::new(candidate).exists() {
                push_profile(
                    &mut profiles,
                    &mut seen,
                    "git-bash",
                    "Git Bash",
                    candidate,
                    &["--login", "-i"],
                );
                break;
            }
        }
        if is_on_path("wsl.exe") {
            push_profile(&mut profiles, &mut seen, "wsl", "WSL", "wsl.exe", &[]);
        }
    } else {
        let env_shell = std::env::var("SHELL")
            .ok()
            .filter(|value| !value.is_empty());
        let mut shells: Vec<String> = Vec::new();
        if let Some(shell) = &env_shell {
            shells.push(shell.clone());
        }
        for shell in ["/bin/bash", "/bin/zsh", "/bin/fish", "/bin/sh"] {
            shells.push(shell.to_string());
        }
        for shell in shells {
            let is_env_shell = env_shell.as_deref() == Some(shell.as_str());
            if is_env_shell || Path::new(&shell).exists() {
                let label = basename(&shell);
                push_profile(
                    &mut profiles,
                    &mut seen,
                    &label,
                    &label,
                    &shell,
                    &["-l"],
                );
            }
        }
    }

    for profile in &mut profiles {
        let profile_args: &[String] = profile.args.as_deref().unwrap_or(&[]);
        if profile.shell == default_shell.file && profile_args == default_shell.args.as_slice() {
            profile.is_default = Some(true);
            break;
        }
    }
    if !profiles
        .iter()
        .any(|profile| profile.is_default == Some(true))
    {
        if let Some(first) = profiles.first_mut() {
            first.is_default = Some(true);
        }
    }
    profiles
}

struct ShellSpec {
    file: String,
    args: Vec<String>,
    name: String,
}

fn detect_shell() -> ShellSpec {
    if cfg!(windows) {
        if is_on_path("pwsh.exe") {
            return ShellSpec {
                file: "pwsh.exe".to_string(),
                args: vec!["-NoLogo".to_string()],
                name: "PowerShell 7".to_string(),
            };
        }
        if is_on_path("powershell.exe") {
            return ShellSpec {
                file: "powershell.exe".to_string(),
                args: vec!["-NoLogo".to_string()],
                name: "PowerShell".to_string(),
            };
        }
        let comspec = comspec();
        if is_on_path(&comspec) {
            return ShellSpec {
                file: comspec,
                args: Vec::new(),
                name: "Command Prompt".to_string(),
            };
        }
        return ShellSpec {
            file: "cmd.exe".to_string(),
            args: Vec::new(),
            name: "Command Prompt".to_string(),
        };
    }

    let file = std::env::var("SHELL")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/bin/bash".to_string());
    let name = basename(&file);
    ShellSpec {
        file,
        args: vec!["-l".to_string()],
        name,
    }
}

fn comspec() -> String {
    std::env::var("ComSpec")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "cmd.exe".to_string())
}

fn push_profile(
    profiles: &mut Vec<TerminalProfile>,
    seen: &mut Vec<String>,
    id: &str,
    label: &str,
    shell: &str,
    args: &[&str],
) {
    let key = format!("{}|{}", shell.to_ascii_lowercase(), args.join(" "));
    if seen.iter().any(|existing| existing == &key) {
        return;
    }
    seen.push(key);
    let args_vec: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
    profiles.push(TerminalProfile {
        id: id.to_string(),
        label: label.to_string(),
        shell: shell.to_string(),
        args: if args_vec.is_empty() {
            None
        } else {
            Some(args_vec)
        },
        is_default: None,
    });
}

fn is_on_path(command: &str) -> bool {
    let path = Path::new(command);
    if path.is_absolute() || command.contains('/') || command.contains('\\') {
        return path.exists();
    }
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    for directory in std::env::split_paths(&path_var) {
        if directory.as_os_str().is_empty() {
            continue;
        }
        if directory.join(command).is_file() {
            return true;
        }
    }
    false
}

fn basename(shell: &str) -> String {
    Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or(shell)
        .to_string()
}

fn clamp_dim(value: f64, fallback: u16) -> u16 {
    if !value.is_finite() {
        return fallback;
    }
    value.floor().clamp(2.0, 2000.0) as u16
}

fn resolve_cwd(cwd: &str) -> String {
    if Path::new(cwd).is_dir() {
        return cwd.to_string();
    }
    for key in ["USERPROFILE", "HOME"] {
        if let Ok(home) = std::env::var(key) {
            if !home.is_empty() && Path::new(&home).is_dir() {
                return home;
            }
        }
    }
    cwd.to_string()
}

#[allow(clippy::too_many_arguments)]
fn start_threads(
    id: String,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    mut child: Box<dyn Child + Send + Sync>,
    read_tx: SyncSender<String>,
    read_rx: Receiver<String>,
    write_rx: Receiver<Vec<u8>>,
    channel: Channel<TerminalEvent>,
    flow: Arc<Flow>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    exit_slot: Arc<ExitSlot>,
    manager: Arc<Mutex<TerminalManager>>,
) -> Result<(), String> {
    let reader_flow = flow.clone();
    std::thread::Builder::new()
        .name("veylora-terminal-reader".to_string())
        .spawn(move || reader_loop(reader, read_tx, reader_flow))
        .map_err(|error| format!("Unable to start terminal reader: {error}"))?;

    std::thread::Builder::new()
        .name("veylora-terminal-writer".to_string())
        .spawn(move || writer_loop(writer, write_rx))
        .map_err(|error| format!("Unable to start terminal writer: {error}"))?;

    let waiter_exit = exit_slot.clone();
    std::thread::Builder::new()
        .name("veylora-terminal-wait".to_string())
        .spawn(move || {
            let code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(_) => -1,
            };
            waiter_exit.set(code);
        })
        .map_err(|error| format!("Unable to watch the terminal process: {error}"))?;

    std::thread::Builder::new()
        .name("veylora-terminal-output".to_string())
        .spawn(move || {
            flusher_loop(id, read_rx, channel, flow, killer, exit_slot, manager);
        })
        .map_err(|error| format!("Unable to start terminal output: {error}"))?;

    Ok(())
}

fn reader_loop(mut reader: Box<dyn Read + Send>, tx: SyncSender<String>, flow: Arc<Flow>) {
    let mut decoder = Utf8Stream::default();
    let mut buffer = [0u8; READ_BUFFER];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if flow.is_closed() {
                    break;
                }
                let text = decoder.decode(&buffer[..count]);
                if !text.is_empty() && tx.send(text).is_err() {
                    // Nobody drains output anymore; stop reading so the pty
                    // does not stay open behind our back.
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    let tail = decoder.finish();
    if !tail.is_empty() {
        let _ = tx.send(tail);
    }
    // Dropping tx lets the flusher know that no more output will arrive.
}

fn writer_loop(mut writer: Box<dyn Write + Send>, rx: Receiver<Vec<u8>>) {
    while let Ok(bytes) = rx.recv() {
        if writer.write_all(&bytes).is_err() {
            break;
        }
        let _ = writer.flush();
    }
}

fn flusher_loop(
    id: String,
    rx: Receiver<String>,
    channel: Channel<TerminalEvent>,
    flow: Arc<Flow>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    exit_slot: Arc<ExitSlot>,
    manager: Arc<Mutex<TerminalManager>>,
) {
    let mut batch = String::new();
    let mut channel_open = true;

    loop {
        let first = match rx.recv() {
            Ok(chunk) => chunk,
            Err(_) => break,
        };
        batch.push_str(&first);
        // Coalesce whatever is already queued so a burst of output crosses the
        // IPC boundary in a few large messages instead of many tiny ones.
        while batch.len() < BATCH_MAX {
            match rx.try_recv() {
                Ok(chunk) => batch.push_str(&chunk),
                Err(_) => break,
            }
        }
        if batch.is_empty() {
            continue;
        }
        if !flow.acquire(batch.len()) {
            break;
        }
        let bytes = batch.len();
        let data = std::mem::take(&mut batch);
        if channel.send(TerminalEvent::Data { bytes, data }).is_err() {
            // The webview went away; stop the process instead of leaving it
            // running with nowhere to send its output.
            channel_open = false;
            kill_child(&killer);
            break;
        }
    }

    // Wait for the process to finish before reporting its exit code so the
    // frontend never sees the exit before the last chunk of output.
    let code = match exit_slot.wait(EXIT_WAIT) {
        Some(code) => code,
        None => {
            kill_child(&killer);
            exit_slot.wait(EXIT_WAIT).unwrap_or(-1)
        }
    };
    if channel_open {
        let _ = channel.send(TerminalEvent::Exit { code });
    }
    flow.close();
    let mut guard = manager.lock().unwrap_or_else(|error| error.into_inner());
    guard.sessions.remove(&id);
}

fn kill_child(killer: &Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>) {
    let mut guard = killer.lock().unwrap_or_else(|error| error.into_inner());
    let _ = guard.kill();
}
