use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Node {
    pub id: String,
    pub parent_id: Option<String>,
    pub node_type: NodeType,
    pub label: String,
    pub metadata: serde_json::Value,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum NodeType {
    Folder,
    File,
    Project,
    Task,
    Function,
    Class,
    Identifier,
    Commit,
    Branch,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AdapterResult {
    pub nodes: Vec<Node>,
    /// How many children exist. More than `nodes` when the listing was cut short.
    pub total: usize,
}

/// Content for the detail panel. Mirrors `NodePreview` in `src/adapters/adapter.ts`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum NodePreview {
    Text { text: String, truncated: bool },
    Image { data_url: String },
    None { reason: String },
}
