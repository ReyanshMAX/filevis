mod adapters;
mod diff;
mod ipc;
mod types;
mod watch;

use diff::{diff_counts, diff_file};
use ipc::{
    adapter_get_node, adapter_list_children, adapter_preview, adapter_root, open_in_app,
    open_source, pick_folder, reveal_in_folder, Sources,
};
use watch::{watch_start, watch_stop, WatchRegistry};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    diff::share_opened_files();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Sources::default())
        .manage(WatchRegistry::default())
        .invoke_handler(tauri::generate_handler![
            open_source,
            adapter_root,
            adapter_list_children,
            adapter_get_node,
            adapter_preview,
            open_in_app,
            reveal_in_folder,
            watch_start,
            watch_stop,
            diff_file,
            diff_counts,
            pick_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
