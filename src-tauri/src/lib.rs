mod adapters;
mod diff;
mod ipc;
mod types;
mod watch;

use adapters::filesystem::FilesystemAdapter;
use diff::{diff_counts, diff_file};
use ipc::{
    adapter_get_node, adapter_list_children, adapter_preview, adapter_root, default_root,
    open_in_app, pick_folder, reveal_in_folder, set_adapter, AdapterRegistry,
};
use watch::{watch_start, watch_stop, WatchRegistry};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AdapterRegistry::new(FilesystemAdapter::new(default_root())))
        .manage(WatchRegistry::default())
        .invoke_handler(tauri::generate_handler![
            adapter_root,
            adapter_list_children,
            adapter_get_node,
            adapter_preview,
            set_adapter,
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
