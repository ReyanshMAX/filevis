use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result};
use async_trait::async_trait;
use serde_json::json;

use crate::types::{AdapterResult, Edge, EdgeType, Node, NodeType};

use super::Adapter;

pub struct FilesystemAdapter {
    root_path: PathBuf,
}

impl FilesystemAdapter {
    pub fn new(root_path: PathBuf) -> Self {
        Self { root_path }
    }

    fn path_to_node(path: &Path, parent_id: Option<String>) -> Result<Node> {
        let metadata = std::fs::symlink_metadata(path)
            .with_context(|| format!("failed to stat {}", path.display()))?;

        let is_symlink = metadata.file_type().is_symlink();
        // Resolve to real metadata for size/modified (follow symlink if needed)
        let real_metadata = if is_symlink {
            std::fs::metadata(path).unwrap_or(metadata.clone())
        } else {
            metadata.clone()
        };

        let size = real_metadata.len();
        let modified: Option<u64> = real_metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs());

        let node_type = if real_metadata.is_dir() {
            NodeType::Folder
        } else {
            NodeType::File
        };

        let id = path
            .canonicalize()
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .to_string();

        let label = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| id.clone());

        Ok(Node {
            id,
            parent_id,
            node_type,
            label,
            metadata: json!({
                "size": size,
                "modified": modified,
                "is_symlink": is_symlink,
            }),
        })
    }
}

#[async_trait]
impl Adapter for FilesystemAdapter {
    fn name(&self) -> &'static str {
        "filesystem"
    }

    async fn root(&self) -> Result<Node> {
        Self::path_to_node(&self.root_path, None)
    }

    async fn list_children(&self, parent_id: &str) -> Result<AdapterResult> {
        let dir_path = PathBuf::from(parent_id);

        let read_dir = match std::fs::read_dir(&dir_path) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return Ok(AdapterResult {
                    nodes: vec![],
                    edges: vec![],
                });
            }
            Err(e) => return Err(e.into()),
        };

        let mut nodes = Vec::new();
        let mut edges = Vec::new();

        for entry in read_dir {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };

            let file_name = entry.file_name();
            let name = file_name.to_string_lossy();

            // Skip hidden entries (starting with '.')
            if name.starts_with('.') {
                continue;
            }

            let node = match Self::path_to_node(&entry.path(), Some(parent_id.to_string())) {
                Ok(n) => n,
                Err(_) => continue,
            };

            let edge = Edge {
                source: parent_id.to_string(),
                target: node.id.clone(),
                edge_type: EdgeType::Contains,
            };

            nodes.push(node);
            edges.push(edge);
        }

        Ok(AdapterResult { nodes, edges })
    }

    async fn get_node(&self, id: &str) -> Result<Node> {
        let path = PathBuf::from(id);
        // Determine parent_id from parent directory
        let parent_id = path
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .map(|p| p.to_string_lossy().to_string());

        Self::path_to_node(&path, parent_id)
    }
}
