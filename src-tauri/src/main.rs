// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::var("VEYLORA_SSH_ASKPASS").is_ok() {
        if let Ok(password) = std::env::var("VEYLORA_SSH_PASSWORD") {
            println!("{password}");
        }
        return;
    }
    veylora_lib::run()
}
