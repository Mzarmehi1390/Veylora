use serde_json::Value;
use std::path::Path;

/// Reads a JSON file, falling back to `None` when it is missing or invalid.
///
/// An unreadable file is moved aside (`.corrupt-<time>`) instead of silently
/// discarding the user's data: the app keeps working with defaults and the old
/// file is still there to look at.
pub fn read_json(file: &Path) -> Option<Value> {
    let raw = std::fs::read_to_string(file).ok()?;
    match serde_json::from_str::<Value>(&raw) {
        Ok(value) => Some(value),
        Err(error) => {
            let name = file
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".to_string());
            let backup = file.with_file_name(format!("{name}.corrupt-{}", now_millis()));
            let _ = std::fs::rename(file, &backup);
            eprintln!(
                "[storage] {} is not valid JSON ({error}); moved to {}",
                file.display(),
                backup.display()
            );
            None
        }
    }
}

/// Writes JSON atomically: a temporary file is renamed over the target so a
/// crash mid-write never leaves a truncated settings file behind.
pub fn write_json(file: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let name = file
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let tmp = file.with_file_name(format!("{name}.{}.tmp", std::process::id()));
    let text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    std::fs::write(&tmp, text.as_bytes()).map_err(|error| error.to_string())?;
    std::fs::rename(&tmp, file).map_err(|error| error.to_string())?;
    Ok(())
}

pub fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}
