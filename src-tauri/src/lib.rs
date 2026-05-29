mod types;
mod adapters;
mod ipc;

use adapters::filesystem::FilesystemAdapter;
use ipc::{AdapterRegistry, adapter_root, adapter_list_children, adapter_get_node, set_adapter};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let default_root = std::env::var("ATLAS_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."))
        });
    let default_adapter = Box::new(FilesystemAdapter::new(default_root));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AdapterRegistry::new(default_adapter))
        .invoke_handler(tauri::generate_handler![
            adapter_root,
            adapter_list_children,
            adapter_get_node,
            set_adapter,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
