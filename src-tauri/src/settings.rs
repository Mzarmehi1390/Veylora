use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

use crate::json_store::{read_json, write_json};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SettingsScopeInfo {
    pub has_workspace: bool,
    pub workspace_path: Option<String>,
    pub user_path: String,
}

/// User settings live in `<userData>/settings.json`; workspace settings live
/// in `<workspace>/.vscode/settings.json`. Workspace values override user
/// values and unknown VS Code keys are preserved when the workspace file is
/// written.
pub struct SettingsStore {
    user_path: PathBuf,
    workspace_root: Option<String>,
    user: Value,
    workspace: Map<String, Value>,
    computed: Value,
}

impl SettingsStore {
    pub fn load(user_dir: &Path) -> Self {
        let user_path = user_dir.join("settings.json");
        let stored = read_json(&user_path).unwrap_or(Value::Null);
        let user = merge_values(default_settings(), stored);
        if !user_path.exists() {
            let _ = write_json(&user_path, &user);
        }
        let mut store = Self {
            user_path,
            workspace_root: None,
            user,
            workspace: Map::new(),
            computed: Value::Null,
        };
        store.recompute();
        store
    }

    pub fn get(&self) -> Value {
        self.computed.clone()
    }

    pub fn scope(&self) -> SettingsScopeInfo {
        SettingsScopeInfo {
            has_workspace: self.workspace_root.is_some(),
            workspace_path: self.workspace_path(),
            user_path: self.user_path.to_string_lossy().to_string(),
        }
    }

    pub fn set_workspace_root(&mut self, root: Option<String>) {
        self.workspace_root = root;
        self.load_workspace_settings();
        self.recompute();
    }

    pub fn reload_workspace(&mut self) -> Value {
        self.load_workspace_settings();
        self.recompute();
        self.computed.clone()
    }

    pub fn update(&mut self, patch: &Value, target: &str) -> Result<Value, String> {
        if target == "workspace" {
            let Some(root) = self.workspace_root.clone() else {
                return Err("Open a folder before changing workspace settings.".to_string());
            };
            let target_path = Path::new(&root).join(".vscode").join("settings.json");
            let mut raw = read_json(&target_path)
                .and_then(|value| value.as_object().cloned())
                .unwrap_or_default();
            if let Some(patch_object) = patch.as_object() {
                for (key, value) in patch_object {
                    raw.insert(key.clone(), value.clone());
                }
            }
            if let Some(parent) = target_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            write_json(&target_path, &Value::Object(raw))?;
            self.load_workspace_settings();
        } else {
            let merged = merge_values(self.user.clone(), patch.clone());
            write_json(&self.user_path, &merged)?;
            self.user = merged;
        }
        self.recompute();
        Ok(self.computed.clone())
    }

    fn workspace_path(&self) -> Option<String> {
        self.workspace_root
            .as_ref()
            .map(|root| Path::new(root).join(".vscode").join("settings.json").to_string_lossy().to_string())
    }

    fn load_workspace_settings(&mut self) {
        self.workspace = Map::new();
        let Some(root) = self.workspace_root.clone() else {
            return;
        };
        let target = Path::new(&root).join(".vscode").join("settings.json");
        let raw = read_json(&target)
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default();
        self.workspace = workspace_settings_from_json(&raw);
    }

    fn recompute(&mut self) {
        let mut computed = self.user.clone();
        if let Some(object) = computed.as_object_mut() {
            for (key, value) in &self.workspace {
                match key.as_str() {
                    "ai" => {
                        let mut merged = object
                            .get("ai")
                            .and_then(|current| current.as_object())
                            .cloned()
                            .unwrap_or_default();
                        if let Some(patch) = value.as_object() {
                            for (inner_key, inner_value) in patch {
                                merged.insert(inner_key.clone(), inner_value.clone());
                            }
                        }
                        object.insert("ai".to_string(), Value::Object(merged));
                    }
                    _ => {
                        object.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        self.computed = computed;
    }
}

/// Mirrors the settings merge of the original TypeScript core: nested `ai`
/// objects are merged key by key, `lsp` keeps `enabled`/`servers`, everything
/// else is replaced wholesale.
pub fn merge_values(base: Value, patch: Value) -> Value {
    let mut result = base.as_object().cloned().unwrap_or_default();
    let Some(patch_object) = patch.as_object() else {
        return Value::Object(result);
    };
    for (key, value) in patch_object {
        match key.as_str() {
            "ai" => {
                let mut merged = result
                    .get("ai")
                    .and_then(|current| current.as_object())
                    .cloned()
                    .unwrap_or_default();
                if let Some(patch) = value.as_object() {
                    for (inner_key, inner_value) in patch {
                        merged.insert(inner_key.clone(), inner_value.clone());
                    }
                }
                result.insert("ai".to_string(), Value::Object(merged));
            }
            "lsp" => {
                let base_lsp = result
                    .get("lsp")
                    .and_then(|current| current.as_object())
                    .cloned()
                    .unwrap_or_default();
                let enabled = value
                    .get("enabled")
                    .and_then(|entry| entry.as_bool())
                    .or_else(|| base_lsp.get("enabled").and_then(|entry| entry.as_bool()))
                    .unwrap_or(true);
                let servers = match value.get("servers") {
                    Some(Value::Array(list)) => list.clone(),
                    _ => base_lsp
                        .get("servers")
                        .and_then(|entry| entry.as_array())
                        .cloned()
                        .unwrap_or_default(),
                };
                result.insert("lsp".to_string(), json!({ "enabled": enabled, "servers": servers }));
            }
            _ => {
                result.insert(key.clone(), value.clone());
            }
        }
    }
    Value::Object(result)
}

pub fn default_settings() -> Value {
    json!({
        "theme": "veylora-dark",
        "extensionTheme": "",
        "fontSize": 14,
        "fontFamily": "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace",
        "fontLigatures": true,
        "lineHeight": 1.65,
        "tabSize": 2,
        "insertSpaces": true,
        "wordWrap": false,
        "minimap": true,
        "smoothScrolling": true,
        "cursorBlinking": "smooth",
        "bracketPairColorization": true,
        "renderWhitespace": "selection",
        "autoSave": "off",
        "autoSaveDelay": 1000,
        "formatOnSave": false,
        "trimTrailingWhitespace": false,
        "insertFinalNewline": false,
        "terminalFontSize": 13,
        "terminalFontFamily": "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
        "terminalCursorBlink": true,
        "terminalScrollback": 5000,
        "autoReveal": true,
        "confirmDelete": true,
        "explorerExclude": [],
        "searchExclude": ["node_modules", ".git", "dist", "build", "out", ".next", "coverage", ".cache"],
        "wordBasedSuggestions": true,
        "breadcrumbs": true,
        "stickyScroll": true,
        "ai": {
            "provider": "none",
            "endpoint": "http://127.0.0.1:11434",
            "model": "qwen2.5-coder:7b",
            "apiKey": "",
            "temperature": 0.2,
            "inlineCompletions": true
        },
        "lsp": {
            "enabled": true,
            "servers": []
        }
    })
}

const NATIVE_KEYS: &[&str] = &[
    "theme",
    "extensionTheme",
    "fontSize",
    "fontFamily",
    "fontLigatures",
    "lineHeight",
    "tabSize",
    "insertSpaces",
    "wordWrap",
    "minimap",
    "smoothScrolling",
    "cursorBlinking",
    "bracketPairColorization",
    "renderWhitespace",
    "autoSave",
    "autoSaveDelay",
    "formatOnSave",
    "trimTrailingWhitespace",
    "insertFinalNewline",
    "terminalFontSize",
    "terminalFontFamily",
    "terminalCursorBlink",
    "terminalScrollback",
    "autoReveal",
    "confirmDelete",
    "explorerExclude",
    "searchExclude",
    "wordBasedSuggestions",
    "breadcrumbs",
    "stickyScroll",
    "ai",
    "lsp",
];

/// Maps the most common VS Code setting keys onto Veylora's configuration
/// model and copies Veylora's native flat keys through unchanged.
pub fn workspace_settings_from_json(raw: &Map<String, Value>) -> Map<String, Value> {
    let mut result = Map::new();
    for key in NATIVE_KEYS {
        if let Some(value) = raw.get(*key) {
            result.insert((*key).to_string(), value.clone());
        }
    }

    let bool_value = |key: &str| raw.get(key).and_then(|value| value.as_bool());
    let num_value = |key: &str| raw.get(key).and_then(|value| value.as_f64());
    let str_value = |key: &str| raw.get(key).and_then(|value| value.as_str()).map(|text| text.to_string());

    if let Some(value) = num_value("editor.fontSize") {
        result.insert("fontSize".to_string(), json!(value));
    }
    if let Some(value) = str_value("editor.fontFamily") {
        result.insert("fontFamily".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.fontLigatures") {
        result.insert("fontLigatures".to_string(), json!(value));
    }
    if let Some(value) = num_value("editor.tabSize") {
        result.insert("tabSize".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.insertSpaces") {
        result.insert("insertSpaces".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.minimap.enabled") {
        result.insert("minimap".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.smoothScrolling") {
        result.insert("smoothScrolling".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.suggest.showWords") {
        result.insert("wordBasedSuggestions".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.stickyScroll.enabled") {
        result.insert("stickyScroll".to_string(), json!(value));
    }
    if let Some(value) = bool_value("breadcrumbs.enabled") {
        result.insert("breadcrumbs".to_string(), json!(value));
    }
    if let Some(value) = bool_value("editor.formatOnSave") {
        result.insert("formatOnSave".to_string(), json!(value));
    }
    if let Some(value) = bool_value("files.trimTrailingWhitespace") {
        result.insert("trimTrailingWhitespace".to_string(), json!(value));
    }
    if let Some(value) = bool_value("files.insertFinalNewline") {
        result.insert("insertFinalNewline".to_string(), json!(value));
    }
    if let Some(value) = bool_value("explorer.confirmDelete") {
        result.insert("confirmDelete".to_string(), json!(value));
    }
    if let Some(value) = num_value("terminal.integrated.fontSize") {
        result.insert("terminalFontSize".to_string(), json!(value));
    }
    if let Some(value) = str_value("terminal.integrated.fontFamily") {
        result.insert("terminalFontFamily".to_string(), json!(value));
    }
    if let Some(value) = num_value("terminal.integrated.scrollback") {
        result.insert("terminalScrollback".to_string(), json!(value));
    }
    if let Some(value) = bool_value("terminal.integrated.cursorBlinking") {
        result.insert("terminalCursorBlink".to_string(), json!(value));
    }
    if let Some(value) = num_value("files.autoSaveDelay") {
        result.insert("autoSaveDelay".to_string(), json!(value));
    }

    if let Some(word_wrap) = str_value("editor.wordWrap") {
        result.insert("wordWrap".to_string(), json!(word_wrap != "off"));
    }

    if let Some(auto_save) = str_value("files.autoSave") {
        if matches!(auto_save.as_str(), "off" | "afterDelay" | "onFocusChange") {
            result.insert("autoSave".to_string(), json!(auto_save));
        }
    }

    if let Some(cursor_blinking) = str_value("editor.cursorBlinking") {
        if matches!(
            cursor_blinking.as_str(),
            "blink" | "smooth" | "phase" | "expand" | "solid"
        ) {
            result.insert("cursorBlinking".to_string(), json!(cursor_blinking));
        }
    }

    if let Some(render_whitespace) = str_value("editor.renderWhitespace") {
        if matches!(
            render_whitespace.as_str(),
            "none" | "boundary" | "selection" | "trailing" | "all"
        ) {
            result.insert("renderWhitespace".to_string(), json!(render_whitespace));
        }
    }

    if let Some(value) = bool_value("editor.bracketPairColorization.enabled") {
        result.insert("bracketPairColorization".to_string(), json!(value));
    }

    if let Some(files_exclude) = raw.get("files.exclude").and_then(|value| value.as_object()) {
        let patterns: Vec<String> = files_exclude
            .iter()
            .filter(|(_, value)| value.as_bool() == Some(true))
            .map(|(pattern, _)| pattern.replace('\\', "/"))
            .collect();
        result.insert("explorerExclude".to_string(), json!(patterns));
    }

    if let Some(search_exclude) = raw.get("search.exclude").and_then(|value| value.as_object()) {
        let patterns: Vec<String> = search_exclude
            .iter()
            .filter(|(_, value)| value.as_bool() == Some(true))
            .map(|(pattern, _)| pattern.replace('\\', "/"))
            .collect();
        result.insert("searchExclude".to_string(), json!(patterns));
    }

    result
}
