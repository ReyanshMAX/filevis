use crate::types::{AdapterResult, Node, NodePreview};
use anyhow::Result;
use std::path::PathBuf;

pub mod filesystem;
pub mod git;

/// A data source for the scene.
///
/// Methods are blocking. `ipc.rs` runs them on the blocking thread pool, so an
/// adapter can use ordinary file IO. Error messages are shown to the user as is.
pub trait Adapter: Send + Sync {
    /// Also used to check an adapter before it becomes the active one, so it must
    /// fail if the source cannot be opened.
    fn root(&self) -> Result<Node>;
    fn list_children(&self, parent_id: &str) -> Result<AdapterResult>;
    fn get_node(&self, id: &str) -> Result<Node>;
    fn preview(&self, id: &str) -> Result<NodePreview>;
    /// Where the node is on disk, for opening it in another program.
    fn local_path(&self, id: &str) -> Result<PathBuf>;
}
