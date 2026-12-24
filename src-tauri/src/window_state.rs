use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::WebviewWindow;

use crate::json_store::read_json;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub maximized: bool,
}

fn default_state() -> WindowState {
    WindowState {
        width: 1440.0,
        height: 900.0,
        x: None,
        y: None,
        maximized: false,
    }
}

pub fn load(file: &Path) -> WindowState {
    let mut state = default_state();
    let Some(stored) = read_json(file) else {
        return state;
    };
    if let Some(width) = stored.get("width").and_then(|value| value.as_f64()) {
        if width >= 200.0 {
            state.width = width;
        }
    }
    if let Some(height) = stored.get("height").and_then(|value| value.as_f64()) {
        if height >= 150.0 {
            state.height = height;
        }
    }
    state.x = stored.get("x").and_then(|value| value.as_f64());
    state.y = stored.get("y").and_then(|value| value.as_f64());
    state.maximized = stored
        .get("maximized")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    state
}

/// Drops a saved position that is no longer on any connected monitor so the
/// window cannot open off-screen after a monitor is unplugged.
pub fn ensure_on_screen(app: &tauri::AppHandle, state: &mut WindowState) {
    if let (Some(x), Some(y)) = (state.x, state.y) {
        let monitors = app.available_monitors().unwrap_or_default();
        let visible = monitors.iter().any(|monitor| {
            let scale = monitor.scale_factor();
            let area_x = monitor.position().x as f64 / scale;
            let area_y = monitor.position().y as f64 / scale;
            let area_w = monitor.size().width as f64 / scale;
            let area_h = monitor.size().height as f64 / scale;
            x >= area_x - 80.0
                && y >= area_y - 40.0
                && x < area_x + area_w - 80.0
                && y < area_y + area_h - 40.0
        });
        if !visible {
            state.x = None;
            state.y = None;
            state.maximized = false;
        }
    }
}

/// Captures the current window bounds. While maximized or fullscreen the last
/// restored bounds are kept so un-maximizing restores the right size.
pub fn capture(window: &WebviewWindow, state: &Mutex<WindowState>) -> WindowState {
    let mut current = match state.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let maximized = window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false);
    if !maximized && !window.is_minimized().unwrap_or(false) {
        if let (Ok(size), Ok(position), Ok(scale)) =
            (window.inner_size(), window.outer_position(), window.scale_factor())
        {
            let logical_size = size.to_logical::<f64>(scale);
            let logical_position = position.to_logical::<f64>(scale);
            if logical_size.width >= 1.0 && logical_size.height >= 1.0 {
                current.width = logical_size.width;
                current.height = logical_size.height;
                current.x = Some(logical_position.x);
                current.y = Some(logical_position.y);
            }
        }
    }
    current.maximized = maximized;
    current.clone()
}
