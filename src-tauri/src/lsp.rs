use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

const REQUEST_TIMEOUT_MS: u64 = 15_000;
const INITIALIZE_TIMEOUT_MS: u64 = 45_000;
const UNAVAILABLE_COOLDOWN_MS: u64 = 60_000;
const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;

const BUILTIN_LANGUAGES: &[&str] = &[
    "python", "rust", "go", "c", "cpp", "lua", "shell", "bash", "yaml", "ruby", "php", "java",
    "kotlin", "dart", "swift", "csharp", "zig", "elixir", "css", "html", "json",
];

#[derive(Clone)]
struct LanguageServerConfig {
    id: String,
    language: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    root_patterns: Vec<String>,
    initialization_options: Option<Value>,
    disabled: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LspServerStatus {
    pub id: String,
    pub language: String,
    pub command: String,
    pub root: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub features: Option<Vec<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SerializedDiagnostic {
    pub message: String,
    pub severity: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub start_line: i64,
    pub start_column: i64,
    pub end_line: i64,
    pub end_column: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticEvent {
    pub path: String,
    pub server_id: String,
    pub diagnostics: Vec<SerializedDiagnostic>,
}

#[derive(serde::Deserialize)]
pub struct LspRequestOptions {
    pub language: String,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default)]
    pub path: Option<String>,
}

fn log(message: &str) {
    eprintln!("[lsp] {message}");
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

fn config(id: &str, language: &str, command: &str, args: &[&str]) -> LanguageServerConfig {
    LanguageServerConfig {
        id: id.to_string(),
        language: language.to_string(),
        command: command.to_string(),
        args: args.iter().map(|arg| arg.to_string()).collect(),
        env: HashMap::new(),
        root_patterns: Vec::new(),
        initialization_options: None,
        disabled: false,
    }
}

/// Built-in language server recipes. Veylora starts the first one whose
/// executable exists on PATH, so Python, Go, Rust, C/C++, Lua and friends get
/// real IntelliSense with zero configuration when their server is installed.
fn builtin_configs(language: &str) -> Vec<LanguageServerConfig> {
    match language {
        "python" => vec![
            config("pyright", "python", "pyright-langserver", &["--stdio"]),
            config("basedpyright", "python", "basedpyright-langserver", &["--stdio"]),
            config("pylsp", "python", "pylsp", &[]),
            config("jedi-language-server", "python", "jedi-language-server", &[]),
        ],
        "rust" => vec![config("rust-analyzer", "rust", "rust-analyzer", &[])],
        "go" => vec![config("gopls", "go", "gopls", &[])],
        "c" => vec![config("clangd", "c", "clangd", &[])],
        "cpp" => vec![config("clangd", "cpp", "clangd", &[])],
        "lua" => vec![config("lua-language-server", "lua", "lua-language-server", &[])],
        "shell" => vec![config("bash-language-server", "shell", "bash-language-server", &["start"])],
        "bash" => vec![config("bash-language-server", "bash", "bash-language-server", &["start"])],
        "yaml" => vec![config("yaml-language-server", "yaml", "yaml-language-server", &["--stdio"])],
        "ruby" => vec![config("solargraph", "ruby", "solargraph", &["stdio"])],
        "php" => vec![
            config("intelephense", "php", "intelephense", &["--stdio"]),
            config("phpactor", "php", "phpactor", &["language-server"]),
        ],
        "java" => vec![config("jdtls", "java", "jdtls", &[])],
        "kotlin" => vec![config("kotlin-language-server", "kotlin", "kotlin-language-server", &[])],
        "dart" => vec![config("dart", "dart", "dart", &["language-server"])],
        "swift" => vec![config("sourcekit-lsp", "swift", "sourcekit-lsp", &[])],
        "csharp" => vec![config("omnisharp", "csharp", "OmniSharp", &["-lsp"])],
        "zig" => vec![config("zls", "zig", "zls", &[])],
        "elixir" => vec![config("elixir-ls", "elixir", "language_server.sh", &[])],
        "css" => vec![config("css-language-server", "css", "vscode-css-language-server", &["--stdio"])],
        "html" => vec![config("html-language-server", "html", "vscode-html-language-server", &["--stdio"])],
        "json" => vec![config("json-language-server", "json", "vscode-json-language-server", &["--stdio"])],
        _ => Vec::new(),
    }
}

fn parse_server_configs(settings: &Value) -> Vec<LanguageServerConfig> {
    let Some(servers) = settings
        .get("lsp")
        .and_then(|lsp| lsp.get("servers"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for entry in servers {
        let Some(object) = entry.as_object() else {
            continue;
        };
        let Some(id) = object.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(language) = object.get("language").and_then(Value::as_str) else {
            continue;
        };
        let Some(command) = object.get("command").and_then(Value::as_str) else {
            continue;
        };
        let args = object
            .get("args")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let env = object
            .get("env")
            .and_then(Value::as_object)
            .map(|map| {
                map.iter()
                    .filter_map(|(key, value)| {
                        value.as_str().map(|text| (key.clone(), text.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let root_patterns = object
            .get("rootPatterns")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let initialization_options = object
            .get("initializationOptions")
            .cloned()
            .filter(|value| !value.is_null());
        let disabled = object
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        result.push(LanguageServerConfig {
            id: id.to_string(),
            language: language.to_string(),
            command: command.to_string(),
            args,
            env,
            root_patterns,
            initialization_options,
            disabled,
        });
    }
    result
}

fn check_command_exists(command: &str) -> bool {
    let path = Path::new(command);
    if path.is_absolute() || command.contains('/') || command.contains('\\') {
        return path.is_file();
    }
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    #[cfg(windows)]
    {
        let extensions: Vec<String> = std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string())
            .split(';')
            .filter(|extension| !extension.is_empty())
            .map(str::to_string)
            .collect();
        for directory in std::env::split_paths(&path_var) {
            if directory.as_os_str().is_empty() {
                continue;
            }
            if directory.join(command).is_file() {
                return true;
            }
            for extension in &extensions {
                if directory
                    .join(format!("{command}{extension}"))
                    .is_file()
                {
                    return true;
                }
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        for directory in std::env::split_paths(&path_var) {
            if directory.as_os_str().is_empty() {
                continue;
            }
            let candidate = directory.join(command);
            if let Ok(metadata) = std::fs::metadata(&candidate) {
                if metadata.is_file() && metadata.permissions().mode() & 0o111 != 0 {
                    return true;
                }
            }
        }
        false
    }
}

#[cfg(windows)]
fn quote_shell_argument(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_string();
    }
    if !value
        .chars()
        .any(|character| character.is_whitespace() || matches!(character, '"' | '&' | '|' | '<' | '>' | '^'))
    {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('"', "\\\""))
}

fn build_command(program: &str, args: &[String]) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Node's `shell: true` equivalent: language servers installed through
        // npm are `.cmd` shims, so run through cmd.exe with quoted arguments.
        let mut line = String::new();
        for (index, part) in std::iter::once(program)
            .chain(args.iter().map(String::as_str))
            .enumerate()
        {
            if index > 0 {
                line.push(' ');
            }
            line.push_str(&quote_shell_argument(part));
        }
        let mut command = Command::new("cmd");
        command.raw_arg(format!("/d /s /c \"{line}\""));
        command.creation_flags(0x0800_0000);
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = Command::new(program);
        command.args(args);
        command
    }
}

/* -------------------------------------------------------------------------- */
/* URI helpers                                                                */
/* -------------------------------------------------------------------------- */

fn encode_uri_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.as_bytes() {
        let character = *byte as char;
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/' | b':');
        if keep && character.is_ascii() {
            out.push(character);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

pub(crate) fn path_to_file_uri(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if cfg!(windows) {
        let bytes = normalized.as_bytes();
        let is_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        if is_drive {
            return format!("file:///{}", encode_uri_path(&normalized));
        }
        if let Some(unc) = normalized.strip_prefix("//") {
            return format!("file://{}", encode_uri_path(unc));
        }
        if normalized.starts_with('/') {
            return format!("file://{}", encode_uri_path(&normalized));
        }
        return format!("file:///{}", encode_uri_path(&normalized));
    }
    if normalized.starts_with('/') {
        format!("file://{}", encode_uri_path(&normalized))
    } else {
        format!("file:///{}", encode_uri_path(&normalized))
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push(((high << 4) | low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    let decoded = percent_decode(path);
    if cfg!(windows) {
        if !authority.is_empty() && !authority.eq_ignore_ascii_case("localhost") {
            let unc = format!("{authority}{decoded}");
            return Some(format!("\\\\{}", unc.trim_start_matches('/').replace('/', "\\")));
        }
        let mut path_text = decoded;
        if let Some(stripped) = path_text.strip_prefix('/') {
            let bytes = stripped.as_bytes();
            if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
                path_text = stripped.to_string();
            }
        }
        return Some(path_text.replace('/', "\\"));
    }
    if !authority.is_empty() && !authority.eq_ignore_ascii_case("localhost") {
        return None;
    }
    Some(decoded)
}

pub(crate) fn basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
        .to_string()
}

/* -------------------------------------------------------------------------- */
/* JSON-RPC connection                                                        */
/* -------------------------------------------------------------------------- */

struct LspConnection {
    config: LanguageServerConfig,
    root: String,
    app: AppHandle,
    stopped: AtomicBool,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    writer: Mutex<mpsc::Sender<Vec<u8>>>,
    opened: Mutex<HashSet<String>>,
    diagnostics: Mutex<HashMap<String, Vec<SerializedDiagnostic>>>,
    capabilities: Mutex<Vec<String>>,
    child: Arc<Mutex<Option<Child>>>,
}

impl LspConnection {
    fn start(config: LanguageServerConfig, root: String, app: AppHandle) -> Option<Arc<Self>> {
        let mut command = if crate::remote::is_virtual(&root) {
            match crate::remote::lsp_command(&root, &config.command, &config.args, &config.env) {
                Some(command) => command,
                None => {
                    log(&format!(
                        "Unable to reach the remote host for {}.",
                        config.command
                    ));
                    return None;
                }
            }
        } else {
            let mut command = build_command(&config.command, &config.args);
            command.current_dir(&root).envs(&config.env);
            command
        };
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                log(&format!("Unable to start {}: {error}", config.command));
                return None;
            }
        };
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            let _ = child.kill();
            return None;
        };

        let (writer_tx, writer_rx) = mpsc::channel::<Vec<u8>>();
        let child_handle = Arc::new(Mutex::new(Some(child)));
        let connection = Arc::new(Self {
            config: config.clone(),
            root,
            app,
            stopped: AtomicBool::new(false),
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            writer: Mutex::new(writer_tx),
            opened: Mutex::new(HashSet::new()),
            diagnostics: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(Vec::new()),
            child: child_handle.clone(),
        });

        if let Err(error) = std::thread::Builder::new()
            .name("veylora-lsp-writer".to_string())
            .spawn(move || writer_loop(writer_rx, stdin))
        {
            log(&format!("Unable to start language server writer: {error}"));
            connection.stop();
            return None;
        }
        let stderr_id = config.id.clone();
        if let Err(error) = std::thread::Builder::new()
            .name("veylora-lsp-stderr".to_string())
            .spawn(move || stderr_loop(stderr, stderr_id))
        {
            log(&format!("Unable to read language server log: {error}"));
            connection.stop();
            return None;
        }
        let reader_connection = connection.clone();
        if let Err(error) = std::thread::Builder::new()
            .name("veylora-lsp-reader".to_string())
            .spawn(move || reader_loop(stdout, reader_connection))
        {
            log(&format!("Unable to read language server output: {error}"));
            connection.stop();
            return None;
        }
        let waiter_connection = connection.clone();
        if let Err(error) = std::thread::Builder::new()
            .name("veylora-lsp-wait".to_string())
            .spawn(move || wait_loop(waiter_connection, child_handle))
        {
            log(&format!("Unable to watch language server: {error}"));
            connection.stop();
            return None;
        }

        match connection.initialize() {
            Ok(()) => Some(connection),
            Err(error) => {
                log(&format!(
                    "Language server {} failed to initialize: {error}",
                    config.id
                ));
                connection.stop();
                None
            }
        }
    }

    fn is_alive(&self) -> bool {
        !self.stopped.load(Ordering::SeqCst)
    }

    fn logical_root(&self) -> String {
        if let Some((_, remote)) = crate::remote::parse_virtual(&self.root) {
            remote
        } else {
            self.root.clone()
        }
    }

    fn logical_basename(path: &str) -> String {
        path.trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or(path)
            .to_string()
    }

    fn client_path_from_uri(&self, uri: &str) -> Option<String> {
        if let Some((profile, _)) = crate::remote::parse_virtual(&self.root) {
            let remote = crate::remote::file_uri_to_remote_path(uri)?;
            Some(crate::remote::virtual_path_for(&profile, &remote))
        } else {
            uri_to_path(uri)
        }
    }

    fn outgoing_params(&self, params: Option<Value>, path: Option<&str>) -> Option<Value> {
        let params = params?;
        let Some(path) = path else {
            return Some(params);
        };
        let Some((_, remote)) = crate::remote::parse_virtual(path) else {
            return Some(params);
        };
        let uri = path_to_file_uri(&remote);
        let Some(mut object) = params.as_object().cloned() else {
            return Some(params);
        };
        if let Some(document) = object
            .get_mut("textDocument")
            .and_then(Value::as_object_mut)
        {
            if document.contains_key("uri") {
                document.insert("uri".to_string(), Value::String(uri));
            }
        }
        Some(Value::Object(object))
    }

    fn capabilities(&self) -> Vec<String> {
        self.capabilities
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    fn initialize(&self) -> Result<(), String> {
        let logical_root = self.logical_root();
        let root_uri = path_to_file_uri(&logical_root);
        let workspace_name = Self::logical_basename(&logical_root);
        let initialization_options = self
            .config
            .initialization_options
            .clone()
            .unwrap_or(Value::Null);
        let symbol_kinds = || (1..=26).collect::<Vec<i32>>();
        let params = json!({
            "processId": std::process::id(),
            "clientInfo": { "name": "Veylora", "version": env!("CARGO_PKG_VERSION") },
            "locale": "en",
            "rootPath": logical_root.as_str(),
            "rootUri": root_uri.as_str(),
            "initializationOptions": initialization_options,
            "workspaceFolders": [{ "uri": root_uri.as_str(), "name": workspace_name.as_str() }],
            "capabilities": {
                "workspace": {
                    "applyEdit": true,
                    "workspaceEdit": {
                        "documentChanges": true,
                        "resourceOperations": ["create", "rename", "delete"]
                    },
                    "configuration": true,
                    "workspaceFolders": true,
                    "symbol": { "symbolKind": { "valueSet": symbol_kinds() } }
                },
                "textDocument": {
                    "synchronization": { "dynamicRegistration": false, "didSave": true, "willSave": false },
                    "completion": {
                        "dynamicRegistration": false,
                        "contextSupport": true,
                        "completionItem": {
                            "snippetSupport": true,
                            "commitCharactersSupport": true,
                            "documentationFormat": ["markdown", "plaintext"],
                            "deprecatedSupport": true,
                            "preselectSupport": true,
                            "insertReplaceSupport": true,
                            "resolveSupport": { "properties": ["documentation", "detail", "additionalTextEdits"] }
                        }
                    },
                    "hover": { "dynamicRegistration": false, "contentFormat": ["markdown", "plaintext"] },
                    "definition": { "dynamicRegistration": false, "linkSupport": true },
                    "references": { "dynamicRegistration": false },
                    "documentSymbol": {
                        "dynamicRegistration": false,
                        "hierarchicalDocumentSymbolSupport": true,
                        "symbolKind": { "valueSet": symbol_kinds() }
                    },
                    "signatureHelp": {
                        "dynamicRegistration": false,
                        "signatureInformation": {
                            "documentationFormat": ["markdown", "plaintext"],
                            "parameterInformation": { "labelOffsetSupport": true },
                            "activeParameterSupport": true
                        }
                    },
                    "codeAction": {
                        "dynamicRegistration": false,
                        "codeActionLiteralSupport": {
                            "codeActionKind": {
                                "valueSet": ["quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source", "source.fixAll", "source.organizeImports"]
                            }
                        },
                        "isPreferredSupport": true,
                        "disabledSupport": true,
                        "dataSupport": true,
                        "resolveSupport": { "properties": ["edit"] }
                    },
                    "formatting": { "dynamicRegistration": false },
                    "rangeFormatting": { "dynamicRegistration": false },
                    "rename": { "dynamicRegistration": false, "prepareSupport": true },
                    "foldingRange": { "dynamicRegistration": false, "lineFoldingOnly": true },
                    "documentHighlight": { "dynamicRegistration": false },
                    "callHierarchy": { "dynamicRegistration": false },
                    "typeHierarchy": { "dynamicRegistration": false },
                    "inlayHint": { "dynamicRegistration": false },
                    "documentLink": { "dynamicRegistration": false, "tooltipSupport": true },
                    "publishDiagnostics": {
                        "relatedInformation": true,
                        "versionSupport": false,
                        "tagSupport": { "valueSet": [1, 2] }
                    }
                },
                "window": {
                    "workDoneProgress": true,
                    "showMessage": { "messageActionItem": { "additionalPropertiesSupport": false } }
                },
                "general": { "positionEncodings": ["utf-16"] }
            },
            "trace": "off"
        });
        let result = self.send_request("initialize", Some(params), INITIALIZE_TIMEOUT_MS)?;
        let names = capability_names(result.get("capabilities"));
        *self
            .capabilities
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = names;
        self.send_notification("initialized", Some(json!({})));
        Ok(())
    }

    fn send_request(
        &self,
        method: &str,
        params: Option<Value>,
        timeout_ms: u64,
    ) -> Result<Value, String> {
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(Value::Null);
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel::<Result<Value, String>>();
        {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            if self.stopped.load(Ordering::SeqCst) {
                return Ok(Value::Null);
            }
            pending.insert(id, sender);
        }
        let mut message = json!({ "jsonrpc": "2.0", "id": id, "method": method });
        if let Some(params) = params {
            if let Some(object) = message.as_object_mut() {
                object.insert("params".to_string(), params);
            }
        }
        self.write_message(&message);
        match receiver.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
                pending.remove(&id);
                Ok(Value::Null)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Ok(Value::Null),
        }
    }

    fn send_notification(&self, method: &str, params: Option<Value>) {
        if self.stopped.load(Ordering::SeqCst) {
            return;
        }
        let mut message = json!({ "jsonrpc": "2.0", "method": method });
        if let Some(params) = params {
            if let Some(object) = message.as_object_mut() {
                object.insert("params".to_string(), params);
            }
        }
        self.write_message(&message);
    }

    fn write_message(&self, message: &Value) {
        if self.stopped.load(Ordering::SeqCst) {
            return;
        }
        let Ok(body) = serde_json::to_vec(message) else {
            return;
        };
        let mut frame = Vec::with_capacity(body.len() + 24);
        frame.extend_from_slice(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes());
        frame.extend_from_slice(&body);
        let writer = self.writer.lock().unwrap_or_else(|error| error.into_inner());
        let _ = writer.send(frame);
    }

    fn resolve_all_pending(&self) {
        let senders: Vec<mpsc::Sender<Result<Value, String>>> = {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.drain().map(|(_, sender)| sender).collect()
        };
        for sender in senders {
            let _ = sender.send(Ok(Value::Null));
        }
    }

    fn did_open(&self, uri: &str, language_id: &str, version: &Value, text: &str) {
        {
            let mut opened = self.opened.lock().unwrap_or_else(|error| error.into_inner());
            if !opened.insert(uri.to_string()) {
                return;
            }
        }
        self.send_notification(
            "textDocument/didOpen",
            Some(json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": language_id,
                    "version": version,
                    "text": text
                }
            })),
        );
    }

    fn did_change(&self, uri: &str, version: &Value, text: &str) {
        {
            let opened = self.opened.lock().unwrap_or_else(|error| error.into_inner());
            if !opened.contains(uri) {
                return;
            }
        }
        self.send_notification(
            "textDocument/didChange",
            Some(json!({
                "textDocument": { "uri": uri, "version": version },
                "contentChanges": [{ "text": text }]
            })),
        );
    }

    fn did_save(&self, uri: &str, text: &str) {
        {
            let opened = self.opened.lock().unwrap_or_else(|error| error.into_inner());
            if !opened.contains(uri) {
                return;
            }
        }
        self.send_notification(
            "textDocument/didSave",
            Some(json!({ "textDocument": { "uri": uri }, "text": text })),
        );
    }

    fn did_close(&self, uri: &str) {
        {
            let mut opened = self.opened.lock().unwrap_or_else(|error| error.into_inner());
            if !opened.remove(uri) {
                return;
            }
        }
        self.send_notification(
            "textDocument/didClose",
            Some(json!({ "textDocument": { "uri": uri } })),
        );
        if let Some(target) = self.client_path_from_uri(uri) {
            {
                let mut diagnostics = self
                    .diagnostics
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                diagnostics.remove(&target);
            }
            self.emit_diagnostics(LspDiagnosticEvent {
                path: target,
                server_id: self.config.id.clone(),
                diagnostics: Vec::new(),
            });
        }
    }

    fn stop(&self) {
        if self.stopped.load(Ordering::SeqCst) {
            return;
        }
        let shutdown_id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.write_message(&json!({
            "jsonrpc": "2.0",
            "id": shutdown_id,
            "method": "shutdown",
            "params": null
        }));
        self.write_message(&json!({ "jsonrpc": "2.0", "method": "exit", "params": null }));
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        self.resolve_all_pending();
        let child = self.child.clone();
        let _ = std::thread::Builder::new()
            .name("veylora-lsp-kill".to_string())
            .spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                let mut guard = child.lock().unwrap_or_else(|error| error.into_inner());
                if let Some(process) = guard.as_mut() {
                    let _ = process.kill();
                }
            });
    }

    fn handle_message(&self, message: Value) {
        let id = message.get("id").cloned();
        let method = message.get("method").and_then(Value::as_str).map(str::to_string);
        match (id, method) {
            (Some(id), Some(method)) => {
                let params = message.get("params").cloned();
                self.handle_server_request(id, &method, params.as_ref());
            }
            (None, Some(method)) => {
                let params = message.get("params").cloned();
                self.handle_notification(&method, params.as_ref());
            }
            (Some(id), None) => {
                let error = message.get("error").cloned();
                let result = message.get("result").cloned();
                self.handle_response(&id, error.as_ref(), result);
            }
            (None, None) => {}
        }
    }

    fn handle_server_request(&self, id: Value, method: &str, params: Option<&Value>) {
        let result = match method {
            "workspace/configuration" => {
                let count = params
                    .and_then(|params| params.get("items"))
                    .and_then(Value::as_array)
                    .map(|items| items.len())
                    .unwrap_or(0);
                Value::Array(vec![Value::Null; count])
            }
            "workspace/workspaceFolders" => {
                let logical_root = self.logical_root();
                let root_uri = path_to_file_uri(&logical_root);
                let name = Self::logical_basename(&logical_root);
                json!([{ "uri": root_uri, "name": name }])
            }
            _ => Value::Null,
        };
        self.write_message(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn handle_notification(&self, method: &str, params: Option<&Value>) {
        if method != "textDocument/publishDiagnostics" {
            return;
        }
        let Some(params) = params else {
            return;
        };
        let Some(uri) = params.get("uri").and_then(Value::as_str) else {
            return;
        };
        let Some(target) = self.client_path_from_uri(uri) else {
            return;
        };
        let mut diagnostics = Vec::new();
        if let Some(items) = params.get("diagnostics").and_then(Value::as_array) {
            for item in items {
                let range = item.get("range");
                let start = range.and_then(|value| value.get("start"));
                let end = range.and_then(|value| value.get("end"));
                let start_line = number_or(start.and_then(|value| value.get("line")), 0);
                let start_column = number_or(start.and_then(|value| value.get("character")), 0);
                let end_line = number_or(end.and_then(|value| value.get("line")), start_line);
                let end_column = number_or(end.and_then(|value| value.get("character")), start_column);
                let raw_severity = number_or(item.get("severity"), 1);
                let severity = (raw_severity - 1).clamp(0, 3);
                let message = item
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let source = item
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or(&self.config.id)
                    .to_string();
                let code = match item.get("code") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(text)) => Some(text.clone()),
                    Some(Value::Number(number)) => Some(number.to_string()),
                    Some(Value::Bool(flag)) => Some(flag.to_string()),
                    Some(other) => Some(other.to_string()),
                };
                diagnostics.push(SerializedDiagnostic {
                    message,
                    severity,
                    source: Some(source),
                    code,
                    start_line,
                    start_column,
                    end_line,
                    end_column,
                });
            }
        }
        {
            let mut stored = self
                .diagnostics
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            stored.insert(target.clone(), diagnostics.clone());
        }
        self.emit_diagnostics(LspDiagnosticEvent {
            path: target,
            server_id: self.config.id.clone(),
            diagnostics,
        });
    }

    fn handle_response(&self, id: &Value, error: Option<&Value>, result: Option<Value>) {
        let Some(id_number) = json_id_to_u64(id) else {
            return;
        };
        let sender = {
            let mut pending = self.pending.lock().unwrap_or_else(|error| error.into_inner());
            pending.remove(&id_number)
        };
        let Some(sender) = sender else {
            return;
        };
        let has_error = error.map(|value| !value.is_null()).unwrap_or(false);
        if has_error {
            let message = error
                .and_then(|value| value.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Language server error")
                .to_string();
            let _ = sender.send(Err(message));
        } else {
            let _ = sender.send(Ok(result.unwrap_or(Value::Null)));
        }
    }

    fn emit_diagnostics(&self, event: LspDiagnosticEvent) {
        let _ = self.app.emit("lsp:diagnostics", &event);
    }
}

fn writer_loop(rx: mpsc::Receiver<Vec<u8>>, mut stdin: ChildStdin) {
    while let Ok(frame) = rx.recv() {
        if stdin.write_all(&frame).is_err() {
            break;
        }
        let _ = stdin.flush();
    }
}

fn stderr_loop(mut stderr: ChildStderr, config_id: String) {
    let mut buffer = [0u8; 4096];
    loop {
        match stderr.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                let text = String::from_utf8_lossy(&buffer[..count]);
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    let truncated: String = trimmed.chars().take(400).collect();
                    log(&format!("[{config_id}] {truncated}"));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn reader_loop(stdout: ChildStdout, connection: Arc<LspConnection>) {
    let mut reader = BufReader::new(stdout);
    loop {
        let mut content_length: Option<usize> = None;
        loop {
            let mut line = Vec::new();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => return,
                Ok(_) => {}
                Err(_) => return,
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
        let Some(length) = content_length else {
            continue;
        };
        if length > MAX_MESSAGE_BYTES {
            return;
        }
        let mut body = vec![0u8; length];
        if reader.read_exact(&mut body).is_err() {
            return;
        }
        let Ok(message) = serde_json::from_slice::<Value>(&body) else {
            continue;
        };
        connection.handle_message(message);
    }
}

fn wait_loop(connection: Arc<LspConnection>, child: Arc<Mutex<Option<Child>>>) {
    loop {
        std::thread::sleep(Duration::from_millis(50));
        let exit = {
            let mut guard = child.lock().unwrap_or_else(|error| error.into_inner());
            match guard.as_mut() {
                Some(process) => match process.try_wait() {
                    Ok(Some(status)) => Some(status.code()),
                    Ok(None) => None,
                    Err(_) => Some(None),
                },
                None => Some(None),
            }
        };
        let Some(code) = exit else {
            continue;
        };
        if !connection.stopped.load(Ordering::SeqCst) {
            let code_text = match code {
                Some(code) => code.to_string(),
                None => "unknown".to_string(),
            };
            log(&format!(
                "[{}] exited with code {code_text}",
                connection.config.id
            ));
            if !connection.stopped.swap(true, Ordering::SeqCst) {
                connection.resolve_all_pending();
            }
        }
        break;
    }
}

fn number_or(value: Option<&Value>, fallback: i64) -> i64 {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|value| value as i64))
            .unwrap_or(fallback),
        _ => fallback,
    }
}

fn json_id_to_u64(id: &Value) -> Option<u64> {
    match id {
        Value::Number(number) => number
            .as_u64()
            .or_else(|| number.as_i64().and_then(|value| u64::try_from(value).ok())),
        Value::String(text) => text.parse::<u64>().ok(),
        _ => None,
    }
}

fn capability_names(capabilities: Option<&Value>) -> Vec<String> {
    fn walk(
        map: &serde_json::Map<String, Value>,
        prefix: &str,
        depth: usize,
        out: &mut Vec<String>,
    ) {
        if depth > 2 {
            return;
        }
        for (key, child) in map {
            let name = if prefix.is_empty() {
                key.clone()
            } else {
                format!("{prefix}/{key}")
            };
            match child {
                Value::Object(inner) => walk(inner, &name, depth + 1, out),
                _ => out.push(name),
            }
        }
    }
    let Some(Value::Object(map)) = capabilities else {
        return Vec::new();
    };
    let mut names = Vec::new();
    walk(map, "", 0, &mut names);
    names.truncate(80);
    names
}

/* -------------------------------------------------------------------------- */
/* Service                                                                    */
/* -------------------------------------------------------------------------- */

struct StartGate {
    result: Mutex<Option<Option<Arc<LspConnection>>>>,
    cond: Condvar,
}

impl StartGate {
    fn new() -> Self {
        Self {
            result: Mutex::new(None),
            cond: Condvar::new(),
        }
    }

    fn finish(&self, connection: Option<Arc<LspConnection>>) {
        let mut slot = self.result.lock().unwrap_or_else(|error| error.into_inner());
        *slot = Some(connection);
        self.cond.notify_all();
    }

    fn wait(&self) -> Option<Arc<LspConnection>> {
        let mut slot = self.result.lock().unwrap_or_else(|error| error.into_inner());
        loop {
            if let Some(connection) = slot.as_ref() {
                return connection.clone();
            }
            slot = self
                .cond
                .wait(slot)
                .unwrap_or_else(|error| error.into_inner());
        }
    }
}

struct ServiceState {
    connections: HashMap<String, Arc<LspConnection>>,
    starting: HashMap<String, Arc<StartGate>>,
    unavailable: HashMap<String, Instant>,
    statuses: Vec<LspServerStatus>,
    command_cache: HashMap<String, bool>,
    generation: u64,
}

pub struct LspService {
    app: AppHandle,
    state: Mutex<ServiceState>,
}

impl LspService {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            state: Mutex::new(ServiceState {
                connections: HashMap::new(),
                starting: HashMap::new(),
                unavailable: HashMap::new(),
                statuses: Vec::new(),
                command_cache: HashMap::new(),
                generation: 0,
            }),
        }
    }

    pub fn languages(&self, settings: &Value) -> Vec<String> {
        let mut languages: BTreeSet<String> = BUILTIN_LANGUAGES
            .iter()
            .map(|language| language.to_string())
            .collect();
        for server in parse_server_configs(settings) {
            if !server.language.is_empty() {
                languages.insert(server.language);
            }
        }
        languages.into_iter().collect()
    }

    pub fn ensure(
        &self,
        language: &str,
        file_path: Option<&str>,
        settings: &Value,
        workspace_root: Option<&str>,
    ) -> bool {
        self.connection(language, file_path, settings, workspace_root)
            .is_some()
    }

    pub fn request(
        &self,
        options: &LspRequestOptions,
        settings: &Value,
        workspace_root: Option<&str>,
    ) -> Result<Value, String> {
        let Some(connection) = self.connection(
            &options.language,
            options.path.as_deref(),
            settings,
            workspace_root,
        ) else {
            return Ok(Value::Null);
        };
        connection.send_request(
            &options.method,
            connection.outgoing_params(options.params.clone(), options.path.as_deref()),
            REQUEST_TIMEOUT_MS,
        )
    }

    pub fn notify(
        &self,
        options: &LspRequestOptions,
        settings: &Value,
        workspace_root: Option<&str>,
    ) {
        let Some(connection) = self.connection(
            &options.language,
            options.path.as_deref(),
            settings,
            workspace_root,
        ) else {
            return;
        };
        let params = connection
            .outgoing_params(options.params.clone(), options.path.as_deref())
            .unwrap_or(Value::Null);
        let document = params.get("textDocument");
        let uri = document
            .and_then(|document| document.get("uri"))
            .and_then(Value::as_str);
        match options.method.as_str() {
            "textDocument/didOpen" => {
                let Some(uri) = uri else {
                    return;
                };
                let language_id = document
                    .and_then(|document| document.get("languageId"))
                    .and_then(Value::as_str)
                    .unwrap_or(&options.language);
                let version = document
                    .and_then(|document| document.get("version"))
                    .cloned()
                    .unwrap_or_else(|| json!(1));
                let text = document
                    .and_then(|document| document.get("text"))
                    .and_then(Value::as_str)
                    .or_else(|| params.get("text").and_then(Value::as_str))
                    .unwrap_or("");
                connection.did_open(uri, language_id, &version, text);
            }
            "textDocument/didChange" => {
                let Some(uri) = uri else {
                    return;
                };
                let version = document
                    .and_then(|document| document.get("version"))
                    .cloned()
                    .unwrap_or_else(|| json!(1));
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        document
                            .and_then(|document| document.get("text"))
                            .and_then(Value::as_str)
                    })
                    .unwrap_or("");
                connection.did_change(uri, &version, text);
            }
            "textDocument/didSave" => {
                let Some(uri) = uri else {
                    return;
                };
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        document
                            .and_then(|document| document.get("text"))
                            .and_then(Value::as_str)
                    })
                    .unwrap_or("");
                connection.did_save(uri, text);
            }
            "textDocument/didClose" => {
                let Some(uri) = uri else {
                    return;
                };
                connection.did_close(uri);
            }
            _ => connection.send_notification(&options.method, Some(params.clone())),
        }
    }

    pub fn status(&self) -> Vec<LspServerStatus> {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.statuses.clone()
    }

    pub fn restart(
        &self,
        language: &str,
        settings: &Value,
        workspace_root: Option<&str>,
    ) -> bool {
        let existing = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            let existing = state.connections.remove(language);
            state.unavailable.remove(language);
            state.statuses.retain(|status| status.language != language);
            existing
        };
        if let Some(connection) = existing {
            connection.stop();
        }
        self.ensure(language, None, settings, workspace_root)
    }

    pub fn reset(&self) {
        let (connections, gates) = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.generation = state.generation.wrapping_add(1);
            let connections: Vec<Arc<LspConnection>> =
                state.connections.drain().map(|(_, value)| value).collect();
            let gates: Vec<Arc<StartGate>> =
                state.starting.drain().map(|(_, value)| value).collect();
            state.unavailable.clear();
            state.statuses.clear();
            (connections, gates)
        };
        for connection in connections {
            connection.stop();
        }
        for gate in gates {
            gate.finish(None);
        }
    }

    fn connection(
        &self,
        language: &str,
        file_path: Option<&str>,
        settings: &Value,
        workspace_root: Option<&str>,
    ) -> Option<Arc<LspConnection>> {
        let mut wait_gate: Option<Arc<StartGate>> = None;
        let mut start: Option<(Arc<StartGate>, u64)> = None;
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(existing) = state.connections.get(language) {
                if existing.is_alive() {
                    return Some(existing.clone());
                }
            }
            if let Some(failed_at) = state.unavailable.get(language) {
                if failed_at.elapsed() < Duration::from_millis(UNAVAILABLE_COOLDOWN_MS) {
                    return None;
                }
            }
            if let Some(gate) = state.starting.get(language).cloned() {
                wait_gate = Some(gate);
            } else {
                let gate = Arc::new(StartGate::new());
                state.starting.insert(language.to_string(), gate.clone());
                start = Some((gate, state.generation));
            }
        }
        if let Some(gate) = wait_gate {
            return gate.wait();
        }
        let (gate, generation) = start?;

        let connection =
            self.start_connection(language, file_path, settings, workspace_root, generation);
        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(current) = state.starting.get(language) {
                if Arc::ptr_eq(current, &gate) {
                    state.starting.remove(language);
                }
            }
        }
        gate.finish(connection.clone());
        connection
    }

    fn start_connection(
        &self,
        language: &str,
        file_path: Option<&str>,
        settings: &Value,
        workspace_root: Option<&str>,
        generation: u64,
    ) -> Option<Arc<LspConnection>> {
        let remote_workspace = workspace_root.map(crate::remote::is_virtual).unwrap_or(false);
        let configs: Vec<LanguageServerConfig> = self
            .configs_for(language, settings)
            .into_iter()
            .filter(|config| remote_workspace || self.command_exists(&config.command))
            .collect();
        let default_root = workspace_root
            .map(str::to_string)
            .or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|path| path.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| ".".to_string());
        if configs.is_empty() {
            {
                let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
                if state.generation == generation {
                    state.unavailable.insert(language.to_string(), Instant::now());
                }
            }
            log(&format!("No language server found for \"{language}\"."));
            self.publish_status(
                generation,
                language,
                LspServerStatus {
                    id: format!("{language}:none"),
                    language: language.to_string(),
                    command: String::new(),
                    root: default_root,
                    state: "stopped".to_string(),
                    message: Some("No language server installed".to_string()),
                    features: None,
                },
            );
            return None;
        }

        let root = resolve_root(&configs[0], file_path, workspace_root);
        for config in &configs {
            self.publish_status(
                generation,
                language,
                LspServerStatus {
                    id: config.id.clone(),
                    language: language.to_string(),
                    command: config.command.clone(),
                    root: root.clone(),
                    state: "starting".to_string(),
                    message: None,
                    features: None,
                },
            );
            let Some(connection) =
                LspConnection::start(config.clone(), root.clone(), self.app.clone())
            else {
                continue;
            };
            let inserted = {
                let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
                if state.generation != generation {
                    false
                } else {
                    state
                        .connections
                        .insert(language.to_string(), connection.clone());
                    state.unavailable.remove(language);
                    true
                }
            };
            if !inserted {
                connection.stop();
                return None;
            }
            log(&format!(
                "Language server {} is ready for {language}.",
                config.id
            ));
            self.publish_status(
                generation,
                language,
                LspServerStatus {
                    id: config.id.clone(),
                    language: language.to_string(),
                    command: config.command.clone(),
                    root: root.clone(),
                    state: "ready".to_string(),
                    message: None,
                    features: Some(connection.capabilities()),
                },
            );
            return Some(connection);
        }

        {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if state.generation == generation {
                state.unavailable.insert(language.to_string(), Instant::now());
            }
        }
        self.publish_status(
            generation,
            language,
            LspServerStatus {
                id: format!("{language}:failed"),
                language: language.to_string(),
                command: configs[0].command.clone(),
                root,
                state: "error".to_string(),
                message: Some("Language server failed to start".to_string()),
                features: None,
            },
        );
        None
    }

    fn configs_for(&self, language: &str, settings: &Value) -> Vec<LanguageServerConfig> {
        let enabled = settings
            .get("lsp")
            .and_then(|lsp| lsp.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let mut configs: Vec<LanguageServerConfig> = parse_server_configs(settings)
            .into_iter()
            .filter(|server| {
                server.language == language && !server.disabled && !server.command.is_empty()
            })
            .collect();
        if enabled {
            configs.extend(builtin_configs(language));
        }
        configs
    }

    fn command_exists(&self, command: &str) -> bool {
        {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(cached) = state.command_cache.get(command) {
                return *cached;
            }
        }
        let exists = check_command_exists(command);
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.command_cache.insert(command.to_string(), exists);
        exists
    }

    fn publish_status(&self, generation: u64, language: &str, status: LspServerStatus) {
        let payload = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if state.generation != generation {
                return;
            }
            if let Some(existing) = state
                .statuses
                .iter_mut()
                .find(|entry| entry.language == language)
            {
                *existing = status;
            } else {
                state.statuses.push(status);
            }
            state.statuses.clone()
        };
        let _ = self.app.emit("lsp:status", &payload);
    }
}

fn resolve_root(
    config: &LanguageServerConfig,
    file_path: Option<&str>,
    workspace_root: Option<&str>,
) -> String {
    if let Some(workspace) = workspace_root {
        if crate::remote::is_virtual(workspace) {
            return workspace.to_string();
        }
        if !config.root_patterns.is_empty() {
            let workspace_path = Path::new(workspace);
            let mut current = match file_path {
                Some(path) => Path::new(path)
                    .parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| workspace_path.to_path_buf()),
                None => workspace_path.to_path_buf(),
            };
            loop {
                if !current.starts_with(workspace_path) {
                    break;
                }
                for pattern in &config.root_patterns {
                    if current.join(pattern).exists() {
                        return current.to_string_lossy().to_string();
                    }
                }
                let Some(parent) = current.parent() else {
                    break;
                };
                if parent == current.as_path() {
                    break;
                }
                current = parent.to_path_buf();
            }
        }
        return workspace.to_string();
    }
    match file_path {
        Some(path) => Path::new(path)
            .parent()
            .map(|parent| parent.to_string_lossy().to_string())
            .filter(|parent| !parent.is_empty())
            .unwrap_or_else(|| path.to_string()),
        None => std::env::current_dir()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".to_string()),
    }
}
