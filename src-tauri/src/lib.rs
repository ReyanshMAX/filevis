mod adapters;
mod ipc;
mod types;
mod watch;

use adapters::filesystem::FilesystemAdapter;
use ipc::{
    adapter_get_node, adapter_list_children, adapter_preview, adapter_root, default_root,
    open_in_app, reveal_in_folder, set_adapter, AdapterRegistry,
};
use watch::{watch_start, watch_stop, WatchRegistry};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
