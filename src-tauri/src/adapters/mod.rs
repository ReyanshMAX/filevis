use async_trait::async_trait;
use anyhow::Result;
use crate::types::{Node, AdapterResult};

pub mod filesystem;
pub mod git;

#[async_trait]
pub trait Adapter: Send + Sync {
    fn name(&self) -> &'static str;
    async fn root(&self) -> Result<Node>;
    async fn list_children(&self, parent_id: &str) -> Result<AdapterResult>;
    async fn get_node(&self, id: &str) -> Result<Node>;
}
