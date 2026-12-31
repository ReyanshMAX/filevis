use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use serde_json::Value;
use tauri::{async_runtime::spawn_blocking, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{oneshot, RwLock};

use crate::adapters::{filesystem, filesystem::FilesystemAdapter, git::GitAdapter, Adapter};
use crate::diff::Baselines;
use crate::types::{AdapterResult, Node, NodePreview};

/// What is open in the scene.
pub(crate) struct Source {
    pub adapter: Box<dyn Adapter>,
    /// Kept when the same folder is opened again, as its watch then goes on.
    pub baselines: Arc<Baselines>,
    /// None until the frontend has opened something.
    root_id: Option<String>,
}

pub struct AdapterRegistry {
    source: RwLock<Arc<Source>>,
    /// Number of the latest `set` call. Older ones that finish late are dropped.
    latest_set: AtomicU64,
}

impl AdapterRegistry {
    pub fn new(adapter: impl Adapter + 'static) -> Self {
        Self {
            source: RwLock::new(Arc::new(Source {
                adapter: Box::new(adapter),
                baselines: Arc::default(),
                root_id: None,
            })),
            latest_set: AtomicU64::new(0),
        }
    }

    /// Runs `task` with the active adapter on the blocking thread pool.
    pub(crate) async fn run<T: Send + 'static>(
        &self,
        task: impl FnOnce(&dyn Adapter) -> Result<T> + Send + 'static,
    ) -> Result<T, String> {
        self.run_on_source(move |source| task(source.adapter.as_ref()))
            .await
    }

    pub(crate) async fn run_on_source<T: Send + 'static>(
        &self,
        task: impl FnOnce(&Source) -> Result<T> + Send + 'static,
    ) -> Result<T, String> {
        // Cloned so that slow file IO does not hold the lock.
        let source = self.source.read().await.clone();
        run_blocking(move || task(&source)).await
    }

    /// Replaces the active adapter, or keeps it if the new one cannot be opened.
    async fn set(&self, name: String, config: Value) -> Result<(), String> {
        let ticket = self.latest_set.fetch_add(1, Ordering::SeqCst) + 1;
        let (adapter, root_id) = run_blocking(move || {
            let adapter = open_adapter(&name, &config)?;
            let root_id = adapter.root()?.id;
            Ok((adapter, Some(root_id)))
        })
        .await?;
        let mut active = self.source.write().await;
        if self.latest_set.load(Ordering::SeqCst) != ticket {
            return Err("Another folder was opened instead.".to_string());
        }
        let baselines = if active.root_id == root_id {
            active.baselines.clone()
        } else {
            Arc::default()
        };
        *active = Arc::new(Source {
            adapter,
            baselines,
            root_id,
        });
        Ok(())
    }
}

async fn run_blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T, String> {
    spawn_blocking(task)
        .await
        .map_err(|e| format!("The file reader stopped unexpectedly: {e}"))?
        .map_err(|e| e.to_string())
}

/// `ATLAS_ROOT` if it is set, otherwise the home directory.
pub fn default_root() -> PathBuf {
    std::env::var_os("ATLAS_ROOT")
        .filter(|root| !root.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn open_adapter(name: &str, config: &Value) -> Result<Box<dyn Adapter>> {
    let path = match &config["path"] {
        Value::Null => None,
        Value::String(path) if path.trim().is_empty() => None,
        Value::String(path) => Some(PathBuf::from(path)),
        _ => bail!("The path must be text."),
    };
    Ok(match name {
        "filesystem" => Box::new(FilesystemAdapter::new(path.unwrap_or_else(default_root))),
        "git" => Box::new(GitAdapter::new(
            path.ok_or_else(|| anyhow!("Choose a git repository folder."))?,
        )),
        other => bail!("Unknown adapter: {other}"),
    })
}

#[tauri::command]
pub async fn adapter_root(registry: State<'_, AdapterRegistry>) -> Result<Node, String> {
    registry.run(|adapter| adapter.root()).await
}

#[tauri::command]
pub async fn adapter_list_children(
    registry: State<'_, AdapterRegistry>,
    parent_id: String,
) -> Result<AdapterResult, String> {
    registry
        .run(move |adapter| adapter.list_children(&parent_id))
        .await
}

#[tauri::command]
pub async fn adapter_get_node(
    registry: State<'_, AdapterRegistry>,
    id: String,
) -> Result<Node, String> {
    registry.run(move |adapter| adapter.get_node(&id)).await
}

#[tauri::command]
pub async fn adapter_preview(
    registry: State<'_, AdapterRegistry>,
    id: String,
) -> Result<NodePreview, String> {
    registry.run(move |adapter| adapter.preview(&id)).await
}

/// File types that Windows runs when they are opened. One stray key press must not do that.
const PROGRAM_TYPES: [&str; 17] = [
    "exe", "com", "bat", "cmd", "scr", "pif", "msi", "vbs", "vbe", "jse", "wsf", "wsh", "hta",
    "reg", "lnk", "jar", "cpl",
];

fn is_program(path: &Path) -> bool {
    path.extension().is_some_and(|extension| {
        let extension = extension.to_string_lossy().to_lowercase();
        PROGRAM_TYPES.contains(&extension.as_str())
    }) && !path.is_dir()
}

/// Opens a file in its default app, or a folder in the file manager.
#[tauri::command]
pub async fn open_in_app(registry: State<'_, AdapterRegistry>, id: String) -> Result<(), String> {
    registry
        .run(move |adapter| {
            let path = adapter.local_path(&id)?;
            if is_program(&path) {
                bail!("Opening this would run it. Show it in the file manager instead.");
            }
            tauri_plugin_opener::open_path(&path, None::<&str>)
                .map_err(|e| anyhow!("Could not open {}: {e}", path.display()))
        })
        .await
}

/// Shows a file or folder selected inside its parent in the file manager.
#[tauri::command]
pub async fn reveal_in_folder(
    registry: State<'_, AdapterRegistry>,
    id: String,
) -> Result<(), String> {
    registry
        .run(move |adapter| {
            let path = adapter.local_path(&id)?;
            tauri_plugin_opener::reveal_item_in_dir(&path)
                .map_err(|e| anyhow!("Could not show {}: {e}", path.display()))
        })
        .await
}

#[tauri::command]
pub async fn set_adapter(
    registry: State<'_, AdapterRegistry>,
    name: String,
    config: Value,
) -> Result<(), String> {
    registry.set(name, config).await
}

/// Lets the user choose a folder. None if they cancel.
///
/// Called from Rust, so the window needs no permission to open dialogs itself.
#[tauri::command]
pub async fn pick_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    let (answer, picked) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Choose a project folder")
        .pick_folder(move |folder| {
            // Fails only when the app is closing.
            let _ = answer.send(folder);
        });
    let folder = picked
        .await
        .map_err(|_| "The folder picker could not be opened.".to_string())?;
    run_blocking(move || {
        let Some(folder) = folder else {
            return Ok(None);
        };
        let folder = folder.into_path()?;
        let folder = filesystem::real_path(&folder).unwrap_or(folder);
        Ok(Some(folder.to_string_lossy().into_owned()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::async_runtime::block_on;
    use tempfile::tempdir;

    fn root_id(registry: &AdapterRegistry) -> String {
        block_on(registry.run(|adapter| adapter.root())).unwrap().id
    }

    fn set(registry: &AdapterRegistry, name: &str, config: Value) -> Result<(), String> {
        block_on(registry.set(name.to_string(), config))
    }

    #[test]
    fn failed_set_adapter_keeps_the_old_one() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "").unwrap();
        let empty_repo = tempdir().unwrap();
        git2::Repository::init(empty_repo.path()).unwrap();

        let registry = AdapterRegistry::new(FilesystemAdapter::new(dir.path().to_path_buf()));
        let before = root_id(&registry);

        for (name, config, message) in [
            ("filesystem", json!({"path": file}), "Not a folder"),
            (
                "filesystem",
                json!({"path": dir.path().join("missing")}),
                "Not found",
            ),
            ("filesystem", json!({"path": 5}), "The path must be text"),
            ("git", json!({"path": dir.path()}), "Could not open a git"),
            (
                "git",
                json!({"path": empty_repo.path()}),
                "This git repository has no commits",
            ),
            ("git", json!({}), "Choose a git repository"),
            ("other", json!({}), "Unknown adapter"),
        ] {
            let error = set(&registry, name, config).unwrap_err();
            assert!(error.starts_with(message), "{error}");
            assert_eq!(root_id(&registry), before);
        }
    }

    #[test]
    fn programs_are_told_apart_from_documents() {
        let dir = tempdir().unwrap();
        let folder = dir.path().join("setup.exe");
        std::fs::create_dir(&folder).unwrap();
        assert!(!is_program(&folder));
        for (name, expected) in [
            ("run.BAT", true),
            ("app.exe", true),
            ("notes.md", false),
            ("main.py", false),
            ("exe", false),
        ] {
            assert_eq!(is_program(&dir.path().join(name)), expected, "{name}");
        }
    }

    #[test]
    fn set_adapter_switches_folder() {
        let (first, second) = (tempdir().unwrap(), tempdir().unwrap());
        let registry = AdapterRegistry::new(FilesystemAdapter::new(first.path().to_path_buf()));
        let before = root_id(&registry);
        set(&registry, "filesystem", json!({"path": second.path()})).unwrap();
        assert_ne!(root_id(&registry), before);
    }

    #[test]
    fn a_baseline_lasts_until_another_folder_is_opened() {
        let (first, second) = (tempdir().unwrap(), tempdir().unwrap());
        let registry = AdapterRegistry::new(FilesystemAdapter::new(first.path().to_path_buf()));
        let open = |folder: &Path| {
            set(&registry, "filesystem", json!({"path": folder})).unwrap();
            block_on(registry.run_on_source(|source| Ok(source.baselines.current()))).unwrap()
        };
        let baseline = open(first.path());
        assert!(Arc::ptr_eq(&baseline, &open(first.path())));
        assert!(!Arc::ptr_eq(&baseline, &open(second.path())));
        assert!(!Arc::ptr_eq(&baseline, &open(first.path())));
    }

    #[test]
    fn filesystem_without_a_path_uses_the_default_root() {
        let expected = FilesystemAdapter::new(default_root()).root().unwrap().id;
        for config in [
            json!({}),
            json!(null),
            json!({"path": null}),
            json!({"path": " "}),
        ] {
            let dir = tempdir().unwrap();
            let registry = AdapterRegistry::new(FilesystemAdapter::new(dir.path().to_path_buf()));
            set(&registry, "filesystem", config).unwrap();
            assert_eq!(root_id(&registry), expected);
        }
    }
}
