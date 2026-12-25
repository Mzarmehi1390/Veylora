mod commands;
mod debug;
mod fs_ops;
mod git;
mod index;
mod json_store;
mod lsp;
mod search;
mod settings;
mod state;
mod terminal;
mod watcher;
mod window_state;
mod workspace;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // The single-instance plugin must be registered first so a second launch
    // is detected before the rest of the setup runs.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            commands::handle_second_instance(app, args, cwd);
        }));
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            commands::setup(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::app_get_path,
            commands::app_open_external,
            commands::app_show_item_in_folder,
            commands::app_take_launch_folder,
            commands::app_quit,
            commands::app_relaunch,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close,
            commands::window_is_maximized,
            commands::window_set_fullscreen,
            commands::window_is_fullscreen,
            commands::window_zoom,
            commands::window_reset_zoom,
            commands::dialog_open_folder,
            commands::dialog_open_file,
            commands::dialog_save_file,
            commands::workspace_bootstrap,
            commands::workspace_open,
            commands::workspace_close,
            commands::workspace_get_root,
            commands::workspace_recent,
            commands::workspace_remove_recent,
            commands::workspace_list_files,
            commands::search_run,
            commands::search_replace_all,
            commands::fs_read_dir,
            commands::fs_read_file,
            commands::fs_read_binary,
            commands::fs_write_file,
            commands::fs_create_file,
            commands::fs_create_dir,
            commands::fs_rename,
            commands::fs_delete,
            commands::fs_exists,
            commands::fs_stat,
            commands::fs_copy_path,
            commands::fs_reveal,
            commands::settings_get,
            commands::settings_update,
            commands::settings_scope,
            commands::settings_reload_workspace,
            commands::settings_open_file,
            commands::terminal_create,
            commands::terminal_profiles,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_kill,
            commands::terminal_ack,
            commands::git_status,
            commands::git_diff,
            commands::git_blame,
            commands::git_staged_diff,
            commands::git_stage,
            commands::git_unstage,
            commands::git_discard,
            commands::git_commit,
            commands::git_branches,
            commands::git_checkout,
            commands::git_checkout_remote,
            commands::git_init,
            commands::git_log,
            commands::git_branch_listing,
            commands::git_create_branch,
            commands::git_delete_branch,
            commands::git_rename_branch,
            commands::git_merge,
            commands::git_fetch,
            commands::git_pull,
            commands::git_push,
            commands::git_stash,
            commands::git_stash_list,
            commands::git_stash_apply,
            commands::git_stash_pop,
            commands::git_stash_drop,
            commands::git_commit_details,
            commands::git_commit_file_diff,
            commands::lsp_ensure,
            commands::lsp_request,
            commands::lsp_notify,
            commands::lsp_status,
            commands::lsp_languages,
            commands::lsp_restart,
            commands::debug_start,
            commands::debug_stop,
            commands::debug_restart,
            commands::debug_continue,
            commands::debug_pause,
            commands::debug_step,
            commands::debug_set_breakpoints,
            commands::debug_set_function_breakpoints,
            commands::debug_set_exception_breakpoints,
            commands::debug_scopes,
            commands::debug_variables,
            commands::debug_evaluate,
            commands::debug_session,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Veylora");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            commands::shutdown(handle);
        }
    });
}
