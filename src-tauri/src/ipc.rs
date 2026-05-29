use tauri::State;
use tokio::sync::RwLock;

use crate::adapters::{Adapter, filesystem::FilesystemAdapter, git::GitAdapter};
use crate::types::{AdapterResult, Node};

pub struct AdapterRegistry {
    pub adapter: RwLock<Box<dyn Adapter>>,
}

impl AdapterRegistry {
    pub fn new(adapter: Box<dyn Adapter>) -> Self {
        Self {
            adapter: RwLock::new(adapter),
        }
    }
}

#[tauri::command]
pub async fn adapter_root(registry: State<'_, AdapterRegistry>) -> Result<Node, String> {
    registry
        .adapter
        .read()
        .await
        .root()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn adapter_list_children(
    registry: State<'_, AdapterRegistry>,
    parent_id: String,
) -> Result<AdapterResult, String> {
    registry
        .adapter
        .read()
        .await
        .list_children(&parent_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn adapter_get_node(
    registry: State<'_, AdapterRegistry>,
    id: String,
) -> Result<Node, String> {
    registry
        .adapter
        .read()
        .await
        .get_node(&id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_adapter(
    registry: State<'_, AdapterRegistry>,
    name: String,
    config: serde_json::Value,
) -> Result<(), String> {
    match name.as_str() {
        "filesystem" => {
            let path_str = config["path"]
                .as_str()
                .ok_or_else(|| "config.path must be a string".to_string())?;
            let path = std::path::PathBuf::from(path_str);
            let new_adapter = Box::new(FilesystemAdapter::new(path));
            *registry.adapter.write().await = new_adapter;
            Ok(())
        }
        "git" => {
            let path_str = config["path"]
                .as_str()
                .ok_or_else(|| "config.path must be a string".to_string())?;
            let path = std::path::PathBuf::from(path_str);
            let new_adapter = Box::new(GitAdapter::new(path));
            *registry.adapter.write().await = new_adapter;
            Ok(())
        }
        other => Err(format!("unknown adapter: {}", other)),
    }
}
