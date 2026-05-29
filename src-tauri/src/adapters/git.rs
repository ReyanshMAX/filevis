use git2::Repository;
use std::path::PathBuf;
use anyhow::{Result, anyhow};
use async_trait::async_trait;

use crate::adapters::Adapter;
use crate::types::{AdapterResult, Edge, EdgeType, Node, NodeType};

pub struct GitAdapter {
    repo_path: PathBuf,
}

impl GitAdapter {
    pub fn new(repo_path: impl Into<PathBuf>) -> Self {
        Self { repo_path: repo_path.into() }
    }
}

#[async_trait]
impl Adapter for GitAdapter {
    fn name(&self) -> &'static str { "git" }

    async fn root(&self) -> Result<Node> {
        let repo = Repository::open(&self.repo_path)?;
        let head = repo.head()?;
        let commit = head.peel_to_commit()?;
        let id = commit.id().to_string();
        let short_msg = commit
            .summary()
            .unwrap_or("(no message)")
            .chars()
            .take(72)
            .collect::<String>();
        Ok(Node {
            id: id.clone(),
            parent_id: None,
            node_type: NodeType::Commit,
            label: short_msg,
            metadata: serde_json::json!({
                "author": commit.author().name().unwrap_or("unknown"),
                "timestamp": commit.time().seconds(),
                "sha": &id[..7],
            }),
        })
    }

    async fn list_children(&self, parent_id: &str) -> Result<AdapterResult> {
        let repo = Repository::open(&self.repo_path)?;
        let oid = git2::Oid::from_str(parent_id)
            .map_err(|e| anyhow!(e.to_string()))?;
        let commit = repo.find_commit(oid)?;

        let mut nodes = Vec::new();
        let mut edges = Vec::new();

        for parent in commit.parents() {
            let parent_id_str = parent.id().to_string();
            let short_msg = parent
                .summary()
                .unwrap_or("(no message)")
                .chars()
                .take(72)
                .collect::<String>();
            nodes.push(Node {
                id: parent_id_str.clone(),
                parent_id: Some(parent_id.to_string()),
                node_type: NodeType::Commit,
                label: short_msg,
                metadata: serde_json::json!({
                    "author": parent.author().name().unwrap_or("unknown"),
                    "timestamp": parent.time().seconds(),
                    "sha": &parent_id_str[..7],
                }),
            });
            edges.push(Edge {
                source: parent_id.to_string(),
                target: parent_id_str,
                edge_type: EdgeType::Contains,
            });
        }

        Ok(AdapterResult { nodes, edges })
    }

    async fn get_node(&self, id: &str) -> Result<Node> {
        let repo = Repository::open(&self.repo_path)?;
        let oid = git2::Oid::from_str(id)
            .map_err(|e| anyhow!(e.to_string()))?;
        let commit = repo.find_commit(oid)?;
        let id_str = commit.id().to_string();
        let short_msg = commit
            .summary()
            .unwrap_or("(no message)")
            .chars()
            .take(72)
            .collect::<String>();
        Ok(Node {
            id: id_str.clone(),
            parent_id: None,
            node_type: NodeType::Commit,
            label: short_msg,
            metadata: serde_json::json!({
                "author": commit.author().name().unwrap_or("unknown"),
                "timestamp": commit.time().seconds(),
                "sha": &id_str[..7],
            }),
        })
    }
}
