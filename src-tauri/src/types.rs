use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Node {
    pub id: String,
    pub parent_id: Option<String>,
    pub node_type: NodeType,
    pub label: String,
    pub metadata: serde_json::Value,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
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
pub struct Edge {
    pub source: String,
    pub target: String,
    pub edge_type: EdgeType,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "snake_case")]
pub enum EdgeType {
    Contains,
    DependsOn,
    References,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AdapterResult {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}
