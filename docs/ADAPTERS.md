# ADAPTERS.md

Data adapters convert external data sources into a uniform `{nodes, edges}` shape that the rest of the engine consumes. Filesystem adapter is the v1 implementation. Future adapters plug in by implementing the same trait.

---

## Data model

### Node

```rust
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Node {
    pub id: String,                       // stable unique ID (e.g. absolute filesystem path)
    pub parent_id: Option<String>,
    pub node_type: NodeType,
    pub label: String,                    // display name
    pub metadata: serde_json::Value,      // adapter-specific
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
    Commit,        // git
    Branch,        // git
}
```

TS-side mirror in `src/state/types.ts`. Use `serde-tsify` or hand-mirror; type drift is the silent killer here, validate on receipt.

### Edge

```rust
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Edge {
    pub source: String,                   // node id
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
```

v1 renders only `Contains` edges. `DependsOn` / `References` may be computed but are hidden, surfaced as badge counts on nodes.

### Result envelope

```rust
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AdapterResult {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}
```

---

## Adapter trait

```rust
use async_trait::async_trait;
use anyhow::Result;

#[async_trait]
pub trait Adapter: Send + Sync {
    /// Display name for UI ("filesystem", "git", etc.)
    fn name(&self) -> &'static str;

    /// The starting node — typically the root of the data source.
    /// For filesystem, the path the user passed at launch.
    async fn root(&self) -> Result<Node>;

    /// Direct children of a node. Lazy: returns at most one level.
    async fn list_children(&self, parent_id: &str) -> Result<AdapterResult>;

    /// Single node lookup by id. Used when the cache misses on a known id.
    async fn get_node(&self, id: &str) -> Result<Node>;
}
```

### Laziness rule

Adapters **must not** walk transitively. `list_children('/foo')` returns exactly one level of children — not grandchildren, not the whole subtree. This is the contract that lets the engine handle arbitrarily large data sources without preloading.

If an adapter wants to precompute something for perf (e.g. git commit counts), do it incrementally and cache internally.

### Stable IDs

Node IDs must be stable across calls. For filesystem: absolute paths. For git: commit SHAs. For Supabase tasks (later): row UUIDs. The engine uses IDs as map keys for caching, hover state, animation targets — non-stable IDs cause silent visual bugs.

---

## IPC contract

Tauri commands in `src-tauri/src/ipc.rs`. All async, all return `Result<T, String>` (string error for serializability).

```rust
#[tauri::command]
async fn adapter_root(adapter: State<'_, AdapterRegistry>) -> Result<Node, String>;

#[tauri::command]
async fn adapter_list_children(
    adapter: State<'_, AdapterRegistry>,
    parent_id: String,
) -> Result<AdapterResult, String>;

#[tauri::command]
async fn adapter_get_node(
    adapter: State<'_, AdapterRegistry>,
    id: String,
) -> Result<Node, String>;

#[tauri::command]
async fn set_adapter(
    registry: State<'_, AdapterRegistry>,
    name: String,
    config: serde_json::Value,
) -> Result<(), String>;
```

The `AdapterRegistry` holds the currently-active adapter behind a `Mutex` (or `tokio::sync::RwLock`). `set_adapter` swaps it out. Frontend wrappers in `src/adapters/<name>.ts` call `invoke()` with typed responses.

---

## Filesystem adapter

`src-tauri/src/adapters/filesystem.rs`.

### Config

```rust
pub struct FilesystemAdapter {
    root_path: PathBuf,
}

impl FilesystemAdapter {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root_path: root.into() }
    }
}
```

Passed in via `set_adapter` with config `{ "path": "/Users/me/Projects" }`.

### list_children behavior

```rust
async fn list_children(&self, parent_id: &str) -> Result<AdapterResult> {
    let path = PathBuf::from(parent_id);
    let mut nodes = Vec::new();
    let mut edges = Vec::new();

    for entry in std::fs::read_dir(&path)? {
        let entry = entry?;
        let entry_path = entry.path();
        let metadata = entry.metadata()?;
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files (configurable later)
        if name.starts_with('.') { continue; }

        let node = Node {
            id: entry_path.to_string_lossy().to_string(),
            parent_id: Some(parent_id.to_string()),
            node_type: if metadata.is_dir() { NodeType::Folder } else { NodeType::File },
            label: name,
            metadata: serde_json::json!({
                "size": metadata.len(),
                "modified": metadata.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()),
                "is_symlink": metadata.is_symlink(),
            }),
        };

        edges.push(Edge {
            source: parent_id.to_string(),
            target: node.id.clone(),
            edge_type: EdgeType::Contains,
        });
        nodes.push(node);
    }

    Ok(AdapterResult { nodes, edges })
}
```

### root behavior

```rust
async fn root(&self) -> Result<Node> {
    let path = &self.root_path;
    let metadata = std::fs::metadata(path)?;
    Ok(Node {
        id: path.to_string_lossy().to_string(),
        parent_id: None,
        node_type: NodeType::Folder,
        label: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "/".to_string()),
        metadata: serde_json::json!({}),
    })
}
```

### Error handling

- Permission denied on a directory → return empty `AdapterResult`, don't error (UX: empty bubble vs hard crash).
- Path doesn't exist on launch → error, surface to user, no fallback.
- Symlinks: follow by default, but mark in metadata. Cycle detection deferred to post-MVP.

### Performance

- `read_dir` is plenty fast for typical folders (<10k entries). Don't preemptively switch to async I/O.
- If a folder has >500 entries, sort by recency and truncate display (yield a `truncated: true` flag in metadata). Truncation cap is configurable.

---

## Future adapters (skeletons, not v1)

### Git adapter
- Uses `git2` crate.
- Root = repo HEAD; children of a commit = its parent commits (so navigation = walking backward through history).
- Nodes typed as `Commit` or `Branch`.
- Metadata: author, timestamp, message.
- Edges: `Contains` between branch and its commits, parent-commit relationships as a separate edge type (deferred).

### AST adapter
- Uses `web-tree-sitter` (WASM) on the frontend, OR `tree-sitter` Rust crate on backend.
- Root = file; children = top-level definitions; their children = nested definitions.
- Nodes typed as `Function`, `Class`, `Identifier`.
- Metadata: line range, language, signature.

### Supabase / task adapter
- Uses `supabase` crate or raw `reqwest` against the REST API.
- Reads project/task tables. Schema-aware.
- Edges from foreign keys.

These are sketched here so the trait stays right for them. Do not implement in v1.

---

## Validation

On every IPC call from frontend:

1. Receive `AdapterResult`, validate the shape with a runtime schema check (zod or hand-rolled).
2. Reject and log if any node id is missing or any edge references an id not in `nodes` (orphan edges).
3. Dedupe nodes by id (defensive against adapter bugs).

This catches drift between Rust types and TS types early.
