use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Map, Value};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const OPEN_VSX: &str = "https://open-vsx.org";
const SEARCH_TTL: Duration = Duration::from_secs(5 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Clone)]
struct InstalledExtension {
    id: String,
    display_name: String,
    description: String,
    version: String,
    publisher: String,
    extension_path: String,
    main: Option<String>,
    activation_events: Vec<String>,
    contributes: Value,
    dir: PathBuf,
    manifest: Value,
    installed_at: u64,
    enabled: bool,
}

struct Store {
    initialized: bool,
    installed: HashMap<String, InstalledExtension>,
    disabled: HashSet<String>,
}

struct SidecarHandle {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
    last_settings: Value,
    last_root: Option<String>,
}

/// Extension management (Open VSX installs, `.vsix` packages, manifests and
/// contributions) plus the Node sidecar that runs the VS Code extension host.
///
/// The sidecar is started lazily: it only runs while extensions are enabled
/// and at least one installed extension has a `main` entry point. When no
/// extension can run, or extensions are turned off in settings, no Node process
/// is spawned at all.
pub struct ExtensionsService {
    app: AppHandle,
    user_data: PathBuf,
    root_dir: PathBuf,
    state_file: PathBuf,
    store: Mutex<Store>,
    search_cache: Mutex<HashMap<String, (Instant, Vec<Value>)>>,
    sidecar: Mutex<Option<SidecarHandle>>,
}

impl ExtensionsService {
    pub fn new(app: AppHandle, user_data: &Path) -> Self {
        Self {
            app,
            user_data: user_data.to_path_buf(),
            root_dir: user_data.join("extensions"),
            state_file: user_data.join("extensions-state.json"),
            store: Mutex::new(Store {
                initialized: false,
                installed: HashMap::new(),
                disabled: HashSet::new(),
            }),
            search_cache: Mutex::new(HashMap::new()),
            sidecar: Mutex::new(None),
        }
    }

    /* ------------------------------------------------------------------ */
    /* Extension store                                                      */
    /* ------------------------------------------------------------------ */

    fn ensure_initialized(&self) -> Result<(), String> {
        let mut store = lock(&self.store);
        if store.initialized {
            return Ok(());
        }
        let _ = fs::create_dir_all(&self.root_dir);
        let disabled = fs::read_to_string(&self.state_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|value| value.get("disabled").cloned())
            .and_then(|list| {
                list.as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<HashSet<String>>()
                })
            })
            .unwrap_or_default();
        store.disabled = disabled;
        scan_extensions(&self.root_dir, &mut store);
        store.initialized = true;
        Ok(())
    }

    fn persist_state(&self, disabled: &HashSet<String>) -> Result<(), String> {
        if let Some(parent) = self.state_file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut list: Vec<&String> = disabled.iter().collect();
        list.sort();
        let text = serde_json::to_string_pretty(&json!({ "disabled": list }))
            .map_err(|error| error.to_string())?;
        fs::write(&self.state_file, text).map_err(|error| error.to_string())
    }

    pub fn list(&self) -> Result<Vec<Value>, String> {
        self.ensure_initialized()?;
        let installed: Vec<InstalledExtension> = {
            let store = lock(&self.store);
            store.installed.values().cloned().collect()
        };
        let mut sorted = installed;
        sorted.sort_by(|left, right| {
            left.display_name
                .to_lowercase()
                .cmp(&right.display_name.to_lowercase())
        });
        let mut result = builtin_extensions();
        for extension in &sorted {
            result.push(to_info(extension));
        }
        Ok(result)
    }

    pub fn contributions(&self) -> Result<Value, String> {
        self.ensure_initialized()?;
        let extensions: Vec<InstalledExtension> = {
            let store = lock(&self.store);
            store
                .installed
                .values()
                .filter(|extension| extension.enabled)
                .cloned()
                .collect()
        };
        let mut commands: Vec<Value> = Vec::new();
        let mut languages: Vec<Value> = Vec::new();
        let mut themes: Vec<Value> = Vec::new();
        let mut snippets: Vec<Value> = Vec::new();
        let mut grammars: Vec<Value> = Vec::new();
        let mut keybindings: Vec<Value> = Vec::new();
        let mut configuration = Map::new();
        let mut views: Vec<Value> = Vec::new();
        let mut view_containers: Vec<Value> = Vec::new();
        let mut menus: Vec<Value> = Vec::new();

        for extension in &extensions {
            let contributes = &extension.contributes;

            if let Some(containers) = contributes.get("viewsContainers").and_then(Value::as_object) {
                for list in containers.values() {
                    let Some(list) = list.as_array() else { continue };
                    for raw in list {
                        let Some(id) = raw.get("id").and_then(Value::as_str) else { continue };
                        let Some(title) = raw.get("title").and_then(Value::as_str) else {
                            continue;
                        };
                        let icon_value = raw.get("icon").and_then(Value::as_str).unwrap_or("");
                        let is_image = is_image_icon(icon_value);
                        let mut item = Map::new();
                        item.insert("id".into(), json!(id));
                        item.insert("title".into(), json!(title));
                        item.insert(
                            "icon".into(),
                            json!(if is_image || icon_value.is_empty() {
                                "codicon-extensions"
                            } else {
                                icon_value
                            }),
                        );
                        if is_image {
                            if let Some(url) = self.extension_icon_url(&extension.id, icon_value) {
                                item.insert("iconUrl".into(), json!(url));
                            }
                        }
                        item.insert("extensionId".into(), json!(extension.id));
                        view_containers.push(Value::Object(item));
                    }
                }
            }

            if let Some(view_map) = contributes.get("views").and_then(Value::as_object) {
                for (container_id, list) in view_map {
                    let Some(list) = list.as_array() else { continue };
                    for raw in list {
                        let Some(id) = raw.get("id").and_then(Value::as_str) else {
                            continue;
                        };
                        let icon_value = raw.get("icon").and_then(Value::as_str).unwrap_or("");
                        let is_image = is_image_icon(icon_value);
                        let mut item = Map::new();
                        item.insert("id".into(), json!(id));
                        item.insert(
                            "name".into(),
                            json!(raw.get("name").and_then(Value::as_str).unwrap_or(id)),
                        );
                        item.insert("containerId".into(), json!(container_id));
                        if !is_image && !icon_value.is_empty() {
                            item.insert("icon".into(), json!(icon_value));
                        }
                        if is_image {
                            if let Some(url) = self.extension_icon_url(&extension.id, icon_value) {
                                item.insert("iconUrl".into(), json!(url));
                            }
                        }
                        if let Some(when) = raw.get("when").and_then(Value::as_str) {
                            item.insert("when".into(), json!(when));
                        }
                        let is_webview = raw.get("type").and_then(Value::as_str) == Some("webview")
                            || raw.get("webview").and_then(Value::as_bool) == Some(true);
                        item.insert(
                            "type".into(),
                            json!(if is_webview { "webview" } else { "tree" }),
                        );
                        item.insert("extensionId".into(), json!(extension.id));
                        views.push(Value::Object(item));
                    }
                }
            }

            if let Some(menu_map) = contributes.get("menus").and_then(Value::as_object) {
                for (location, list) in menu_map {
                    let Some(list) = list.as_array() else { continue };
                    for raw in list {
                        let Some(command) = raw.get("command").and_then(Value::as_str) else {
                            continue;
                        };
                        let mut item = Map::new();
                        item.insert("location".into(), json!(location));
                        item.insert("command".into(), json!(command));
                        if let Some(group) = raw.get("group").and_then(Value::as_str) {
                            item.insert("group".into(), json!(group));
                        }
                        if let Some(when) = raw.get("when").and_then(Value::as_str) {
                            item.insert("when".into(), json!(when));
                        }
                        item.insert("extensionId".into(), json!(extension.id));
                        menus.push(Value::Object(item));
                    }
                }
            }

            if let Some(list) = contributes.get("commands").and_then(Value::as_array) {
                for command in list {
                    let Some(id) = command.get("command").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(title) = command.get("title").and_then(Value::as_str) else {
                        continue;
                    };
                    let mut item = Map::new();
                    item.insert("command".into(), json!(id));
                    item.insert("title".into(), json!(title));
                    item.insert(
                        "category".into(),
                        json!(command
                            .get("category")
                            .and_then(Value::as_str)
                            .unwrap_or(&extension.display_name)),
                    );
                    if let Some(icon) = command.get("icon").and_then(Value::as_str) {
                        item.insert("icon".into(), json!(icon));
                    }
                    commands.push(Value::Object(item));
                }
            }

            if let Some(list) = contributes.get("languages").and_then(Value::as_array) {
                for language in list {
                    let Some(id) = language.get("id").and_then(Value::as_str) else {
                        continue;
                    };
                    let mut item = Map::new();
                    item.insert("id".into(), json!(id));
                    if let Some(values) = array_of_strings(language.get("aliases")) {
                        item.insert("aliases".into(), json!(values));
                    }
                    if let Some(values) = array_of_strings(language.get("extensions")) {
                        item.insert("extensions".into(), json!(values));
                    }
                    if let Some(values) = array_of_strings(language.get("filenames")) {
                        item.insert("filenames".into(), json!(values));
                    }
                    if let Some(configuration) = language.get("configuration").and_then(Value::as_str)
                    {
                        let path = Path::new(&extension.extension_path).join(configuration);
                        if let Some(config) = read_jsonc_file(&path) {
                            item.insert("configuration".into(), config);
                        }
                    }
                    languages.push(Value::Object(item));
                }
            }

            if let Some(list) = contributes.get("grammars").and_then(Value::as_array) {
                for grammar in list {
                    let Some(path) = grammar.get("path").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(scope_name) = grammar.get("scopeName").and_then(Value::as_str) else {
                        continue;
                    };
                    if has_url_scheme(path) {
                        continue;
                    }
                    let Some(data) = read_jsonc_file(&Path::new(&extension.extension_path).join(path))
                    else {
                        continue;
                    };
                    let Some(record) = data.as_object() else { continue };
                    let mut item = Map::new();
                    if let Some(language) = grammar.get("language").and_then(Value::as_str) {
                        item.insert("language".into(), json!(language));
                    }
                    let resolved_scope = record
                        .get("scopeName")
                        .and_then(Value::as_str)
                        .filter(|value| !value.is_empty())
                        .unwrap_or(scope_name);
                    item.insert("scopeName".into(), json!(resolved_scope));
                    item.insert("grammar".into(), data.clone());
                    if let Some(embedded) = grammar.get("embeddedLanguages").and_then(Value::as_object)
                    {
                        item.insert("embeddedLanguages".into(), Value::Object(embedded.clone()));
                    }
                    if let Some(values) = grammar.get("injectTo").and_then(Value::as_array) {
                        let inject: Vec<Value> = values
                            .iter()
                            .filter(|value| value.is_string())
                            .cloned()
                            .collect();
                        item.insert("injectTo".into(), Value::Array(inject));
                    }
                    item.insert("extensionId".into(), json!(extension.id));
                    grammars.push(Value::Object(item));
                }
            }

            if let Some(list) = contributes.get("themes").and_then(Value::as_array) {
                for theme in list {
                    let Some(path) = theme.get("path").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(data) = read_jsonc_file(&Path::new(&extension.extension_path).join(path))
                    else {
                        continue;
                    };
                    let file_stem = Path::new(path)
                        .file_stem()
                        .and_then(|value| value.to_str())
                        .unwrap_or(path);
                    let label = theme
                        .get("label")
                        .and_then(Value::as_str)
                        .unwrap_or(file_stem);
                    let colors = data
                        .get("colors")
                        .and_then(Value::as_object)
                        .cloned()
                        .map(Value::Object)
                        .unwrap_or_else(|| json!({}));
                    let token_colors = data
                        .get("tokenColors")
                        .and_then(Value::as_array)
                        .cloned()
                        .map(Value::Array)
                        .unwrap_or_else(|| json!([]));
                    let mut item = Map::new();
                    item.insert("id".into(), json!(format!("{}/{}", extension.id, label)));
                    item.insert("label".into(), json!(label));
                    item.insert(
                        "uiTheme".into(),
                        json!(theme.get("uiTheme").and_then(Value::as_str).unwrap_or("vs-dark")),
                    );
                    item.insert("extensionId".into(), json!(extension.id));
                    item.insert("colors".into(), colors);
                    item.insert("tokenColors".into(), token_colors);
                    themes.push(Value::Object(item));
                }
            }

            if let Some(list) = contributes.get("snippets").and_then(Value::as_array) {
                for snippet in list {
                    let Some(path) = snippet.get("path").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(data) = read_jsonc_file(&Path::new(&extension.extension_path).join(path))
                    else {
                        continue;
                    };
                    if !data.is_object() {
                        continue;
                    }
                    let language = snippet.get("language").and_then(Value::as_str);
                    let mut groups: Vec<(String, Value)> = Vec::new();
                    if let Some(language) = language {
                        groups.push((language.to_string(), data.clone()));
                    } else if let Some(map) = data.as_object() {
                        for (key, value) in map {
                            groups.push((key.clone(), value.clone()));
                        }
                    }
                    for (group_language, group_data) in groups {
                        let parsed = normalize_snippets(&group_data);
                        if parsed.is_empty() {
                            continue;
                        }
                        let mut item = Map::new();
                        item.insert("language".into(), json!(group_language));
                        if let Some(name) = snippet.get("name").and_then(Value::as_str) {
                            item.insert("name".into(), json!(name));
                        }
                        item.insert("extensionId".into(), json!(extension.id));
                        item.insert("snippets".into(), Value::Object(parsed));
                        snippets.push(Value::Object(item));
                    }
                }
            }

            if let Some(list) = contributes.get("keybindings").and_then(Value::as_array) {
                for keybinding in list {
                    let Some(command) = keybinding.get("command").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(key) = keybinding.get("key").and_then(Value::as_str) else {
                        continue;
                    };
                    let mut item = Map::new();
                    item.insert("command".into(), json!(command));
                    item.insert("key".into(), json!(key));
                    if let Some(mac) = keybinding.get("mac").and_then(Value::as_str) {
                        item.insert("mac".into(), json!(mac));
                    }
                    if let Some(when) = keybinding.get("when").and_then(Value::as_str) {
                        item.insert("when".into(), json!(when));
                    }
                    item.insert("extensionId".into(), json!(extension.id));
                    keybindings.push(Value::Object(item));
                }
            }

            if let Some(configuration_value) = contributes.get("configuration") {
                collect_configuration(configuration_value, &mut configuration);
            }
        }

        Ok(json!({
            "commands": commands,
            "languages": languages,
            "themes": themes,
            "snippets": snippets,
            "grammars": grammars,
            "keybindings": keybindings,
            "configuration": Value::Object(configuration),
            "views": views,
            "viewContainers": view_containers,
            "menus": menus,
        }))
    }

    fn extension_icon_url(&self, extension_id: &str, icon_value: &str) -> Option<String> {
        let extension_root = {
            let store = lock(&self.store);
            store
                .installed
                .get(extension_id)
                .map(|extension| extension.extension_path.clone())
        }?;
        let root = PathBuf::from(&extension_root);
        let target = root.join(icon_value);
        if !is_inside(&root, &target) {
            return None;
        }
        let bytes = fs::read(&target).ok()?;
        let mime = mime_for_icon(&target);
        Some(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    }

    /* ------------------------------------------------------------------ */
    /* Open VSX marketplace                                                 */
    /* ------------------------------------------------------------------ */

    pub fn search(&self, query: &str) -> Result<Vec<Value>, String> {
        self.ensure_initialized()?;
        let key = query.trim().to_lowercase();
        let cached = {
            let cache = lock(&self.search_cache);
            cache
                .get(&key)
                .filter(|(at, _)| at.elapsed() < SEARCH_TTL)
                .map(|(_, items)| items.clone())
        };
        if let Some(items) = cached {
            return Ok(items
                .into_iter()
                .map(|item| self.marketplace_info(item))
                .collect());
        }
        let mut url = format!("{OPEN_VSX}/api/-/search?size=48");
        if key.is_empty() {
            url.push_str("&sortBy=downloadCount");
        } else {
            url.push_str(&format!("&query={}", encode_query(&key)));
        }
        url.push_str("&includeAllVersions=false");
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(30))
            .build();
        let response = agent
            .get(&url)
            .set("Accept", "application/json")
            .call()
            .map_err(|error| match error {
                ureq::Error::Status(status, _) => format!("Open VSX returned {status}"),
                other => other.to_string(),
            })?;
        let data: Value = response
            .into_json()
            .map_err(|error| format!("Open VSX returned an invalid response: {error}"))?;
        let raw_items = data
            .get("extensions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut items: Vec<Value> = Vec::new();
        for raw in raw_items {
            let namespace = raw
                .get("namespace")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let name = raw.get("name").and_then(Value::as_str).unwrap_or("extension");
            let latest = raw
                .get("allVersions")
                .and_then(Value::as_array)
                .and_then(|list| list.first());
            let version = raw
                .get("version")
                .and_then(Value::as_str)
                .or_else(|| latest.and_then(|item| item.get("version")).and_then(Value::as_str))
                .unwrap_or("0.0.0");
            let download_url = raw
                .get("files")
                .and_then(|files| files.get("download"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    latest
                        .and_then(|item| item.get("files"))
                        .and_then(|files| files.get("download"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| {
                    format!(
                        "{OPEN_VSX}/api/{namespace}/{name}/{version}/file/{namespace}.{name}-{version}.vsix"
                    )
                });
            let id = format!("{namespace}.{name}");
            let timestamp = raw
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_timestamp_ms);
            let mut item = Map::new();
            item.insert("id".into(), json!(id));
            item.insert("name".into(), json!(name));
            item.insert(
                "displayName".into(),
                json!(raw
                    .get("displayName")
                    .and_then(Value::as_str)
                    .unwrap_or(name)),
            );
            item.insert("version".into(), json!(version));
            item.insert(
                "description".into(),
                json!(raw.get("description").and_then(Value::as_str).unwrap_or("")),
            );
            item.insert("publisher".into(), json!(namespace));
            item.insert("builtin".into(), json!(false));
            item.insert("enabled".into(), json!(true));
            item.insert("icon".into(), json!("codicon-extensions"));
            item.insert("source".into(), json!("marketplace"));
            item.insert(
                "installs".into(),
                json!(raw.get("downloadCount").and_then(Value::as_f64).unwrap_or(0.0)),
            );
            if let Some(rating) = raw.get("averageRating").and_then(Value::as_f64) {
                if rating > 0.0 {
                    item.insert("rating".into(), json!(rating));
                }
            }
            if let Some(repository) = repository_url(&raw) {
                item.insert("repository".into(), json!(repository));
            }
            if let Some(license) = raw.get("license").and_then(Value::as_str) {
                item.insert("license".into(), json!(license));
            }
            if let Some(categories) = array_of_strings(raw.get("categories")) {
                item.insert("categories".into(), json!(categories));
            }
            if let Some(timestamp) = timestamp {
                item.insert("lastUpdated".into(), json!(timestamp));
                item.insert("timestamp".into(), json!(timestamp));
            }
            item.insert("downloadUrl".into(), json!(download_url));
            item.insert("namespace".into(), json!(namespace));
            item.insert("extensionName".into(), json!(name));
            {
                let store = lock(&self.store);
                if let Some(extension) = store.installed.get(&id) {
                    item.insert("installed".into(), json!(true));
                    item.insert("installedVersion".into(), json!(extension.version));
                    item.insert("enabled".into(), json!(extension.enabled));
                } else {
                    item.insert("installed".into(), json!(false));
                }
            }
            items.push(Value::Object(item));
        }
        {
            let mut cache = lock(&self.search_cache);
            cache.insert(key, (Instant::now(), items.clone()));
        }
        Ok(items
            .into_iter()
            .map(|item| self.marketplace_info(item))
            .collect())
    }

    fn marketplace_info(&self, mut item: Value) -> Value {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let store = lock(&self.store);
        let installed = store.installed.get(&id);
        if let Some(map) = item.as_object_mut() {
            map.insert("installed".into(), json!(installed.is_some()));
            if let Some(extension) = installed {
                map.insert("installedVersion".into(), json!(extension.version));
                map.insert("enabled".into(), json!(extension.enabled));
            } else {
                map.remove("installedVersion");
                map.insert("enabled".into(), json!(true));
            }
            map.insert("source".into(), json!("marketplace"));
        }
        item
    }

    pub fn install(&self, id: &str) -> Result<Value, String> {
        self.ensure_initialized()?;
        {
            let store = lock(&self.store);
            if let Some(extension) = store.installed.get(id) {
                return Ok(to_info(extension));
            }
        }
        let (namespace, name) = split_extension_id(id)?;
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(30))
            .build();
        let url = format!(
            "{OPEN_VSX}/api/{}/{}",
            encode_component(namespace),
            encode_component(name)
        );
        let response = agent
            .get(&url)
            .set("Accept", "application/json")
            .call()
            .map_err(|error| match error {
                ureq::Error::Status(_, _) => {
                    format!("Extension {id} was not found on Open VSX.")
                }
                other => other.to_string(),
            })?;
        let data: Value = response
            .into_json()
            .map_err(|error| format!("Open VSX returned an invalid response: {error}"))?;
        let version = data.get("version").and_then(Value::as_str).unwrap_or("");
        let download = data
            .get("files")
            .and_then(|files| files.get("download"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!(
                    "{OPEN_VSX}/api/{namespace}/{name}/{version}/file/{namespace}.{name}-{version}.vsix"
                )
            });
        let download_url = if download.starts_with("http") {
            download
        } else {
            format!("{OPEN_VSX}{download}")
        };
        let download_agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(120))
            .build();
        let response = download_agent
            .get(&download_url)
            .set("Accept", "application/octet-stream")
            .call()
            .map_err(|error| match error {
                ureq::Error::Status(status, _) => {
                    format!("Unable to download {id} (HTTP {status}).")
                }
                other => other.to_string(),
            })?;
        let mut bytes: Vec<u8> = Vec::new();
        response
            .into_reader()
            .read_to_end(&mut bytes)
            .map_err(|error| format!("Unable to download {id}: {error}"))?;
        let extension = self.install_vsix_bytes(&bytes)?;
        lock(&self.search_cache).clear();
        Ok(to_info(&extension))
    }

    pub fn install_vsix_path(&self, vsix_path: &str) -> Result<Value, String> {
        self.ensure_initialized()?;
        let bytes = fs::read(vsix_path).map_err(|error| format!("Unable to read the VSIX file: {error}"))?;
        let extension = self.install_vsix_bytes(&bytes)?;
        lock(&self.search_cache).clear();
        Ok(to_info(&extension))
    }

    fn install_vsix_bytes(&self, bytes: &[u8]) -> Result<InstalledExtension, String> {
        self.ensure_initialized()?;
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| "The VSIX archive is empty or unsupported.".to_string())?;
        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        for index in 0..archive.len() {
            let mut file = archive
                .by_index(index)
                .map_err(|error| format!("The VSIX archive is unreadable: {error}"))?;
            if file.is_dir() {
                continue;
            }
            let name = file.name().to_string();
            let mut data = Vec::new();
            file.read_to_end(&mut data)
                .map_err(|error| format!("The VSIX archive is unreadable: {error}"))?;
            entries.push((name, data));
        }
        if entries.is_empty() {
            return Err("The VSIX archive is empty or unsupported.".to_string());
        }
        let manifest_index = find_manifest(&entries)
            .ok_or_else(|| {
                "The VSIX package does not contain an extension manifest (package.json).".to_string()
            })?;
        let (manifest_name, manifest_bytes) = &entries[manifest_index];
        let manifest: Value = serde_json::from_slice(manifest_bytes)
            .map_err(|error| format!("The extension manifest is invalid: {error}"))?;
        let name = manifest.get("name").and_then(Value::as_str).unwrap_or("");
        if name.is_empty() {
            return Err("The extension manifest has no name.".to_string());
        }
        let publisher = manifest
            .get("publisher")
            .and_then(Value::as_str)
            .unwrap_or("local");
        let version = manifest
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("0.0.0");
        let id = format!("{publisher}.{name}");
        let prefix = &manifest_name[..manifest_name.len() - "package.json".len()];
        let folder = format!(
            "{}.{}-{}",
            sanitize(publisher),
            sanitize(name),
            sanitize(version)
        );
        let target_dir = self.root_dir.join(&folder);
        let _ = fs::remove_dir_all(&target_dir);
        fs::create_dir_all(&target_dir).map_err(|error| error.to_string())?;
        for (entry_name, data) in &entries {
            if !entry_name.starts_with(prefix) {
                continue;
            }
            let relative = &entry_name[prefix.len()..];
            if relative.is_empty() || relative == ".vsixmanifest" {
                continue;
            }
            let relative_path = Path::new(relative);
            if relative_path.is_absolute()
                || relative_path.components().any(|component| {
                    matches!(
                        component,
                        Component::ParentDir | Component::Prefix(_) | Component::RootDir
                    )
                })
            {
                continue;
            }
            let destination = target_dir.join(relative_path);
            if !is_inside(&target_dir, &destination) {
                continue;
            }
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::write(&destination, data).map_err(|error| error.to_string())?;
        }
        let mut manifest_object = manifest.as_object().cloned().unwrap_or_default();
        manifest_object.insert(
            "__veyloraInstalledAt".into(),
            json!(crate::json_store::now_millis()),
        );
        let manifest_text = serde_json::to_string_pretty(&Value::Object(manifest_object))
            .map_err(|error| error.to_string())?;
        fs::write(target_dir.join("package.json"), manifest_text.as_bytes())
            .map_err(|error| error.to_string())?;

        {
            let mut store = lock(&self.store);
            let previous: Vec<PathBuf> = store
                .installed
                .values()
                .filter(|extension| extension.id == id && extension.dir != target_dir)
                .map(|extension| extension.dir.clone())
                .collect();
            for dir in previous {
                let _ = fs::remove_dir_all(dir);
            }
            store.disabled.remove(&id);
            let disabled = store.disabled.clone();
            self.persist_state(&disabled)?;
            scan_extensions(&self.root_dir, &mut store);
            if let Some(extension) = store.installed.get(&id) {
                return Ok(extension.clone());
            }
        }
        Err("The extension was installed but could not be loaded.".to_string())
    }

    pub fn uninstall(&self, id: &str) -> Result<(), String> {
        self.ensure_initialized()?;
        let mut store = lock(&self.store);
        let Some(extension) = store.installed.get(id).cloned() else {
            return Ok(());
        };
        let _ = fs::remove_dir_all(&extension.dir);
        store.disabled.remove(id);
        let disabled = store.disabled.clone();
        self.persist_state(&disabled)?;
        scan_extensions(&self.root_dir, &mut store);
        Ok(())
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        self.ensure_initialized()?;
        let mut store = lock(&self.store);
        if !store.installed.contains_key(id) {
            return Ok(());
        }
        if enabled {
            store.disabled.remove(id);
        } else {
            store.disabled.insert(id.to_string());
        }
        let disabled = store.disabled.clone();
        self.persist_state(&disabled)?;
        scan_extensions(&self.root_dir, &mut store);
        Ok(())
    }

    pub fn open_folder(&self) -> Result<(), String> {
        self.ensure_initialized()?;
        let _ = fs::create_dir_all(&self.root_dir);
        self.app
            .opener()
            .open_path(self.root_dir.to_string_lossy().to_string(), None::<&str>)
            .map_err(|error| error.to_string())
    }

    pub fn rescan(&self) -> Result<(), String> {
        self.ensure_initialized()?;
        let mut store = lock(&self.store);
        scan_extensions(&self.root_dir, &mut store);
        Ok(())
    }

    /* ------------------------------------------------------------------ */
    /* Lazy Node sidecar                                                    */
    /* ------------------------------------------------------------------ */

    fn should_run(&self, settings: &Value) -> bool {
        let enabled = settings
            .pointer("/extensions/enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if !enabled {
            return false;
        }
        let store = lock(&self.store);
        store
            .installed
            .values()
            .any(|extension| extension.enabled && extension.main.is_some())
    }

    fn extensions_payload(&self) -> Vec<Value> {
        let store = lock(&self.store);
        store
            .installed
            .values()
            .map(|extension| {
                let mut item = Map::new();
                item.insert("id".into(), json!(extension.id));
                item.insert("displayName".into(), json!(extension.display_name));
                item.insert("description".into(), json!(extension.description));
                item.insert("version".into(), json!(extension.version));
                item.insert("publisher".into(), json!(extension.publisher));
                item.insert("extensionPath".into(), json!(extension.extension_path));
                if let Some(main) = &extension.main {
                    item.insert("main".into(), json!(main));
                }
                item.insert("activationEvents".into(), json!(extension.activation_events));
                item.insert("contributes".into(), extension.contributes.clone());
                item.insert("enabled".into(), json!(extension.enabled));
                Value::Object(item)
            })
            .collect()
    }

    fn prepare(&self, settings: &Value, root: Option<&str>) -> Result<bool, String> {
        self.ensure_initialized()?;
        if !self.should_run(settings) {
            self.stop_sidecar();
            return Ok(false);
        }
        self.ensure_sidecar(settings, root)?;
        Ok(true)
    }

    fn ensure_sidecar(&self, settings: &Value, root: Option<&str>) -> Result<(), String> {
        let mut guard = lock(&self.sidecar);
        let dead = match guard.as_mut() {
            Some(handle) => {
                !handle.alive.load(Ordering::SeqCst)
                    || handle.child.try_wait().ok().flatten().is_some()
            }
            None => false,
        };
        if dead {
            *guard = None;
        }
        if guard.is_none() {
            let handle = self.spawn_sidecar()?;
            let extensions = self.extensions_payload();
            let app_root = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(|parent| parent.to_path_buf()))
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|| self.user_data.to_string_lossy().to_string());
            let params = json!({
                "settings": settings,
                "workspaceRoot": root,
                "userDataDir": self.user_data.to_string_lossy(),
                "appRoot": app_root,
                "version": self.app.package_info().version.to_string(),
                "extensions": extensions,
            });
            match request(&handle, "init", params) {
                Ok(_) => {
                    *guard = Some(handle);
                    return Ok(());
                }
                Err(error) => {
                    let mut failed = handle;
                    failed.alive.store(false, Ordering::SeqCst);
                    let _ = failed.child.kill();
                    let _ = failed.child.wait();
                    return Err(error);
                }
            }
        }
        if let Some(handle) = guard.as_mut() {
            let root_value = root.map(str::to_string);
            if handle.last_settings != *settings || handle.last_root != root_value {
                let line = json!({
                    "type": "update",
                    "settings": settings,
                    "workspaceRoot": root,
                });
                write_line(&handle.stdin, &line)?;
                handle.last_settings = settings.clone();
                handle.last_root = root_value;
            }
        }
        Ok(())
    }

    fn spawn_sidecar(&self) -> Result<SidecarHandle, String> {
        let script = resolve_sidecar_script(&self.app)
            .ok_or_else(|| "The extension host sidecar is missing from this build.".to_string())?;
        let node = resolve_node(&self.app);
        let mut command = Command::new(&node);
        command
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("Unable to start the extension host: {error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "The extension host has no input pipe.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "The extension host has no output pipe.".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "The extension host has no error pipe.".to_string())?;
        let stdin = Arc::new(Mutex::new(stdin));
        let pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));

        let reader_app = self.app.clone();
        let reader_pending = pending.clone();
        let reader_alive = alive.clone();
        let reader_stdin = stdin.clone();
        std::thread::spawn(move || {
            let buffered = BufReader::new(stdout);
            for line in buffered.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                match message.get("type").and_then(Value::as_str) {
                    Some("result") => {
                        let id = message.get("id").and_then(Value::as_u64).unwrap_or(0);
                        let result = message.get("result").cloned().unwrap_or(Value::Null);
                        let error = message
                            .get("error")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        if let Some(sender) = lock(&reader_pending).remove(&id) {
                            let _ = sender.send(match error {
                                Some(error) => Err(error),
                                None => Ok(result),
                            });
                        }
                    }
                    Some("event") => {
                        if let Some(event) = message.get("event") {
                            let _ = reader_app.emit("extensions:event", event.clone());
                        }
                    }
                    Some("testEvent") => {
                        if let Some(event) = message.get("event") {
                            let _ = reader_app.emit("tests:event", event.clone());
                        }
                    }
                    Some("webview") => {
                        if let Some(event) = message.get("event") {
                            let _ = reader_app.emit("extensions:webview", event.clone());
                        }
                    }
                    Some("request") => {
                        if let Some(request) = message.get("request") {
                            let _ = reader_app.emit("extensions:request", request.clone());
                        }
                    }
                    Some("log") => {
                        if let Some(text) = message.get("message").and_then(Value::as_str) {
                            eprintln!("[extension-host] {text}");
                        }
                    }
                    Some("rpc") => {
                        let id = message.get("id").and_then(Value::as_u64).unwrap_or(0);
                        let method = message
                            .get("method")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let params = message.get("params").cloned().unwrap_or(Value::Null);
                        let app = reader_app.clone();
                        let stdin = reader_stdin.clone();
                        std::thread::spawn(move || {
                            let reply = match handle_rpc(&app, &method, &params) {
                                Ok(result) => json!({ "type": "rpcResult", "id": id, "result": result }),
                                Err(error) => {
                                    json!({ "type": "rpcResult", "id": id, "error": error })
                                }
                            };
                            let _ = write_line(&stdin, &reply);
                        });
                    }
                    _ => {}
                }
            }
            reader_alive.store(false, Ordering::SeqCst);
            let pending_map = lock(&reader_pending);
            for (_, sender) in pending_map.iter() {
                let _ = sender.send(Err("The extension host stopped.".to_string()));
            }
        });

        std::thread::spawn(move || {
            let buffered = BufReader::new(stderr);
            for line in buffered.lines() {
                let Ok(line) = line else { break };
                if !line.trim().is_empty() {
                    eprintln!("[extension-host] {line}");
                }
            }
        });

        Ok(SidecarHandle {
            child,
            stdin,
            pending,
            next_id: AtomicU64::new(1),
            alive,
            last_settings: Value::Null,
            last_root: None,
        })
    }

    fn stop_sidecar(&self) {
        let handle = lock(&self.sidecar).take();
        if let Some(mut handle) = handle {
            handle.alive.store(false, Ordering::SeqCst);
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
    }

    fn call(
        &self,
        settings: &Value,
        root: Option<&str>,
        method: &str,
        params: Value,
        default: Value,
    ) -> Result<Value, String> {
        if !self.prepare(settings, root)? {
            return Ok(default);
        }
        let guard = lock(&self.sidecar);
        let Some(handle) = guard.as_ref() else {
            return Ok(default);
        };
        request(handle, method, params)
    }

    pub fn refresh_sidecar(&self, settings: &Value, root: Option<&str>) -> Result<(), String> {
        self.ensure_initialized()?;
        if !self.should_run(settings) {
            self.stop_sidecar();
            return Ok(());
        }
        let extensions = self.extensions_payload();
        let mut guard = lock(&self.sidecar);
        let dead = match guard.as_mut() {
            Some(handle) => {
                !handle.alive.load(Ordering::SeqCst)
                    || handle.child.try_wait().ok().flatten().is_some()
            }
            None => false,
        };
        if dead {
            *guard = None;
        }
        if let Some(handle) = guard.as_mut() {
            let line = json!({
                "type": "update",
                "settings": settings,
                "workspaceRoot": root,
                "extensions": extensions,
            });
            write_line(&handle.stdin, &line)?;
            handle.last_settings = settings.clone();
            handle.last_root = root.map(str::to_string);
            request(handle, "reload", json!({}))?;
            return Ok(());
        }
        drop(guard);
        self.ensure_sidecar(settings, root)?;
        let guard = lock(&self.sidecar);
        if let Some(handle) = guard.as_ref() {
            request(handle, "reload", json!({}))?;
        }
        Ok(())
    }

    /// Pushes settings and workspace changes to an already running sidecar.
    /// Never starts one: when no Node process is running nothing is spawned.
    pub fn sync_context(&self, settings: &Value, root: Option<&str>) {
        let mut guard = lock(&self.sidecar);
        let Some(handle) = guard.as_mut() else {
            return;
        };
        if !handle.alive.load(Ordering::SeqCst) {
            return;
        }
        let root_value = root.map(str::to_string);
        if handle.last_settings == *settings && handle.last_root == root_value {
            return;
        }
        let line = json!({
            "type": "update",
            "settings": settings,
            "workspaceRoot": root,
        });
        if write_line(&handle.stdin, &line).is_ok() {
            handle.last_settings = settings.clone();
            handle.last_root = root_value;
        }
    }

    pub fn dispose(&self) {
        self.stop_sidecar();
    }

    /// Whether the lazy Node extension host is currently running.
    pub fn sidecar_running(&self) -> bool {
        let mut guard = lock(&self.sidecar);
        match guard.as_mut() {
            Some(handle) => {
                handle.alive.load(Ordering::SeqCst)
                    && handle.child.try_wait().ok().flatten().is_none()
            }
            None => false,
        }
    }

    pub fn respond(&self, id: &str, result: Option<Value>, error: Option<String>) {
        let guard = lock(&self.sidecar);
        let Some(handle) = guard.as_ref() else {
            return;
        };
        let line = json!({
            "type": "extensionResponse",
            "id": id,
            "result": result.unwrap_or(Value::Null),
            "error": error,
        });
        let _ = write_line(&handle.stdin, &line);
    }

    /* ------------------------------------------------------------------ */
    /* Extension host API                                                   */
    /* ------------------------------------------------------------------ */

    pub fn activate_all(&self, settings: &Value, root: Option<&str>) -> Result<(), String> {
        self.call(settings, root, "activateAll", json!({}), Value::Null)
            .map(|_| ())
    }

    pub fn activate_for_language(
        &self,
        settings: &Value,
        root: Option<&str>,
        language_id: &str,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "activateForLanguage",
            json!({ "languageId": language_id }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn activate_for_view(
        &self,
        settings: &Value,
        root: Option<&str>,
        view_id: &str,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "activateForView",
            json!({ "viewId": view_id }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn execute_command(
        &self,
        settings: &Value,
        root: Option<&str>,
        command: &str,
        args: Vec<Value>,
    ) -> Result<Value, String> {
        self.call(
            settings,
            root,
            "executeCommand",
            json!({ "command": command, "args": args }),
            Value::Null,
        )
    }

    pub fn provide_language(
        &self,
        settings: &Value,
        root: Option<&str>,
        request: Value,
    ) -> Result<Value, String> {
        self.call(
            settings,
            root,
            "provideLanguage",
            json!({ "request": request }),
            Value::Null,
        )
    }

    pub fn tree_children(
        &self,
        settings: &Value,
        root: Option<&str>,
        view_id: &str,
        nav_id: Option<&str>,
    ) -> Result<Value, String> {
        self.call(
            settings,
            root,
            "treeChildren",
            json!({ "viewId": view_id, "navId": nav_id }),
            json!({ "items": [] }),
        )
    }

    pub fn resolve_webview_view(
        &self,
        settings: &Value,
        root: Option<&str>,
        view_id: &str,
    ) -> Result<Value, String> {
        self.call(
            settings,
            root,
            "resolveWebviewView",
            json!({ "viewId": view_id }),
            Value::Null,
        )
    }

    pub fn webview_message(
        &self,
        settings: &Value,
        root: Option<&str>,
        id: &str,
        message: Value,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "webviewMessage",
            json!({ "id": id, "message": message }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn webview_disposed(
        &self,
        settings: &Value,
        root: Option<&str>,
        id: &str,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "webviewDisposed",
            json!({ "id": id }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn notify(
        &self,
        settings: &Value,
        root: Option<&str>,
        event: Value,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "notify",
            json!({ "event": event }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn reload(&self, settings: &Value, root: Option<&str>) -> Result<(), String> {
        self.rescan()?;
        self.refresh_sidecar(settings, root)
    }

    pub fn tests_snapshot(&self, settings: &Value, root: Option<&str>) -> Result<Value, String> {
        self.call(settings, root, "testsSnapshot", json!({}), json!([]))
    }

    pub fn tests_activate(&self, settings: &Value, root: Option<&str>) -> Result<(), String> {
        self.call(settings, root, "testsActivate", json!({}), Value::Null)
            .map(|_| ())
    }

    pub fn tests_run(
        &self,
        settings: &Value,
        root: Option<&str>,
        controller_key: &str,
        profile_id: Option<&str>,
        item_ids: Option<Vec<String>>,
    ) -> Result<Value, String> {
        self.call(
            settings,
            root,
            "testsRun",
            json!({
                "controllerKey": controller_key,
                "profileId": profile_id,
                "itemIds": item_ids,
            }),
            Value::Null,
        )
    }

    pub fn tests_resolve(
        &self,
        settings: &Value,
        root: Option<&str>,
        controller_key: &str,
        item_id: Option<&str>,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "testsResolve",
            json!({ "controllerKey": controller_key, "itemId": item_id }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn tests_refresh(
        &self,
        settings: &Value,
        root: Option<&str>,
        controller_key: Option<&str>,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "testsRefresh",
            json!({ "controllerKey": controller_key }),
            Value::Null,
        )
        .map(|_| ())
    }

    pub fn tests_cancel(
        &self,
        settings: &Value,
        root: Option<&str>,
        run_id: &str,
    ) -> Result<(), String> {
        self.call(
            settings,
            root,
            "testsCancel",
            json!({ "runId": run_id }),
            Value::Null,
        )
        .map(|_| ())
    }
}

/* ---------------------------------------------------------------------- */
/* Sidecar protocol helpers                                               */
/* ---------------------------------------------------------------------- */

fn write_line(stdin: &Arc<Mutex<ChildStdin>>, value: &Value) -> Result<(), String> {
    let mut guard = lock(stdin);
    let text = serde_json::to_string(value).map_err(|error| error.to_string())?;
    guard
        .write_all(text.as_bytes())
        .map_err(|error| error.to_string())?;
    guard.write_all(b"\n").map_err(|error| error.to_string())?;
    guard.flush().map_err(|error| error.to_string())
}

fn request(handle: &SidecarHandle, method: &str, params: Value) -> Result<Value, String> {
    if !handle.alive.load(Ordering::SeqCst) {
        return Err("The extension host stopped.".to_string());
    }
    let id = handle.next_id.fetch_add(1, Ordering::SeqCst);
    let (sender, receiver) = std::sync::mpsc::channel::<Result<Value, String>>();
    lock(&handle.pending).insert(id, sender);
    let message = json!({
        "type": "command",
        "id": id,
        "method": method,
        "params": params,
    });
    if let Err(error) = write_line(&handle.stdin, &message) {
        lock(&handle.pending).remove(&id);
        return Err(error);
    }
    match receiver.recv_timeout(REQUEST_TIMEOUT) {
        Ok(result) => result,
        Err(_) => {
            lock(&handle.pending).remove(&id);
            Err(format!("The extension host did not answer {method}."))
        }
    }
}

fn handle_rpc(app: &AppHandle, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "showDialog" => {
            let mut dialog = app.dialog().file();
            if let Some(title) = params.get("title").and_then(Value::as_str) {
                if !title.is_empty() {
                    dialog = dialog.set_title(title);
                }
            }
            if let Some(default_path) = params.get("defaultPath").and_then(Value::as_str) {
                if !default_path.is_empty() {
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
            }
            if let Some(filters) = params.get("filters").and_then(Value::as_array) {
                for filter in filters {
                    let Some(name) = filter.get("name").and_then(Value::as_str) else {
                        continue;
                    };
                    let extensions: Vec<String> = filter
                        .get("extensions")
                        .and_then(Value::as_array)
                        .map(|list| {
                            list.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    let refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
                    dialog = dialog.add_filter(name, &refs);
                }
            }
            let kind = params.get("kind").and_then(Value::as_str).unwrap_or("open");
            let mut paths: Vec<String> = Vec::new();
            if kind == "save" {
                if let Some(path) = file_path_string(dialog.blocking_save_file()) {
                    paths.push(path);
                }
            } else {
                let can_select_folders = params
                    .get("canSelectFolders")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let can_select_many = params
                    .get("canSelectMany")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if can_select_folders {
                    if can_select_many {
                        if let Some(picked) = dialog.blocking_pick_folders() {
                            for item in picked {
                                if let Some(path) = file_path_string(Some(item)) {
                                    paths.push(path);
                                }
                            }
                        }
                    } else if let Some(path) = file_path_string(dialog.blocking_pick_folder()) {
                        paths.push(path);
                    }
                } else if can_select_many {
                    if let Some(picked) = dialog.blocking_pick_files() {
                        for item in picked {
                            if let Some(path) = file_path_string(Some(item)) {
                                paths.push(path);
                            }
                        }
                    }
                } else if let Some(path) = file_path_string(dialog.blocking_pick_file()) {
                    paths.push(path);
                }
            }
            Ok(json!(paths))
        }
        "openExternal" => {
            let url = params.get("url").and_then(Value::as_str).unwrap_or("");
            let lower = url.to_ascii_lowercase();
            if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:") {
                app.opener()
                    .open_url(url, None::<&str>)
                    .map_err(|error| error.to_string())?;
            }
            Ok(Value::Null)
        }
        "clipboardRead" => {
            let text = app.clipboard().read_text().unwrap_or_default();
            Ok(json!(text))
        }
        "clipboardWrite" => {
            let value = params.get("value").and_then(Value::as_str).unwrap_or("");
            app.clipboard()
                .write_text(value)
                .map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        other => Err(format!("Unknown extension host request: {other}")),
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

fn resolve_sidecar_script(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(path) = app
        .path()
        .resolve("sidecar/extension-host.mjs", BaseDirectory::Resource)
    {
        candidates.push(path);
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("sidecar").join("extension-host.mjs"));
        candidates.push(
            dir.join("resources")
                .join("sidecar")
                .join("extension-host.mjs"),
        );
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("sidecar").join("extension-host.mjs"));
            candidates.push(
                parent
                    .join("resources")
                    .join("sidecar")
                    .join("extension-host.mjs"),
            );
        }
    }
    candidates.push(PathBuf::from("out/sidecar/extension-host.mjs"));
    candidates.push(PathBuf::from(
        "src-tauri/resources/sidecar/extension-host.mjs",
    ));
    candidates.push(PathBuf::from(
        "../src-tauri/resources/sidecar/extension-host.mjs",
    ));
    candidates.push(PathBuf::from("resources/sidecar/extension-host.mjs"));
    candidates.into_iter().find(|path| path.is_file())
}

fn resolve_node(app: &AppHandle) -> PathBuf {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(path) = app.path().resolve(name, BaseDirectory::Resource) {
        candidates.push(path);
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join(name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(name));
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from(name))
}

/* ---------------------------------------------------------------------- */
/* Extension scanning and manifests                                       */
/* ---------------------------------------------------------------------- */

fn scan_extensions(root_dir: &Path, store: &mut Store) {
    store.installed.clear();
    let Ok(entries) = fs::read_dir(root_dir) else {
        return;
    };
    let mut dirs: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        dirs.push((entry.file_name().to_string_lossy().to_string(), path));
    }
    let now = crate::json_store::now_millis();
    for (entry_name, dir) in dirs {
        let manifest_path = if dir.join("package.json").is_file() {
            dir.join("package.json")
        } else if dir.join("extension").join("package.json").is_file() {
            dir.join("extension").join("package.json")
        } else {
            continue;
        };
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let name = manifest
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&entry_name)
            .to_string();
        let publisher = manifest
            .get("publisher")
            .and_then(Value::as_str)
            .unwrap_or("local")
            .to_string();
        let id = format!("{publisher}.{name}");
        let contributes = manifest
            .get("contributes")
            .and_then(Value::as_object)
            .cloned()
            .map(Value::Object)
            .unwrap_or_else(|| json!({}));
        let extension_root = manifest_path
            .parent()
            .map(|path| path.to_path_buf())
            .unwrap_or_else(|| dir.clone());
        let activation_events = derive_activation_events(&manifest, &contributes);
        let enabled = !store.disabled.contains(&id);
        let installed_at = manifest
            .get("__veyloraInstalledAt")
            .and_then(Value::as_u64)
            .unwrap_or(now);
        let extension = InstalledExtension {
            id: id.clone(),
            display_name: manifest
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or(&name)
                .to_string(),
            description: manifest
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("Installed VS Code extension")
                .to_string(),
            version: manifest
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("0.0.0")
                .to_string(),
            publisher,
            extension_path: extension_root.to_string_lossy().to_string(),
            main: manifest
                .get("main")
                .and_then(Value::as_str)
                .map(str::to_string),
            activation_events,
            contributes,
            dir: extension_root,
            manifest,
            installed_at,
            enabled,
        };
        store.installed.insert(id, extension);
    }
}

fn to_info(extension: &InstalledExtension) -> Value {
    let mut item = Map::new();
    item.insert("id".into(), json!(extension.id));
    item.insert("name".into(), json!(extension.display_name));
    item.insert("displayName".into(), json!(extension.display_name));
    item.insert("version".into(), json!(extension.version));
    item.insert("description".into(), json!(extension.description));
    item.insert("publisher".into(), json!(extension.publisher));
    item.insert("builtin".into(), json!(false));
    item.insert("enabled".into(), json!(extension.enabled));
    item.insert("source".into(), json!("installed"));
    item.insert("installed".into(), json!(true));
    item.insert("installedVersion".into(), json!(extension.version));
    item.insert("icon".into(), json!("codicon-extensions"));
    item.insert(
        "activationEvents".into(),
        json!(extension.activation_events),
    );
    item.insert("extensionPath".into(), json!(extension.extension_path));
    item.insert("lastUpdated".into(), json!(extension.installed_at));
    if let Some(main) = &extension.main {
        item.insert("main".into(), json!(main));
    }
    if let Some(repository) = repository_url(&extension.manifest) {
        item.insert("repository".into(), json!(repository));
    }
    if let Some(license) = extension.manifest.get("license").and_then(Value::as_str) {
        item.insert("license".into(), json!(license));
    }
    if let Some(categories) = array_of_strings(extension.manifest.get("categories")) {
        item.insert("categories".into(), json!(categories));
    }
    Value::Object(item)
}

fn derive_activation_events(manifest: &Value, contributes: &Value) -> Vec<String> {
    if let Some(explicit) = manifest.get("activationEvents").and_then(Value::as_array) {
        let events: Vec<String> = explicit
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        if !events.is_empty() {
            return events;
        }
    }
    let mut events: Vec<String> = Vec::new();
    let mut push = |event: String| {
        if !events.contains(&event) {
            events.push(event);
        }
    };
    if let Some(languages) = contributes.get("languages").and_then(Value::as_array) {
        for language in languages {
            if let Some(id) = language.get("id").and_then(Value::as_str) {
                push(format!("onLanguage:{id}"));
            }
        }
    }
    if let Some(commands) = contributes.get("commands").and_then(Value::as_array) {
        for command in commands {
            if let Some(id) = command.get("command").and_then(Value::as_str) {
                push(format!("onCommand:{id}"));
            }
        }
    }
    if let Some(views) = contributes.get("views").and_then(Value::as_object) {
        for list in views.values() {
            if let Some(list) = list.as_array() {
                for item in list {
                    if let Some(id) = item.get("id").and_then(Value::as_str) {
                        push(format!("onView:{id}"));
                    }
                }
            }
        }
    }
    if events.is_empty() && manifest.get("main").and_then(Value::as_str).is_some() {
        events.push("onStartupFinished".to_string());
    }
    events
}

fn collect_configuration(value: &Value, target: &mut Map<String, Value>) {
    let items: Vec<&Value> = match value {
        Value::Array(list) => list.iter().collect(),
        Value::Object(_) => vec![value],
        _ => return,
    };
    for item in items {
        let Some(properties) = item.get("properties").and_then(Value::as_object) else {
            continue;
        };
        for (key, raw) in properties {
            let Some(raw_object) = raw.as_object() else {
                continue;
            };
            let mut property = raw_object.clone();
            property.insert("key".into(), json!(key));
            if let Some(kind) = raw.get("type") {
                property.insert("type".into(), kind.clone());
            }
            if let Some(default) = raw.get("default") {
                property.insert("default".into(), default.clone());
            }
            if let Some(description) = raw.get("description").and_then(Value::as_str) {
                property.insert("description".into(), json!(description));
            }
            if let Some(options) = raw.get("enum").and_then(Value::as_array) {
                property.insert("enum".into(), Value::Array(options.clone()));
            }
            target.insert(key.clone(), Value::Object(property));
        }
    }
}

fn normalize_snippets(value: &Value) -> Map<String, Value> {
    let mut result = Map::new();
    let Some(map) = value.as_object() else {
        return result;
    };
    for (key, raw) in map {
        let Some(snippet) = raw.as_object() else {
            continue;
        };
        let Some(prefix) = snippet.get("prefix").filter(|value| !value.is_null()) else {
            continue;
        };
        let Some(body_value) = snippet.get("body").filter(|value| !value.is_null()) else {
            continue;
        };
        let body: Vec<String> = match body_value {
            Value::Array(lines) => lines.iter().map(js_string).collect(),
            other => js_string(other)
                .split('\n')
                .map(str::to_string)
                .collect(),
        };
        let prefix_value = match prefix {
            Value::Array(list) => Value::Array(list.iter().map(|item| json!(js_string(item))).collect()),
            other => json!(js_string(other)),
        };
        let mut item = Map::new();
        item.insert("prefix".into(), prefix_value);
        item.insert("body".into(), json!(body));
        if let Some(description) = snippet.get("description").and_then(Value::as_str) {
            item.insert("description".into(), json!(description));
        }
        if let Some(scope) = snippet.get("scope").and_then(Value::as_str) {
            item.insert("scope".into(), json!(scope));
        }
        result.insert(key.clone(), Value::Object(item));
    }
    result
}

fn builtin_extensions() -> Vec<Value> {
    let entries: [(&str, &str, &str, &str, &str, &str); 11] = [
        (
            "veylora.editor",
            "Monaco Editor Core",
            "0.58.0",
            "The editor that powers VS Code: IntelliSense, multi-cursor, find/replace, folding, snippets and more.",
            "codicon-edit",
            "Editor",
        ),
        (
            "veylora.typescript",
            "TypeScript & JavaScript",
            "5.9",
            "Rich language support with diagnostics, completions, refactors, JSX and project-wide IntelliSense.",
            "codicon-symbol-method",
            "Languages",
        ),
        (
            "veylora.explorer",
            "File Explorer",
            "1.0.0",
            "Fast workspace tree with create, rename, delete, reveal, drag-and-drop and live file watching.",
            "codicon-files",
            "Workbench",
        ),
        (
            "veylora.search",
            "Workspace Search",
            "1.0.0",
            "Search and replace across files with regex, case, whole-word, include and exclude patterns.",
            "codicon-search",
            "Workbench",
        ),
        (
            "veylora.git",
            "Source Control (Git)",
            "1.0.0",
            "Stage, unstage, discard, commit, diff and switch branches without leaving the editor.",
            "codicon-source-control",
            "Source Control",
        ),
        (
            "veylora.terminal",
            "Integrated Terminal",
            "1.0.0",
            "A real PTY-powered terminal with multiple sessions, Unicode and true color support.",
            "codicon-terminal",
            "Workbench",
        ),
        (
            "veylora.run",
            "Run & Scripts",
            "1.0.0",
            "Run the active file or any package.json script instantly with smart language detection.",
            "codicon-run",
            "Debugging",
        ),
        (
            "veylora.themes",
            "Veylora Themes",
            "1.0.0",
            "Four hand-tuned color themes: Veylora Dark, Midnight, Light and High Contrast.",
            "codicon-color-mode",
            "Themes",
        ),
        (
            "veylora.ai",
            "Veylora AI Assistant",
            "1.0.0",
            "Chat with a local Ollama model or any OpenAI-compatible endpoint. Explain, refactor and generate code.",
            "codicon-sparkle",
            "AI",
        ),
        (
            "veylora.markdown",
            "Markdown Preview",
            "1.0.0",
            "Live markdown preview with GitHub-flavored styling inside the workbench.",
            "codicon-markdown",
            "Languages",
        ),
        (
            "veylora.extensions",
            "VS Code Extension Host",
            "1.0.0",
            "Install VS Code extensions from Open VSX or .vsix files. Supports themes, snippets, languages, commands, diagnostics and language providers.",
            "codicon-extensions",
            "Extension Host",
        ),
    ];
    let mut result: Vec<Value> = Vec::new();
    for (id, display_name, version, description, icon, category) in entries {
        result.push(json!({
            "id": id,
            "name": display_name,
            "displayName": display_name,
            "version": version,
            "description": description,
            "publisher": "Veylora",
            "builtin": true,
            "enabled": true,
            "source": "builtin",
            "icon": icon,
            "categories": [category],
        }));
    }
    result
}

/* ---------------------------------------------------------------------- */
/* Small helpers                                                          */
/* ---------------------------------------------------------------------- */

fn read_jsonc_file(path: &Path) -> Option<Value> {
    let raw = fs::read_to_string(path).ok()?;
    crate::jsonc::parse(&raw).ok()
}

fn is_image_icon(value: &str) -> bool {
    let lower = value.to_lowercase();
    lower.ends_with(".svg")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
        || lower.ends_with(".ico")
        || value.contains('/')
}

fn mime_for_icon(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    match extension.as_str() {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn has_url_scheme(value: &str) -> bool {
    let Some(index) = value.find("://") else {
        return false;
    };
    index > 0
        && value[..index]
            .chars()
            .all(|character| character.is_ascii_alphanumeric())
}

fn array_of_strings(value: Option<&Value>) -> Option<Vec<String>> {
    match value? {
        Value::Array(list) => Some(
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        ),
        Value::String(text) => Some(vec![text.clone()]),
        _ => None,
    }
}

fn repository_url(value: &Value) -> Option<String> {
    let repository = value.get("repository")?;
    if let Some(text) = repository.as_str() {
        return Some(text.to_string());
    }
    repository
        .get("url")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn split_extension_id(id: &str) -> Result<(&str, &str), String> {
    let Some(index) = id.find('.') else {
        return Err(format!("Invalid extension id: {id}"));
    };
    Ok((&id[..index], &id[index + 1..]))
}

fn sanitize(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '-'
            }
        })
        .collect()
}

fn find_manifest(entries: &[(String, Vec<u8>)]) -> Option<usize> {
    if let Some(index) = entries
        .iter()
        .position(|(name, _)| name == "extension/package.json")
    {
        return Some(index);
    }
    if let Some(index) = entries.iter().position(|(name, _)| name == "package.json") {
        return Some(index);
    }
    entries.iter().position(|(name, _)| {
        name.ends_with("/package.json")
            && name.matches('/').count() == 1
            && !name.starts_with("extension.vsixmanifest")
    })
}

fn is_inside(parent: &Path, child: &Path) -> bool {
    let parent = if parent.is_absolute() {
        parent.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(parent))
            .unwrap_or_else(|_| parent.to_path_buf())
    };
    let child = if child.is_absolute() {
        child.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(child))
            .unwrap_or_else(|_| child.to_path_buf())
    };
    child == parent || child.starts_with(&parent)
}

fn encode_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn encode_query(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else if byte == b' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn parse_timestamp_ms(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.len() < 19 {
        return None;
    }
    let year: i64 = trimmed.get(0..4)?.parse().ok()?;
    let month: i64 = trimmed.get(5..7)?.parse().ok()?;
    let day: i64 = trimmed.get(8..10)?.parse().ok()?;
    let hour: i64 = trimmed.get(11..13)?.parse().ok()?;
    let minute: i64 = trimmed.get(14..16)?.parse().ok()?;
    let second: i64 = trimmed.get(17..19)?.parse().ok()?;
    let mut millis = 0i64;
    let mut rest = &trimmed[19..];
    if let Some(stripped) = rest.strip_prefix('.') {
        let digits: String = stripped
            .chars()
            .take_while(|character| character.is_ascii_digit())
            .collect();
        if !digits.is_empty() {
            let clamped = &digits[..digits.len().min(3)];
            let padded = format!("{clamped:0<3}");
            millis = padded[..3].parse().unwrap_or(0);
        }
        rest = &stripped[digits.len()..];
    }
    let days = days_from_civil(year, month, day);
    let mut seconds = days * 86_400 + hour * 3600 + minute * 60 + second;
    if let Some(zone) = rest.strip_prefix('+').or_else(|| rest.strip_prefix('-')) {
        let sign = if rest.starts_with('-') { -1 } else { 1 };
        if zone.len() >= 5 {
            if let (Ok(zone_hour), Ok(zone_minute)) =
                (zone[0..2].parse::<i64>(), zone[3..5].parse::<i64>())
            {
                seconds -= sign * (zone_hour * 3600 + zone_minute * 60);
            }
        }
    }
    Some(seconds * 1000 + millis)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = (month + 9) % 12;
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}
