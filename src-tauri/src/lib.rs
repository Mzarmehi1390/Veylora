mod ai;
mod commands;
mod crypto;
mod debug;
mod extensions;
mod fs_ops;
mod git;
mod history;
mod index;
mod json_store;
mod jsonc;
mod lsp;
mod perf;
mod remote;
mod search;
mod settings;
mod state;
mod tasks;
mod terminal;
mod watcher;
mod window_state;
mod workspace;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    perf::mark_process_start();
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
            commands::workspace_restore,
            commands::workspace_create_file,
            commands::workspace_add_root,
            commands::workspace_remove_root,
            commands::workspace_set_active_root,
            commands::workspace_close,
            commands::workspace_get_root,
            commands::workspace_recent,
            commands::workspace_remove_recent,
            commands::workspace_list_files,
            commands::remote_profiles,
            commands::remote_save_profile,
            commands::remote_delete_profile,
            commands::remote_connect,
            commands::remote_disconnect,
            commands::remote_status,
            commands::remote_reconnect,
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
            commands::history_list,
            commands::history_read,
            commands::history_restore,
            commands::history_delete,
            commands::history_clear,
            commands::tasks_list,
            commands::tasks_run,
            commands::tasks_run_label,
            commands::tasks_terminate,
            commands::tasks_running,
            commands::ai_start,
            commands::ai_abort,
            commands::ai_run_command,
            commands::extensions_list,
            commands::extensions_contributions,
            commands::extensions_search,
            commands::extensions_install,
            commands::extensions_install_vsix,
            commands::extensions_uninstall,
            commands::extensions_set_enabled,
            commands::extensions_open_folder,
            commands::extensions_reload,
            commands::extensions_activate_all,
            commands::extensions_activate_language,
            commands::extensions_activate_view,
            commands::extensions_execute_command,
            commands::extensions_provide_language,
            commands::extensions_tree_children,
            commands::extensions_resolve_webview_view,
            commands::extensions_webview_message,
            commands::extensions_webview_disposed,
            commands::extensions_notify,
            commands::extensions_respond,
            commands::tests_snapshot,
            commands::tests_activate,
            commands::tests_run,
            commands::tests_resolve,
            commands::tests_refresh,
            commands::tests_cancel,
            commands::perf_snapshot,
            commands::perf_mark,
            commands::perf_interactive,
            commands::perf_report_metrics,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Veylora");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            commands::shutdown(handle);
        }
    });
}
