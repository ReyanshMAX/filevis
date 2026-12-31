use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use serde_json::Value;
use tauri::{async_runtime::spawn_blocking, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

use crate::adapters::{filesystem, filesystem::FilesystemAdapter, git::GitAdapter, Adapter};
use crate::diff::Baselines;
use crate::types::{AdapterResult, Node, NodePreview};
use crate::watch::lock;

/// A folder or repository that was opened.
pub(crate) struct Source {
    pub adapter: Box<dyn Adapter>,
    pub baselines: Baselines,
    root_id: String,
}

/// Everything opened in this run, by the number the frontend got for it.
///
/// There is no active one here. Only the frontend knows what is on screen, so each command
/// says which source it is about, and opening another one changes nothing for the first.
/// They are never removed, as they hold little more than a path.
#[derive(Default)]
pub struct Sources {
    opened: Mutex<HashMap<u64, Arc<Source>>>,
}

/// The answer to `open_source`. Read by `open` in `src/adapters/tauri-adapter.ts`.
#[derive(Serialize)]
pub struct Opened {
    source: u64,
    root: Node,
    children: AdapterResult,
}

impl Sources {
    fn get(&self, id: u64) -> Result<Arc<Source>> {
        let source = lock(&self.opened).get(&id).cloned();
        source.ok_or_else(|| anyhow!("This folder is no longer open."))
    }

    /// Runs `task` with a source on the blocking thread pool.
    pub(crate) async fn run<T: Send + 'static>(
        &self,
        id: u64,
        task: impl FnOnce(&Source) -> Result<T> + Send + 'static,
    ) -> Result<T, String> {
        let source = self.get(id).map_err(|e| e.to_string())?;
        run_blocking(move || task(&source)).await
    }

    /// Opens and lists a folder or repository. If it is the one on screen, that one goes on,
    /// with the watch and the baselines it has.
    async fn open(
        &self,
        name: String,
        config: Value,
        shown: Option<u64>,
    ) -> Result<Opened, String> {
        let (adapter, root, children) = run_blocking(move || {
            let adapter = open_adapter(&name, &config)?;
            let root = adapter.root()?;
            let children = adapter.list_children(&root.id)?;
            Ok((adapter, root, children))
        })
        .await?;
        let mut opened = lock(&self.opened);
        let same = shown.filter(|id| opened.get(id).is_some_and(|s| s.root_id == root.id));
        let source = same.unwrap_or(opened.len() as u64 + 1);
        opened.entry(source).or_insert_with(|| {
            Arc::new(Source {
                adapter,
                baselines: Baselines::default(),
                root_id: root.id.clone(),
            })
        });
        Ok(Opened {
            source,
            root,
            children,
        })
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
pub async fn open_source(
    sources: State<'_, Sources>,
    name: String,
    config: Value,
    shown: Option<u64>,
) -> Result<Opened, String> {
    sources.open(name, config, shown).await
}

#[tauri::command]
pub async fn adapter_root(sources: State<'_, Sources>, source: u64) -> Result<Node, String> {
    sources.run(source, |source| source.adapter.root()).await
}

#[tauri::command]
pub async fn adapter_list_children(
    sources: State<'_, Sources>,
    source: u64,
    parent_id: String,
) -> Result<AdapterResult, String> {
    sources
        .run(source, move |source| {
            source.adapter.list_children(&parent_id)
        })
        .await
}

#[tauri::command]
pub async fn adapter_get_node(
    sources: State<'_, Sources>,
    source: u64,
    id: String,
) -> Result<Node, String> {
    sources
        .run(source, move |source| source.adapter.get_node(&id))
        .await
}

#[tauri::command]
pub async fn adapter_preview(
    sources: State<'_, Sources>,
    source: u64,
    id: String,
) -> Result<NodePreview, String> {
    sources
        .run(source, move |source| source.adapter.preview(&id))
        .await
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
pub async fn open_in_app(
    sources: State<'_, Sources>,
    source: u64,
    id: String,
) -> Result<(), String> {
    sources
        .run(source, move |source| {
            let path = source.adapter.local_path(&id)?;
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
    sources: State<'_, Sources>,
    source: u64,
    id: String,
) -> Result<(), String> {
    sources
        .run(source, move |source| {
            let path = source.adapter.local_path(&id)?;
            tauri_plugin_opener::reveal_item_in_dir(&path)
                .map_err(|e| anyhow!("Could not show {}: {e}", path.display()))
        })
        .await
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

    fn open(
        sources: &Sources,
        name: &str,
        config: Value,
        shown: Option<u64>,
    ) -> Result<Opened, String> {
        block_on(sources.open(name.to_string(), config, shown))
    }

    fn open_folder(sources: &Sources, folder: &Path, shown: Option<u64>) -> u64 {
        let opened = open(sources, "filesystem", json!({"path": folder}), shown);
        opened.unwrap().source
    }

    #[test]
    fn json_matches_the_frontend_type() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "").unwrap();
        let opened = open(
            &Sources::default(),
            "filesystem",
            json!({"path": dir.path()}),
            None,
        );
        let json = serde_json::to_value(opened.unwrap()).unwrap();
        assert_eq!(json["source"], 1);
        assert_eq!(json["children"]["total"], 1);
        assert_eq!(json["children"]["nodes"][0]["label"], "a.txt");
        assert_eq!(
            json["children"]["nodes"][0]["parent_id"],
            json["root"]["id"]
        );
    }

    #[test]
    fn a_source_that_cannot_be_opened_is_an_error() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "").unwrap();
        let empty_repo = tempdir().unwrap();
        git2::Repository::init(empty_repo.path()).unwrap();

        let sources = Sources::default();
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
            let error = open(&sources, name, config, None).err().unwrap();
            assert!(error.starts_with(message), "{error}");
        }
        assert!(lock(&sources.opened).is_empty());
        let error = block_on(sources.run(1, |source| source.adapter.root())).unwrap_err();
        assert_eq!(error, "This folder is no longer open.");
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

    /// The user can go back before another folder has opened, or that can fail.
    #[test]
    fn opening_another_folder_changes_nothing_for_the_open_one() {
        let (first, second) = (tempdir().unwrap(), tempdir().unwrap());
        std::fs::write(first.path().join("a.txt"), "one").unwrap();
        let sources = Sources::default();
        let baseline = |id| block_on(sources.run(id, |s| Ok(s.baselines.current()))).unwrap();
        let shown = open_folder(&sources, first.path(), None);
        let before = baseline(shown);

        // Never shown, as the user went back.
        let other = open_folder(&sources, second.path(), Some(shown));
        assert_ne!(other, shown);
        assert_eq!(open_folder(&sources, first.path(), Some(shown)), shown);
        assert!(Arc::ptr_eq(&before, &baseline(shown)));
        let file = first.path().canonicalize().unwrap().join("a.txt");
        let file = filesystem::real_path(&file).unwrap();
        let file = file.to_string_lossy().into_owned();
        let read = |id| {
            let file = file.clone();
            block_on(sources.run(id, move |s| s.adapter.local_file(&file)))
        };
        assert!(read(shown).is_ok());
        assert!(read(other).is_err());

        // Shown, and then left for the first one again. That starts over.
        let again = open_folder(&sources, first.path(), Some(other));
        assert!(again != shown && again != other);
        assert!(!Arc::ptr_eq(&before, &baseline(again)));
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
            let opened = open(&Sources::default(), "filesystem", config, None);
            assert_eq!(opened.unwrap().root.id, expected);
        }
    }
}
