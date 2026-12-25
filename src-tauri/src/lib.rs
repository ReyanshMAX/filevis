mod adapters;
mod ipc;
mod types;

use adapters::filesystem::FilesystemAdapter;
use ipc::{
    adapter_get_node, adapter_list_children, adapter_preview, adapter_root, default_root,
    set_adapter, AdapterRegistry,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AdapterRegistry::new(FilesystemAdapter::new(default_root())))
        .invoke_handler(tauri::generate_handler![
            adapter_root,
            adapter_list_children,
            adapter_get_node,
            adapter_preview,
            set_adapter,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
