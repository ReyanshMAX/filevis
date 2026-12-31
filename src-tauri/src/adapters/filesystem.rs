use std::fs::{self, DirEntry, File, Metadata};
use std::io::{self, ErrorKind, Read};
use std::path::{self, Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;

use crate::types::{AdapterResult, Node, NodePreview, NodeType};

use super::Adapter;

/// Most children returned for one folder, and the most counted for `child_count`.
const MAX_CHILDREN: usize = 5000;
const MAX_TEXT_BYTES: usize = 64 * 1024;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;

/// Ids are absolute paths. A child id is its parent id joined with the file name,
/// so links keep their own path and are never replaced by their target.
pub struct FilesystemAdapter {
    root_path: PathBuf,
}

impl FilesystemAdapter {
    pub fn new(root_path: PathBuf) -> Self {
        // Kept as is on failure, so that `root` can report what is wrong with it.
        let root_path = real_path(&root_path).unwrap_or(root_path);
        Self { root_path }
    }

    /// Judges only the text of the id. The path need not exist.
    fn path_below_root(&self, id: &str) -> Result<PathBuf> {
        let path = path::absolute(strip_verbatim(id)).unwrap_or_default();
        // On Windows, `absolute` has already resolved any `..`.
        let goes_up = path.components().any(|part| part == Component::ParentDir);
        if goes_up || !path.starts_with(&self.root_path) {
            bail!("This is outside the opened folder: {id}");
        }
        Ok(path)
    }
}

impl Adapter for FilesystemAdapter {
    fn root(&self) -> Result<Node> {
        require_folder(&self.root_path)?;
        // A folder can exist and still refuse to be listed.
        fs::read_dir(&self.root_path).map_err(|e| describe_io_error(&e, &self.root_path))?;
        path_to_node(&self.root_path, None)
    }

    fn list_children(&self, parent_id: &str) -> Result<AdapterResult> {
        let parent_id = strip_verbatim(parent_id);
        let path = Path::new(&parent_id);
        require_folder(path)?;
        if is_looping_link(path) {
            bail!(
                "This link points back to a folder that contains it: {}",
                path.display()
            );
        }

        let mut entries: Vec<DirEntry> = visible_entries(path)
            .map_err(|e| describe_io_error(&e, path))?
            .collect();
        entries.sort_by_cached_key(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            (!opens_as_folder(entry), name.to_lowercase(), name)
        });

        let total = entries.len();
        let nodes = entries
            .iter()
            .take(MAX_CHILDREN)
            // An entry can disappear between listing and reading it.
            .filter_map(|entry| path_to_node(&entry.path(), Some(parent_id.clone())).ok())
            .collect();

        Ok(AdapterResult { nodes, total })
    }

    fn get_node(&self, id: &str) -> Result<Node> {
        let path = PathBuf::from(strip_verbatim(id));
        let parent_id = if path == self.root_path {
            None
        } else {
            path.parent().map(|p| p.to_string_lossy().into_owned())
        };
        path_to_node(&path, parent_id)
    }

    fn preview(&self, id: &str) -> Result<NodePreview> {
        let id = strip_verbatim(id);
        let path = Path::new(&id);
        let metadata = fs::metadata(path).map_err(|e| describe_io_error(&e, path))?;

        if metadata.is_dir() {
            return Ok(no_preview("This is a folder."));
        }
        if !metadata.is_file() {
            return Ok(no_preview("This is not a regular file."));
        }

        let preview = match image_mime(path) {
            Some(_) if metadata.len() > MAX_IMAGE_BYTES => {
                Ok(no_preview("This image is larger than 4 MB."))
            }
            Some(mime) => fs::read(path).map(|bytes| NodePreview::Image {
                data_url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
            }),
            None => read_text_preview(path),
        };
        preview.map_err(|e| describe_io_error(&e, path))
    }

    /// A link is returned as itself, even if its target is outside the opened folder.
    fn local_path(&self, id: &str) -> Result<PathBuf> {
        let path = self.path_below_root(id)?;
        fs::symlink_metadata(&path).map_err(|e| describe_io_error(&e, &path))?;
        Ok(path)
    }

    fn local_file(&self, id: &str) -> Result<PathBuf> {
        let path = self.path_below_root(id)?;
        if path == self.root_path {
            return Ok(path);
        }
        let folder = nearest_existing_folder(&path).map_err(|e| describe_io_error(&e, &path))?;
        let real_folder = real_path(folder).map_err(|e| describe_io_error(&e, folder))?;
        if !real_folder.starts_with(&self.root_path) {
            bail!("This is outside the opened folder: {id}");
        }
        // Nothing below that folder exists, except perhaps the file itself.
        Ok(real_folder.join(path.strip_prefix(folder)?))
    }
}

/// `canonicalize`, in the form used for ids.
pub(crate) fn real_path(path: &Path) -> io::Result<PathBuf> {
    let path = path.canonicalize()?;
    Ok(PathBuf::from(strip_verbatim(&path.to_string_lossy())))
}

/// Skips folders that are gone. A link counts as existing even if its target is gone, so
/// that no link is mistaken for a folder that was deleted.
pub(crate) fn nearest_existing_folder(path: &Path) -> io::Result<&Path> {
    for folder in path.ancestors().skip(1) {
        match fs::symlink_metadata(folder) {
            Ok(_) => return Ok(folder),
            Err(e) if is_missing(&e) => {}
            Err(e) => return Err(e),
        }
    }
    Err(ErrorKind::NotFound.into())
}

/// Also when a folder on the way has been replaced by a file.
pub(crate) fn is_missing(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// Removes the `\\?\` prefix that `canonicalize` adds on Windows.
/// `\\?\UNC\server\share\a` becomes `\\server\share\a`. Forms that are only valid
/// with the prefix, such as `\\?\Volume{...}`, are kept.
///
/// The top of a share always ends with a separator, like `C:\`. `parentPath` in
/// `src/state/paths.ts` gives the same.
pub(crate) fn strip_verbatim(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        let is_top = rest.matches('\\').count() == 1;
        return format!(r"\\{rest}{}", if is_top { r"\" } else { "" });
    }
    match path.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_string(),
        _ => path.to_string(),
    }
}

pub(crate) fn describe_io_error(error: &io::Error, path: &Path) -> anyhow::Error {
    let path = path.display();
    match error.kind() {
        ErrorKind::NotFound => anyhow!("Not found: {path}"),
        ErrorKind::PermissionDenied => anyhow!("Permission denied: {path}"),
        _ => anyhow!("Could not read {path}: {error}"),
    }
}

pub(crate) fn require_folder(path: &Path) -> Result<()> {
    let metadata = fs::metadata(path).map_err(|e| describe_io_error(&e, path))?;
    if !metadata.is_dir() {
        bail!("Not a folder: {}", path.display());
    }
    Ok(())
}

fn visible_entries(path: &Path) -> io::Result<impl Iterator<Item = DirEntry>> {
    Ok(fs::read_dir(path)?.flatten().filter(|e| !is_hidden(e)))
}

/// Whether an entry sorts with the folders. Links count as what they point to.
fn opens_as_folder(entry: &DirEntry) -> bool {
    match entry.file_type() {
        Ok(t) if t.is_symlink() => entry.path().is_dir() && !is_looping_link(&entry.path()),
        Ok(t) => t.is_dir(),
        Err(_) => false,
    }
}

fn is_hidden(entry: &DirEntry) -> bool {
    entry.file_name().to_string_lossy().starts_with('.')
        || entry.metadata().is_ok_and(|m| has_hidden_attribute(&m))
}

#[cfg(windows)]
pub(crate) fn has_hidden_attribute(metadata: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    metadata.file_attributes() & (HIDDEN | SYSTEM) != 0
}

#[cfg(not(windows))]
pub(crate) fn has_hidden_attribute(_: &Metadata) -> bool {
    false
}

/// True for a symlink or junction whose target is a folder already on its own path.
/// Opening one would repeat the same folders forever.
fn is_looping_link(path: &Path) -> bool {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return false;
    }
    let Ok(target) = path.canonicalize() else {
        return false;
    };
    path.ancestors()
        .skip(1)
        .filter_map(|ancestor| ancestor.canonicalize().ok())
        .any(|ancestor| ancestor.starts_with(&target))
}

fn path_to_node(path: &Path, parent_id: Option<String>) -> Result<Node> {
    let own_metadata = fs::symlink_metadata(path).map_err(|e| describe_io_error(&e, path))?;
    let is_symlink = own_metadata.file_type().is_symlink();
    // Size, date and type come from the target, unless the link is broken.
    let metadata = if is_symlink {
        fs::metadata(path).unwrap_or(own_metadata)
    } else {
        own_metadata
    };

    // A looping link is shown as a file, so the scene does not offer to open it.
    let is_folder = metadata.is_dir() && !is_looping_link(path);

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    let mut node_metadata = json!({
        "size": metadata.len(),
        "modified": modified,
        "is_symlink": is_symlink,
    });
    if is_folder {
        // Null when the folder cannot be read.
        node_metadata["child_count"] = json!(visible_entries(path)
            .ok()
            .map(|entries| entries.take(MAX_CHILDREN).count()));
    }

    let id = path.to_string_lossy().into_owned();
    let label = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| id.clone());

    Ok(Node {
        id,
        parent_id,
        node_type: if is_folder {
            NodeType::Folder
        } else {
            NodeType::File
        },
        label,
        metadata: node_metadata,
    })
}

fn no_preview(reason: &str) -> NodePreview {
    NodePreview::None {
        reason: reason.to_string(),
    }
}

fn image_mime(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

fn read_text_preview(path: &Path) -> io::Result<NodePreview> {
    let mut bytes = Vec::new();
    // One extra byte shows whether there is more to read.
    File::open(path)?
        .take(MAX_TEXT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > MAX_TEXT_BYTES;
    bytes.truncate(MAX_TEXT_BYTES);

    if truncated {
        if let Err(e) = std::str::from_utf8(&bytes) {
            // `error_len` is None only when the cut split the last character.
            if e.error_len().is_none() {
                bytes.truncate(e.valid_up_to());
            }
        }
    }

    Ok(match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => NodePreview::Text { text, truncated },
        _ => no_preview("This is a binary file."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{tempdir, TempDir};

    fn adapter(dir: &TempDir) -> (FilesystemAdapter, String) {
        let adapter = FilesystemAdapter::new(dir.path().to_path_buf());
        let root_id = adapter.root().unwrap().id;
        (adapter, root_id)
    }

    fn preview_of(name: &str, content: &[u8]) -> NodePreview {
        let dir = tempdir().unwrap();
        let path = dir.path().join(name);
        fs::write(&path, content).unwrap();
        let (adapter, _) = adapter(&dir);
        adapter.preview(&path.to_string_lossy()).unwrap()
    }

    fn labels(result: &AdapterResult) -> Vec<&str> {
        result.nodes.iter().map(|n| n.label.as_str()).collect()
    }

    #[cfg(windows)]
    fn run_cmd(args: &[&str]) {
        let output = std::process::Command::new("cmd")
            .arg("/C")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?} failed");
    }

    #[test]
    fn sorts_folders_first_then_by_name_ignoring_case() {
        let dir = tempdir().unwrap();
        for name in ["b.txt", "A.txt", "c.txt", ".hidden"] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        for name in ["zeta", "Beta", "alpha", ".git"] {
            fs::create_dir(dir.path().join(name)).unwrap();
        }
        let (adapter, root) = adapter(&dir);
        assert_eq!(
            labels(&adapter.list_children(&root).unwrap()),
            ["alpha", "Beta", "zeta", "A.txt", "b.txt", "c.txt"]
        );
    }

    #[test]
    fn strips_verbatim_prefix() {
        assert_eq!(strip_verbatim(r"\\?\C:\Users\me"), r"C:\Users\me");
        assert_eq!(strip_verbatim(r"\\?\UNC\nas\share\a"), r"\\nas\share\a");
        for top in [r"\\?\UNC\nas\share", r"\\?\UNC\nas\share\"] {
            assert_eq!(strip_verbatim(top), r"\\nas\share\");
        }
        assert_eq!(strip_verbatim(r"\\nas\share\a"), r"\\nas\share\a");
        assert_eq!(strip_verbatim(r"\\?\Volume{0a}\x"), r"\\?\Volume{0a}\x");
        assert_eq!(strip_verbatim("/home/me"), "/home/me");
    }

    #[test]
    fn ids_and_parent_ids_match_across_calls() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("sub").join("a.txt"), "abc").unwrap();
        let (adapter, root) = adapter(&dir);
        assert!(!root.starts_with(r"\\?\"));

        let level_one = adapter.list_children(&root).unwrap();
        let sub = &level_one.nodes[0];
        assert_eq!(sub.parent_id.as_deref(), Some(root.as_str()));
        assert_eq!(level_one.total, 1);
        assert_eq!(sub.parent_id.as_deref(), Some(root.as_str()));

        let level_two = adapter.list_children(&sub.id).unwrap();
        let file = &level_two.nodes[0];
        assert_eq!(file.parent_id.as_ref(), Some(&sub.id));
        assert_eq!(file.metadata["size"], 3);
        assert!(file.metadata.get("child_count").is_none());

        assert_eq!(
            adapter.get_node(&file.id).unwrap().parent_id,
            file.parent_id
        );
        assert_eq!(adapter.get_node(&root).unwrap().parent_id, None);
    }

    #[test]
    fn child_count_matches_what_listing_returns() {
        let dir = tempdir().unwrap();
        let sub = dir.path().join("sub");
        fs::create_dir(&sub).unwrap();
        for name in ["a", "b", ".hidden"] {
            fs::write(sub.join(name), "").unwrap();
        }
        let (adapter, root) = adapter(&dir);
        let node = &adapter.list_children(&root).unwrap().nodes[0];
        assert_eq!(node.metadata["child_count"], 2);
        assert_eq!(adapter.list_children(&node.id).unwrap().nodes.len(), 2);
    }

    #[test]
    fn empty_folder_lists_nothing() {
        let dir = tempdir().unwrap();
        let (adapter, root) = adapter(&dir);
        let result = adapter.list_children(&root).unwrap();
        assert!(result.nodes.is_empty() && result.total == 0);
        assert_eq!(adapter.root().unwrap().metadata["child_count"], 0);
    }

    #[test]
    fn huge_folders_are_cut_short_but_counted() {
        let dir = tempdir().unwrap();
        for i in 0..MAX_CHILDREN + 5 {
            fs::File::create(dir.path().join(format!("{i:05}.txt"))).unwrap();
        }
        fs::create_dir(dir.path().join("zz-folder")).unwrap();
        let (adapter, root) = adapter(&dir);
        let result = adapter.list_children(&root).unwrap();
        assert_eq!(result.nodes.len(), MAX_CHILDREN);
        assert_eq!(result.total, MAX_CHILDREN + 6);
        assert_eq!(result.nodes[0].label, "zz-folder");
    }

    #[test]
    fn listing_a_file_or_missing_path_is_an_error() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        fs::write(&file, "").unwrap();
        let (adapter, _) = adapter(&dir);

        let error = adapter.list_children(&file.to_string_lossy()).unwrap_err();
        assert!(error.to_string().starts_with("Not a folder: "));

        let missing = dir.path().join("missing");
        let error = adapter
            .list_children(&missing.to_string_lossy())
            .unwrap_err();
        assert!(error.to_string().starts_with("Not found: "));
    }

    #[test]
    fn local_path_stays_inside_the_root() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::create_dir(dir.path().join("root-sibling")).unwrap();
        let name = "a & b, (ü) 100%.txt";
        fs::write(root.join(name), "").unwrap();
        fs::write(dir.path().join("secret.txt"), "").unwrap();

        let adapter = FilesystemAdapter::new(root);
        let root = adapter.root().unwrap().id;
        assert_eq!(adapter.local_path(&root).unwrap(), Path::new(&root));
        for node in adapter.list_children(&root).unwrap().nodes {
            assert_eq!(adapter.local_path(&node.id).unwrap(), Path::new(&node.id));
        }

        let below = |rest: &str| format!("{root}{}{rest}", path::MAIN_SEPARATOR);
        for outside in [
            below("../secret.txt"),
            below("sub/../../secret.txt"),
            below(".."),
            format!("{root}-sibling"),
            dir.path().to_string_lossy().into_owned(),
            "sub".to_string(),
            String::new(),
        ] {
            let error = adapter.local_path(&outside).unwrap_err().to_string();
            assert!(error.starts_with("This is outside the opened"), "{error}");
        }

        let error = adapter.local_path(&below("missing")).unwrap_err();
        assert!(error.to_string().starts_with("Not found: "));
    }

    #[test]
    fn local_file_may_be_gone_but_stays_inside_the_root() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.txt"), "").unwrap();
        fs::write(dir.path().join("secret.txt"), "").unwrap();
        let adapter = FilesystemAdapter::new(root);
        let root = PathBuf::from(adapter.root().unwrap().id);
        let local_file = |id: &Path| adapter.local_file(&id.to_string_lossy());

        assert_eq!(local_file(&root).unwrap(), root);
        for name in ["a.txt", "gone.txt", "gone/deeper/b.txt", "a.txt/b.txt"] {
            assert_eq!(local_file(&root.join(name)).unwrap(), root.join(name));
        }
        for outside in [
            root.join("../secret.txt"),
            root.join("gone/../../secret.txt"),
            root.join(".."),
            dir.path().join("root-gone"),
            dir.path().to_path_buf(),
            PathBuf::from("a.txt"),
            PathBuf::new(),
        ] {
            let error = local_file(&outside).unwrap_err().to_string();
            assert!(error.starts_with("This is outside the opened"), "{error}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn local_file_does_not_follow_links_out_of_the_root() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let (root, outside) = (dir.path().join("root"), dir.path().join("outside"));
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "").unwrap();
        let adapter = FilesystemAdapter::new(root);
        let root = PathBuf::from(adapter.root().unwrap().id);
        symlink(root.join("sub"), root.join("in")).unwrap();
        symlink(&outside, root.join("out")).unwrap();
        symlink("../outside", root.join("sub/out")).unwrap();
        symlink(outside.join("later"), root.join("dangling")).unwrap();
        symlink(outside.join("secret.txt"), root.join("link.txt")).unwrap();
        let local_file = |name: &str| adapter.local_file(&root.join(name).to_string_lossy());

        assert_eq!(local_file("in/a.txt").unwrap(), root.join("sub/a.txt"));
        // The link itself, not what it points to.
        assert_eq!(local_file("link.txt").unwrap(), root.join("link.txt"));
        for name in ["out/secret.txt", "out/gone/a.txt", "dangling/a.txt"] {
            assert!(local_file(name).is_err(), "{name}");
        }
        symlink(&outside, root.join("sub/again")).unwrap();
        let error = local_file("in/again/secret.txt").unwrap_err().to_string();
        assert!(error.starts_with("This is outside the opened"), "{error}");
    }

    /// Links to folders that every Windows account can make.
    #[cfg(windows)]
    #[test]
    fn local_file_does_not_follow_junctions_out_of_the_root() {
        let dir = tempdir().unwrap();
        let (root, outside) = (dir.path().join("root"), dir.path().join("outside"));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "").unwrap();
        let link = root.join("out");
        run_cmd(&[
            "mklink",
            "/J",
            &link.to_string_lossy(),
            &outside.to_string_lossy(),
        ]);
        let adapter = FilesystemAdapter::new(root);
        let root = PathBuf::from(adapter.root().unwrap().id);
        for name in ["secret.txt", "gone.txt"] {
            let id = root.join("out").join(name);
            let error = adapter.local_file(&id.to_string_lossy()).unwrap_err();
            assert!(error.to_string().starts_with("This is outside the opened"));
        }
    }

    #[test]
    fn permission_errors_are_readable() {
        let error = io::Error::from(ErrorKind::PermissionDenied);
        assert_eq!(
            describe_io_error(&error, Path::new("secret")).to_string(),
            "Permission denied: secret"
        );
    }

    /// Only SYSTEM can read this folder, even on an administrator account.
    #[cfg(windows)]
    #[test]
    fn denied_folder_is_an_error_not_an_empty_list() {
        let path = r"C:\System Volume Information";
        let denied = fs::read_dir(path).is_err_and(|e| e.kind() == ErrorKind::PermissionDenied);
        if !denied {
            eprintln!("skipped: {path} is readable or missing here");
            return;
        }
        let adapter = FilesystemAdapter::new(PathBuf::from(r"C:\"));
        let error = adapter.list_children(path).unwrap_err();
        assert_eq!(error.to_string(), format!("Permission denied: {path}"));
        let node = adapter.get_node(path).unwrap();
        assert!(node.metadata["child_count"].is_null());
    }

    #[cfg(windows)]
    #[test]
    fn skips_hidden_and_system_attributes() {
        let dir = tempdir().unwrap();
        for name in ["shown.txt", "hidden.txt", "system.txt"] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        let path_of = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        run_cmd(&["attrib", "+h", &path_of("hidden.txt")]);
        run_cmd(&["attrib", "+s", &path_of("system.txt")]);
        let (adapter, root) = adapter(&dir);
        assert_eq!(
            labels(&adapter.list_children(&root).unwrap()),
            ["shown.txt"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn junctions_open_unless_they_loop() {
        let dir = tempdir().unwrap();
        let (adapter, root) = adapter(&dir);
        let base = Path::new(&root);
        fs::create_dir(base.join("a")).unwrap();
        fs::create_dir(base.join("b")).unwrap();
        fs::write(base.join("b").join("file.txt"), "").unwrap();
        let link = |link: PathBuf, target: PathBuf| {
            let (link, target) = (link.to_string_lossy(), target.to_string_lossy());
            run_cmd(&["mklink", "/J", &link, &target]);
        };
        link(base.join("a").join("up"), base.to_path_buf());
        link(base.join("a").join("to_b"), base.join("b"));
        link(base.join("b").join("to_a"), base.join("a"));

        let in_a = adapter
            .list_children(&base.join("a").to_string_lossy())
            .unwrap();
        assert_eq!(labels(&in_a), ["to_b", "up"]);
        let (to_b, up) = (&in_a.nodes[0], &in_a.nodes[1]);
        assert_eq!(to_b.node_type, NodeType::Folder);
        assert_eq!(up.node_type, NodeType::File);
        assert!(adapter.list_children(&up.id).is_err());

        // a/to_b opens, but a/to_b/to_a would lead back to a.
        let in_b = adapter.list_children(&to_b.id).unwrap();
        assert_eq!(labels(&in_b), ["file.txt", "to_a"]);
        assert_eq!(in_b.nodes[1].node_type, NodeType::File);
        assert!(adapter.list_children(&in_b.nodes[1].id).is_err());
    }

    #[test]
    fn previews_text() {
        assert_eq!(
            preview_of("a.md", "héllo".as_bytes()),
            NodePreview::Text {
                text: "héllo".into(),
                truncated: false
            }
        );
        let exact = "a".repeat(MAX_TEXT_BYTES);
        assert_eq!(
            preview_of("a.txt", exact.as_bytes()),
            NodePreview::Text {
                text: exact,
                truncated: false
            }
        );
    }

    #[test]
    fn trims_a_character_split_by_the_text_limit() {
        let start = "a".repeat(MAX_TEXT_BYTES - 1);
        assert_eq!(
            preview_of("a.txt", format!("{start}é and more").as_bytes()),
            NodePreview::Text {
                text: start,
                truncated: true
            }
        );
    }

    #[test]
    fn previews_images_up_to_the_limit() {
        assert_eq!(
            preview_of("a.PNG", b"abc"),
            NodePreview::Image {
                data_url: "data:image/png;base64,YWJj".into()
            }
        );
        assert_eq!(
            preview_of("a.jpg", &vec![0; MAX_IMAGE_BYTES as usize + 1]),
            no_preview("This image is larger than 4 MB.")
        );
    }

    #[test]
    fn binary_files_and_folders_have_no_preview() {
        let binary = no_preview("This is a binary file.");
        assert_eq!(preview_of("a.bin", b"ab\0cd"), binary);
        assert_eq!(preview_of("a.txt", b"ab\xff\xfecd"), binary);
        // An incomplete character at the real end of a file is invalid UTF-8.
        assert_eq!(preview_of("b.txt", b"ab\xc3"), binary);

        let dir = tempdir().unwrap();
        let (adapter, root) = adapter(&dir);
        assert_eq!(
            adapter.preview(&root).unwrap(),
            no_preview("This is a folder.")
        );
    }

    #[test]
    fn preview_json_matches_the_frontend_type() {
        let to_json = |p: NodePreview| serde_json::to_value(p).unwrap();
        assert_eq!(
            to_json(NodePreview::Text {
                text: "t".into(),
                truncated: true
            }),
            json!({"kind": "text", "text": "t", "truncated": true})
        );
        assert_eq!(
            to_json(NodePreview::Image {
                data_url: "d".into()
            }),
            json!({"kind": "image", "dataUrl": "d"})
        );
        assert_eq!(
            to_json(no_preview("r")),
            json!({"kind": "none", "reason": "r"})
        );
    }
}
