//! What changed in a file since watching started, compared with git.
//!
//! The commit to compare with is pinned per repo in a [`Baseline`], so a diff is still there
//! after an agent commits its work, amends it or switches branches. Nothing here writes to a repo.
//!
//! Files are read here and not by libgit2. That maps them into memory, which ends the app if a
//! file is cut short meanwhile, and on Windows makes another program's save fail.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use anyhow::{anyhow, Result};
use git2::{
    AttrCheckFlags, AttrValue, Config, DiffLineType, DiffOptions, ErrorCode, ObjectType, Oid,
    Patch, Repository, RepositoryOpenFlags, Tree,
};
use serde::Serialize;
use tauri::State;

use crate::adapters::filesystem::{
    describe_io_error, is_missing, nearest_existing_folder, real_path,
};
use crate::adapters::Adapter;
use crate::ipc::Sources;
use crate::watch::lock;

/// Larger files are not compared. The text of either version counts.
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
/// Most lines sent for one file, with the unchanged ones around each change.
const MAX_LINES: usize = 2000;
/// Longer lines are cut. Generated files can have everything on one line.
const MAX_LINE_CHARS: usize = 500;
/// Git's own name for a folder without files. `git diff 4b825dc` works in any repo.
const EMPTY_TREE: &str = "4b825dc";

/// Mirrors `FileDiff` in `src/adapters/adapter.ts`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum FileDiff {
    Diff {
        hunks: Vec<Vec<DiffLine>>,
        added: usize,
        removed: usize,
        truncated: bool,
        base: String,
    },
    None {
        reason: String,
        /// Whether it is certain that the file is as it was. Not when it cannot be compared.
        #[serde(skip)]
        is_same: bool,
    },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct DiffLine {
    kind: LineKind,
    before: Option<u32>,
    after: Option<u32>,
    text: String,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum LineKind {
    Same,
    Added,
    Removed,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ChangeCount {
    added: usize,
    removed: usize,
}

#[tauri::command]
pub async fn diff_file(
    sources: State<'_, Sources>,
    source: u64,
    id: String,
) -> Result<FileDiff, String> {
    sources
        .run(source, move |source| {
            let baseline = source.baselines.current();
            Comparer::new(source.adapter.as_ref(), &baseline).compare(&id, MAX_LINES)
        })
        .await
}

#[tauri::command]
pub async fn diff_counts(
    sources: State<'_, Sources>,
    source: u64,
    ids: Vec<String>,
) -> Result<Vec<Option<ChangeCount>>, String> {
    sources
        .run(source, move |source| {
            let baseline = source.baselines.current();
            Ok(Comparer::new(source.adapter.as_ref(), &baseline).count(&ids))
        })
        .await
}

/// Lets other programs rename and delete the files that libgit2 reads itself, such as
/// `.gitattributes`. By default, their save would fail at that moment.
#[cfg(windows)]
pub fn share_opened_files() {
    use std::os::raw::{c_int, c_ulong};
    const READ_WRITE_AND_DELETE: c_ulong = 0x1 | 0x2 | 0x4;
    // Not offered by git2. SAFETY: called once, before anything uses libgit2, with the type
    // of number that this option takes.
    let result = unsafe {
        libgit2_sys::git_libgit2_opts(
            libgit2_sys::GIT_OPT_SET_WINDOWS_SHAREMODE as c_int,
            READ_WRITE_AND_DELETE,
        )
    };
    debug_assert_eq!(result, 0);
}

/// The baseline of the opened folder. Another folder has its own.
#[derive(Default)]
pub struct Baselines {
    /// With the id of the watch it belongs to. 0 until the first watch starts.
    current: Mutex<(u64, Arc<Baseline>)>,
}

impl Baselines {
    pub fn current(&self) -> Arc<Baseline> {
        lock(&self.current).1.clone()
    }

    /// The one a new watch adds to: the current one, or an empty one to start over.
    pub fn for_watch(&self, keep: bool) -> Arc<Baseline> {
        if keep {
            self.current()
        } else {
            Arc::default()
        }
    }

    /// Does nothing if a watch that was asked for later has already started. A watch that
    /// stops leaves its baseline, so its edits can still be reviewed.
    pub fn replace(&self, watch_id: u64, baseline: Arc<Baseline>) {
        let mut current = lock(&self.current);
        if current.0 < watch_id {
            *current = (watch_id, baseline);
        }
    }
}

/// What each repo is compared with.
pub struct Baseline {
    started: SystemTime,
    /// The commit, under the path of the repo's `.git` folder. None if it had no commits.
    pinned: Mutex<HashMap<PathBuf, Option<Oid>>>,
    /// Folders that were in no repo when they were looked at. If one is later, it is new.
    without_repo: Mutex<HashSet<PathBuf>>,
}

impl Default for Baseline {
    fn default() -> Self {
        Self {
            started: SystemTime::now(),
            pinned: Mutex::default(),
            without_repo: Mutex::default(),
        }
    }
}

impl Baseline {
    /// Pins the repo that a folder is in, if any.
    pub fn pin_repo_at(&self, folder: &Path) {
        let Ok(Some(git_folder)) = self.find_git_folder(folder) else {
            return;
        };
        if lock(&self.pinned).contains_key(&git_folder) {
            return;
        }
        // If it cannot be opened, the first diff asked for says why.
        if let Ok(repo) = open_repo(folder) {
            let _ = self.pin(git_folder, &repo);
        }
    }

    /// Pins the repo that a file is in, if any. The file may be gone.
    pub fn pin_repo_of(&self, file: &Path) {
        if let Ok(folder) = nearest_existing_folder(file).and_then(real_path) {
            self.pin_repo_at(&folder);
        }
    }

    /// Also finds a repo above the opened folder, as that can be a part of a project.
    fn find_git_folder(&self, folder: &Path) -> Result<Option<PathBuf>> {
        match Repository::discover_path(folder, [] as [&Path; 0]) {
            Ok(git_folder) => Ok(Some(git_folder)),
            Err(e) if e.code() == ErrorCode::NotFound => {
                lock(&self.without_repo).insert(folder.to_path_buf());
                Ok(None)
            }
            Err(e) => Err(describe_git_error(&e)),
        }
    }

    /// Whether the repo was made or cloned since the start, so none of it was there before.
    fn is_new(&self, repo: &Repository) -> bool {
        // A worktree is as old as the repo it belongs to.
        let made = fs::metadata(repo.commondir()).and_then(|m| m.created());
        if made.is_ok_and(|made| made > self.started) {
            return true;
        }
        let work_folder = repo.workdir().filter(|_| !repo.is_worktree());
        work_folder
            .and_then(|folder| real_path(folder).ok())
            .is_some_and(|folder| {
                lock(&self.without_repo)
                    .iter()
                    .any(|known| known.starts_with(&folder))
            })
    }

    /// The pinned commit, which is the current one the first time. None in a new repo, as an
    /// agent can commit its work before anyone looks.
    fn pin(&self, git_folder: PathBuf, repo: &Repository) -> Result<Option<Oid>> {
        let mut pinned = lock(&self.pinned);
        if let Some(commit) = pinned.get(&git_folder) {
            // It is missing when another repo has taken this one's place.
            if commit.is_none_or(|id| repo.find_commit(id).is_ok()) {
                return Ok(*commit);
            }
        }
        let commit = match repo.head().and_then(|head| head.peel_to_commit()) {
            _ if self.is_new(repo) => None,
            Ok(commit) => Some(commit.id()),
            Err(e) if e.code() == ErrorCode::UnbornBranch => None,
            Err(e) => return Err(describe_git_error(&e)),
        };
        pinned.insert(git_folder, commit);
        Ok(commit)
    }
}

fn open_repo(folder: &Path) -> Result<Repository> {
    Repository::open_ext(folder, RepositoryOpenFlags::CROSS_FS, [] as [&Path; 0])
        .map_err(|e| describe_git_error(&e))
}

fn describe_git_error(error: &git2::Error) -> anyhow::Error {
    if error.code() == ErrorCode::Owner {
        return anyhow!("Git does not trust this repository, because another user owns it.");
    }
    anyhow!("Could not read the git repository: {}", error.message())
}

/// A repo and what its files are compared with.
struct BaseRepo {
    repo: Repository,
    /// The folder with its files, in the form used for ids.
    folder: PathBuf,
    commit: Option<Oid>,
    /// Windows and macOS treat names that differ only in case as the same file.
    ignores_case: bool,
}

/// A file as it was in the pinned commit.
struct BaseFile {
    /// Below the repo's folder, with the names git has for it.
    path: String,
    id: Oid,
    kind: Option<ObjectType>,
}

impl BaseRepo {
    /// None for a repo without files of its own.
    fn open(folder: &Path, git_folder: PathBuf, baseline: &Baseline) -> Result<Option<Self>> {
        let repo = open_repo(folder)?;
        let Some(work_folder) = repo.workdir().and_then(|folder| real_path(folder).ok()) else {
            return Ok(None);
        };
        let commit = baseline.pin(git_folder, &repo)?;
        let ignores_case = repo
            .config()
            .and_then(|config| config.get_bool("core.ignorecase"))
            .unwrap_or(false);
        Ok(Some(Self {
            folder: work_folder,
            commit,
            ignores_case,
            repo,
        }))
    }

    fn tree(&self) -> Result<Option<Tree<'_>>, git2::Error> {
        self.commit
            .map(|id| self.repo.find_commit(id)?.tree())
            .transpose()
    }

    /// Short id for the user.
    fn name(&self) -> String {
        self.commit.map_or_else(
            || EMPTY_TREE.to_string(),
            |id| id.to_string()[..7].to_string(),
        )
    }

    fn find(&self, inside: &Path) -> Result<Option<BaseFile>, git2::Error> {
        let Some(mut tree) = self.tree()? else {
            return Ok(None);
        };
        let mut path = String::new();
        let mut parts = inside.iter().peekable();
        while let Some(part) = parts.next() {
            let part = part.to_string_lossy();
            let same_name = |name: &[u8]| {
                self.ignores_case
                    && String::from_utf8_lossy(name).to_lowercase() == part.to_lowercase()
            };
            let Some(entry) = tree
                .get_name(&part)
                .or_else(|| tree.iter().find(|entry| same_name(entry.name_bytes())))
            else {
                return Ok(None);
            };
            path += &String::from_utf8_lossy(entry.name_bytes());
            let (id, kind) = (entry.id(), entry.kind());
            if parts.peek().is_none() {
                return Ok(Some(BaseFile { path, id, kind }));
            }
            if kind != Some(ObjectType::Tree) {
                return Ok(None);
            }
            path.push('/');
            let folder = self.repo.find_tree(id)?;
            drop(entry);
            tree = folder;
        }
        Ok(None)
    }

    /// Name of the program that git runs on the file before it stores it. Git LFS is one.
    fn filter(&self, path: &str) -> Option<String> {
        let value = self
            .repo
            .get_attr(Path::new(path), "filter", AttrCheckFlags::FILE_THEN_INDEX);
        let AttrValue::String(name) = AttrValue::from_string(value.ok()?) else {
            return None;
        };
        let config = self.repo.config().ok()?;
        let runs = |command| {
            config
                .get_entry(&format!("filter.{name}.{command}"))
                .is_ok()
        };
        (name == "lfs" || runs("clean") || runs("process")).then(|| name.to_string())
    }

    /// Uses what `.gitattributes` says about binary files.
    fn diff(&self, old: &BaseFile, new: &[u8], max_lines: usize) -> Result<Compared, git2::Error> {
        let before = self.repo.find_blob(old.id)?;
        if before.content() == new {
            return Ok(Compared::Same);
        }
        let path = Some(Path::new(&old.path));
        let options = &mut diff_options();
        let patch = Patch::from_blob_and_buffer(&before, path, new, path, Some(options))?;
        read_patch(&patch, max_lines)
    }

    /// The bytes git would store for a file, which can have other line endings than on disk.
    fn stored_form(&self, path: &str, content: Vec<u8>) -> Result<Vec<u8>, git2::Error> {
        if !has_crlf(&content) {
            return Ok(content);
        }
        let converts = match self.line_ending_rule(path)? {
            LineEndings::Keep => false,
            LineEndings::Convert => true,
            // A file that was stored with CRLF keeps it.
            LineEndings::Guess => !looks_binary(&content) && !self.is_staged_with_crlf(path)?,
        };
        Ok(if converts {
            without_crlf(&content)
        } else {
            content
        })
    }

    /// As described in `gitattributes`, under "text" and "eol".
    fn line_ending_rule(&self, path: &str) -> Result<LineEndings, git2::Error> {
        let attribute = |name| {
            self.repo
                .get_attr(Path::new(path), name, AttrCheckFlags::FILE_THEN_INDEX)
                .map(AttrValue::from_string)
        };
        // `crlf` is the older name of `text`.
        for name in ["text", "crlf"] {
            match attribute(name)? {
                AttrValue::True | AttrValue::String("input") => return Ok(LineEndings::Convert),
                AttrValue::False => return Ok(LineEndings::Keep),
                AttrValue::String("auto") => return Ok(LineEndings::Guess),
                _ => {}
            }
        }
        if let AttrValue::String("lf" | "crlf") = attribute("eol")? {
            return Ok(LineEndings::Convert);
        }
        Ok(if converts_by_default(&self.repo.config()?) {
            LineEndings::Guess
        } else {
            LineEndings::Keep
        })
    }

    fn is_staged_with_crlf(&self, path: &str) -> Result<bool, git2::Error> {
        let Some(entry) = self.repo.index()?.get_path(Path::new(path), 0) else {
            return Ok(false);
        };
        let blob = self.repo.find_blob(entry.id)?;
        Ok(has_crlf(blob.content()) && !looks_binary(blob.content()))
    }
}

enum LineEndings {
    Keep,
    Convert,
    /// Convert if it looks like text.
    Guess,
}

fn converts_by_default(config: &Config) -> bool {
    match config.get_string("core.autocrlf") {
        Ok(value) => value == "input" || Config::parse_bool(value).unwrap_or(false),
        // Git for Windows always sets it, in a file of its own. If there is no value, that
        // file was not found, which happens with some ways of installing git.
        Err(_) => cfg!(windows),
    }
}

fn has_crlf(bytes: &[u8]) -> bool {
    bytes.windows(2).any(|pair| pair == b"\r\n")
}

fn without_crlf(bytes: &[u8]) -> Vec<u8> {
    let mut rest = bytes.iter().copied().peekable();
    let mut kept = Vec::with_capacity(bytes.len());
    while let Some(byte) = rest.next() {
        if byte != b'\r' || rest.peek() != Some(&b'\n') {
            kept.push(byte);
        }
    }
    kept
}

/// The guess git makes before it converts line endings. Stricter than the one for a diff.
fn looks_binary(bytes: &[u8]) -> bool {
    // An end-of-file mark of DOS does not count.
    let bytes = bytes.strip_suffix(b"\x1a").unwrap_or(bytes);
    let (mut printable, mut others) = (0, 0);
    for (i, byte) in bytes.iter().enumerate() {
        match byte {
            0 => return true,
            b'\r' if bytes.get(i + 1) != Some(&b'\n') => return true,
            b'\r' | b'\n' => {}
            0x08 | b'\t' | 0x1b | 0x0c => printable += 1,
            0x01..=0x1f | 0x7f => others += 1,
            _ => printable += 1,
        }
    }
    printable / 128 < others
}

fn diff_options() -> DiffOptions {
    let mut options = DiffOptions::new();
    options
        // On by default in git.
        .indent_heuristic(true)
        .max_size(MAX_FILE_BYTES as i64);
    options
}

/// Compares files with the pinned commits. Opens each repo once.
pub(crate) struct Comparer<'a> {
    adapter: &'a dyn Adapter,
    baseline: &'a Baseline,
    git_folders: HashMap<PathBuf, Option<PathBuf>>,
    /// None for one that could not be opened.
    repos: HashMap<PathBuf, Option<Rc<BaseRepo>>>,
}

enum Compared {
    Same,
    Binary,
    Changed {
        hunks: Vec<Vec<DiffLine>>,
        added: usize,
        removed: usize,
        truncated: bool,
    },
}

impl<'a> Comparer<'a> {
    pub(crate) fn new(adapter: &'a dyn Adapter, baseline: &'a Baseline) -> Self {
        Self {
            adapter,
            baseline,
            git_folders: HashMap::new(),
            repos: HashMap::new(),
        }
    }

    /// Zeros for a file that is as it was. None for a change without lines to count, such as
    /// one to a binary file, and for a file that cannot be compared.
    fn count(&mut self, ids: &[String]) -> Vec<Option<ChangeCount>> {
        ids.iter()
            .map(|id| match self.compare(id, 0) {
                Ok(FileDiff::Diff { added, removed, .. }) => Some(ChangeCount { added, removed }),
                Ok(FileDiff::None { is_same, .. }) => is_same.then_some(ChangeCount {
                    added: 0,
                    removed: 0,
                }),
                Err(_) => None,
            })
            .collect()
    }

    /// Sends at most `max_lines`, but counts them all.
    pub(crate) fn compare(&mut self, id: &str, max_lines: usize) -> Result<FileDiff> {
        let path = self.adapter.local_file(id)?;
        let on_disk = match fs::symlink_metadata(&path) {
            Ok(metadata) => Some(metadata),
            Err(e) if is_missing(&e) => None,
            Err(e) => return Err(describe_io_error(&e, &path)),
        };
        if let Some(metadata) = &on_disk {
            if metadata.is_dir() || (metadata.is_symlink() && path.is_dir()) {
                return Ok(no_diff("This is a folder."));
            }
            if !metadata.is_file() && !metadata.is_symlink() {
                return Ok(no_diff("This is not a regular file."));
            }
        }

        let folder = nearest_existing_folder(&path).map_err(|e| describe_io_error(&e, &path))?;
        let repo = self.repo_at(folder)?;
        let Some((repo, inside)) = repo
            .as_deref()
            .and_then(|repo| Some((repo, path.strip_prefix(&repo.folder).ok()?)))
        else {
            return Ok(no_diff(
                "This is not in a git repository, so there is nothing to compare it with.",
            ));
        };
        let compared = compare_in_repo(repo, inside, &path, on_disk.as_ref(), max_lines);
        compared.map_err(|e| match e.downcast_ref() {
            Some(e) => describe_git_error(e),
            None => e,
        })
    }

    fn repo_at(&mut self, folder: &Path) -> Result<Option<Rc<BaseRepo>>> {
        let git_folder = match self.git_folders.get(folder) {
            Some(known) => known.clone(),
            None => {
                let found = self.baseline.find_git_folder(folder)?;
                self.git_folders.insert(folder.to_path_buf(), found.clone());
                found
            }
        };
        let Some(git_folder) = git_folder else {
            return Ok(None);
        };
        if let Some(known) = self.repos.get(&git_folder) {
            return Ok(known.clone());
        }
        let opened =
            BaseRepo::open(folder, git_folder.clone(), self.baseline).map(|repo| repo.map(Rc::new));
        // Also remembered if it failed, so that it is not tried again for each file.
        let known = opened.as_ref().ok().cloned().flatten();
        self.repos.insert(git_folder, known);
        opened
    }
}

fn compare_in_repo(
    repo: &BaseRepo,
    inside: &Path,
    path: &Path,
    on_disk: Option<&Metadata>,
    max_lines: usize,
) -> Result<FileDiff> {
    let old = repo.find(inside)?;
    let old = match (old.as_ref().and_then(|old| old.kind), on_disk) {
        (Some(ObjectType::Tree), None) => return Ok(no_diff("This was a folder.")),
        (Some(ObjectType::Commit), None) => return Ok(no_diff("This was a git submodule.")),
        // A folder that has been replaced by a file is no earlier version of that file.
        (Some(ObjectType::Blob), _) => old,
        _ => None,
    };

    if let Some(filter) = old.as_ref().and_then(|old| repo.filter(&old.path)) {
        return Ok(no_diff(&if filter == "lfs" {
            "This file is stored with Git LFS, so its changes cannot be shown.".to_string()
        } else {
            format!(
                "Git stores this file in another form ({filter}), so its changes cannot be shown."
            )
        }));
    }

    let too_large = Ok(no_diff("This file is larger than 2 MB."));
    if let Some(old) = &old {
        if repo.repo.odb()?.read_header(old.id)?.0 > MAX_FILE_BYTES {
            return too_large;
        }
    }
    let new = match on_disk {
        Some(metadata) => read_content(path, metadata)?,
        None => None,
    };
    if new.as_ref().is_some_and(|new| new.len() > MAX_FILE_BYTES) {
        return too_large;
    }

    let is_same = old.is_some() == new.is_some();
    let (compared, if_same) = match (&old, new) {
        // Created since, and deleted again.
        (None, None) => (Compared::Same, "This file no longer exists."),
        (None, Some(new)) => (
            read_patch(
                &Patch::from_buffers(&[], None, &new, None, Some(&mut diff_options()))?,
                max_lines,
            )?,
            "This new file is empty.",
        ),
        (Some(old), None) => (
            repo.diff(old, &[], max_lines)?,
            "This file was empty and is now deleted.",
        ),
        (Some(old), Some(mut new)) => {
            if on_disk.is_some_and(Metadata::is_file) {
                new = repo.stored_form(&old.path, new)?;
            }
            (repo.diff(old, &new, max_lines)?, "Nothing changed.")
        }
    };
    Ok(match compared {
        Compared::Same => FileDiff::None {
            reason: if_same.to_string(),
            // An empty file that is new or deleted has no lines, but it is a change.
            is_same,
        },
        Compared::Binary => no_diff("This is a binary file."),
        Compared::Changed {
            hunks,
            added,
            removed,
            truncated,
        } => FileDiff::Diff {
            hunks,
            added,
            removed,
            truncated,
            base: repo.name(),
        },
    })
}

fn no_diff(reason: &str) -> FileDiff {
    FileDiff::None {
        reason: reason.to_string(),
        is_same: false,
    }
}

/// For a link, that is where it points, as in git. The link is never followed. Stops after
/// one byte more than is allowed. None if the file has just been deleted.
fn read_content(path: &Path, metadata: &Metadata) -> Result<Option<Vec<u8>>> {
    let content = if metadata.is_symlink() {
        fs::read_link(path).map(|target| {
            let target = target.to_string_lossy();
            if cfg!(windows) {
                target.replace('\\', "/").into_bytes()
            } else {
                target.into_owned().into_bytes()
            }
        })
    } else {
        // On Windows, this lets other programs write, rename and delete it meanwhile.
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|file| file.take(MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes))
            .map(|_| bytes)
    };
    match content {
        Ok(content) => Ok(Some(content)),
        Err(e) if is_missing(&e) => Ok(None),
        Err(e) => Err(describe_io_error(&e, path)),
    }
}

fn read_patch(patch: &Patch, max_lines: usize) -> Result<Compared, git2::Error> {
    if patch.delta().flags().is_binary() {
        return Ok(Compared::Binary);
    }
    let (_, added, removed) = patch.line_stats()?;
    if added + removed == 0 {
        return Ok(Compared::Same);
    }
    let mut hunks = Vec::new();
    let mut lines_left = max_lines;
    let mut truncated = false;
    'hunks: for hunk in 0..patch.num_hunks() {
        hunks.push(Vec::new());
        for index in 0..patch.num_lines_in_hunk(hunk)? {
            let line = patch.line_in_hunk(hunk, index)?;
            let kind = match line.origin_value() {
                DiffLineType::Context => LineKind::Same,
                DiffLineType::Addition => LineKind::Added,
                DiffLineType::Deletion => LineKind::Removed,
                // A note that the file does not end with a new line.
                _ => continue,
            };
            if lines_left == 0 {
                truncated = true;
                break 'hunks;
            }
            lines_left -= 1;
            let (text, is_cut) = line_text(line.content());
            truncated |= is_cut;
            hunks[hunk].push(DiffLine {
                kind,
                before: line.old_lineno(),
                after: line.new_lineno(),
                text,
            });
        }
    }
    hunks.retain(|lines| !lines.is_empty());
    Ok(Compared::Changed {
        hunks,
        added,
        removed,
        truncated,
    })
}

/// The line without its ending, and whether it was cut. Bytes that are not UTF-8 are replaced.
fn line_text(line: &[u8]) -> (String, bool) {
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let text = String::from_utf8_lossy(line);
    match text.char_indices().nth(MAX_LINE_CHARS) {
        Some((end, _)) => (format!("{}…", &text[..end]), true),
        None => (text.into_owned(), false),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::adapters::filesystem::FilesystemAdapter;
    use git2::{IndexAddOption, ResetType, Signature};
    use serde_json::json;
    use tempfile::{tempdir, TempDir};

    /// An opened folder, with a baseline that starts empty.
    struct Project {
        _dir: TempDir,
        root: PathBuf,
        adapter: FilesystemAdapter,
        baseline: Baseline,
    }

    impl Project {
        /// Not in a repo.
        fn bare() -> Self {
            let dir = tempdir().unwrap();
            let adapter = FilesystemAdapter::new(dir.path().to_path_buf());
            let root = PathBuf::from(adapter.root().unwrap().id);
            Self {
                _dir: dir,
                root,
                adapter,
                baseline: Baseline::default(),
            }
        }

        /// A repo with these files in its first commit.
        fn with(files: &[(&str, &str)]) -> Self {
            let project = Self::bare();
            init(&project.root);
            for (name, content) in files {
                project.write(name, content);
            }
            project.commit();
            project.starting_now()
        }

        /// With a new baseline, so whatever is there counts as there before.
        fn starting_now(self) -> Self {
            Self {
                baseline: Baseline::default(),
                ..self
            }
        }

        fn write(&self, name: &str, content: impl AsRef<[u8]>) {
            let path = self.root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }

        fn remove(&self, name: &str) {
            fs::remove_file(self.root.join(name)).unwrap();
        }

        fn repo(&self) -> Repository {
            Repository::open(&self.root).unwrap()
        }

        fn commit(&self) -> Oid {
            commit_all(&self.repo())
        }

        fn id(&self, name: &str) -> String {
            self.root.join(name).to_string_lossy().into_owned()
        }

        fn try_diff(&self, name: &str) -> Result<FileDiff> {
            Comparer::new(&self.adapter, &self.baseline).compare(&self.id(name), MAX_LINES)
        }

        fn diff(&self, name: &str) -> FileDiff {
            self.try_diff(name).unwrap()
        }

        /// Each line as " 1 1 text", with "-" or "+" in front, and "@" between the hunks.
        fn lines(&self, name: &str) -> Vec<String> {
            let FileDiff::Diff { hunks, .. } = self.diff(name) else {
                panic!("no diff of {name}: {:?}", self.diff(name));
            };
            let number = |n: Option<u32>| n.map_or("_".to_string(), |n| n.to_string());
            let line = |line: &DiffLine| {
                let sign = match line.kind {
                    LineKind::Same => ' ',
                    LineKind::Added => '+',
                    LineKind::Removed => '-',
                };
                let (before, after) = (number(line.before), number(line.after));
                format!("{sign}{before} {after} {}", line.text)
            };
            let hunks: Vec<Vec<String>> = hunks
                .iter()
                .map(|hunk| hunk.iter().map(line).collect())
                .collect();
            hunks.join(&"@".to_string())
        }

        /// Added and removed. None where there is no diff.
        fn counts(&self, name: &str) -> Option<(usize, usize)> {
            count_of(&self.diff(name))
        }

        fn reason(&self, name: &str) -> String {
            match self.diff(name) {
                FileDiff::None { reason, .. } => reason,
                diff => panic!("{name} has a diff: {diff:?}"),
            }
        }
    }

    pub(crate) fn count_of(diff: &FileDiff) -> Option<(usize, usize)> {
        match diff {
            FileDiff::Diff { added, removed, .. } => Some((*added, *removed)),
            FileDiff::None { .. } => None,
        }
    }

    /// With fixed settings, as those of the machine can differ.
    pub(crate) fn init(folder: &Path) -> Repository {
        let repo = Repository::init(folder).unwrap();
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        repo
    }

    fn signature() -> Signature<'static> {
        Signature::now("Ada", "ada@example.com").unwrap()
    }

    fn staged_tree(repo: &Repository) -> Oid {
        let mut index = repo.index().unwrap();
        index.add_all(["*"], IndexAddOption::DEFAULT, None).unwrap();
        index.update_all(["*"], None).unwrap();
        index.write().unwrap();
        index.write_tree().unwrap()
    }

    pub(crate) fn commit_all(repo: &Repository) -> Oid {
        let tree = repo.find_tree(staged_tree(repo)).unwrap();
        let parent = repo.head().ok().map(|head| head.peel_to_commit().unwrap());
        let parents: Vec<_> = parent.iter().collect();
        let author = signature();
        repo.commit(Some("HEAD"), &author, &author, "work", &tree, &parents)
            .unwrap()
    }

    fn numbered(lines: std::ops::Range<usize>) -> String {
        lines.map(|i| format!("line {i}\n")).collect()
    }

    #[test]
    fn json_matches_the_frontend_type() {
        let line = |kind, before, after| DiffLine {
            kind,
            before,
            after,
            text: "t".into(),
        };
        let diff = FileDiff::Diff {
            hunks: vec![vec![
                line(LineKind::Same, Some(1), Some(1)),
                line(LineKind::Removed, Some(2), None),
                line(LineKind::Added, None, Some(2)),
            ]],
            added: 1,
            removed: 1,
            truncated: false,
            base: "abc1234".into(),
        };
        assert_eq!(
            serde_json::to_value(diff).unwrap(),
            json!({
                "kind": "diff",
                "hunks": [[
                    {"kind": "same", "before": 1, "after": 1, "text": "t"},
                    {"kind": "removed", "before": 2, "after": null, "text": "t"},
                    {"kind": "added", "before": null, "after": 2, "text": "t"},
                ]],
                "added": 1,
                "removed": 1,
                "truncated": false,
                "base": "abc1234",
            })
        );
        assert_eq!(
            serde_json::to_value(no_diff("r")).unwrap(),
            json!({"kind": "none", "reason": "r"})
        );
        let counts = [
            Some(ChangeCount {
                added: 1,
                removed: 2,
            }),
            None,
        ];
        assert_eq!(
            serde_json::to_value(counts).unwrap(),
            json!([{"added": 1, "removed": 2}, null])
        );
    }

    #[test]
    fn shows_changed_places_with_the_lines_around_them() {
        let project = Project::with(&[("a.txt", &numbered(1..21))]);
        let edited = numbered(1..21)
            .replace("line 2\n", "line two\n")
            .replace("line 19\n", "");
        project.write("a.txt", edited);
        assert_eq!(
            project.lines("a.txt"),
            [
                " 1 1 line 1",
                "-2 _ line 2",
                "+_ 2 line two",
                " 3 3 line 3",
                " 4 4 line 4",
                " 5 5 line 5",
                "@",
                " 16 16 line 16",
                " 17 17 line 17",
                " 18 18 line 18",
                "-19 _ line 19",
                " 20 19 line 20",
            ]
        );
        let head = project.repo().head().unwrap().target().unwrap();
        let FileDiff::Diff {
            added,
            removed,
            truncated,
            base,
            ..
        } = project.diff("a.txt")
        else {
            panic!("no diff");
        };
        assert_eq!((added, removed, truncated), (1, 2, false));
        assert_eq!(base, head.to_string()[..7]);
    }

    #[test]
    fn new_files_are_all_added_and_deleted_ones_all_removed() {
        let project = Project::with(&[
            (".gitignore", "*.log\nlogs/\n"),
            ("old.txt", "1\n2\n"),
            ("sub/old.txt", "1\n"),
            ("was-empty.txt", ""),
        ]);
        for name in ["new.txt", "deep/er/new.txt", "a.log", "logs/a.txt"] {
            project.write(name, "1\n2\n");
            assert_eq!(project.lines(name), ["+_ 1 1", "+_ 2 2"], "{name}");
        }
        project
            .repo()
            .index()
            .unwrap()
            .add_path(Path::new("new.txt"))
            .unwrap();
        assert_eq!(project.counts("new.txt"), Some((2, 0)));

        project.remove("old.txt");
        assert_eq!(project.lines("old.txt"), ["-1 _ 1", "-2 _ 2"]);
        fs::remove_dir_all(project.root.join("sub")).unwrap();
        assert_eq!(project.counts("sub/old.txt"), Some((0, 1)));

        project.write("empty.txt", "");
        assert_eq!(project.reason("empty.txt"), "This new file is empty.");
        project.remove("was-empty.txt");
        assert_eq!(
            project.reason("was-empty.txt"),
            "This file was empty and is now deleted."
        );
        project.remove("new.txt");
        assert_eq!(project.reason("new.txt"), "This file no longer exists.");
    }

    #[test]
    fn a_file_put_back_has_not_changed() {
        let project = Project::with(&[("a.txt", "one\n")]);
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
        // The same size, and within the same second.
        project.write("a.txt", "two\n");
        assert_eq!(project.counts("a.txt"), Some((1, 1)));
        project.write("a.txt", "one\n");
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
        project.remove("a.txt");
        project.write("a.txt", "one\n");
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
    }

    #[cfg(unix)]
    #[test]
    fn changed_permissions_are_not_a_change() {
        use std::os::unix::fs::PermissionsExt;
        let project = Project::with(&[("a.sh", "one\n")]);
        let path = project.root.join("a.sh");
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(project.reason("a.sh"), "Nothing changed.");
    }

    #[test]
    fn the_baseline_stays_while_an_agent_commits() {
        let project = Project::with(&[("a.txt", "one\n"), ("gone.txt", "1\n")]);
        let repo = project.repo();
        let first = repo.head().unwrap().peel_to_commit().unwrap();
        // Not committed before watching started, so it is included.
        project.write("a.txt", "one\ntwo\n");
        project.baseline.pin_repo_at(&project.root);

        let check = |step: &str| {
            assert_eq!(project.counts("a.txt"), Some((2, 0)), "{step}");
            assert_eq!(project.counts("new.txt"), Some((1, 0)), "{step}");
            assert_eq!(project.counts("gone.txt"), Some((0, 1)), "{step}");
        };
        project.write("a.txt", "one\ntwo\nthree\n");
        project.write("new.txt", "1\n");
        project.remove("gone.txt");
        check("edited");
        project.commit();
        check("committed");

        let tree = repo.find_tree(staged_tree(&repo)).unwrap();
        let last = repo.head().unwrap().peel_to_commit().unwrap();
        last.amend(Some("HEAD"), None, None, None, Some("better"), Some(&tree))
            .unwrap();
        check("amended");

        repo.branch("other", &first, false).unwrap();
        repo.set_head("refs/heads/other").unwrap();
        check("on another branch");

        // As a rebase does: other commits, and HEAD at none of the earlier ones.
        repo.set_head_detached(first.id()).unwrap();
        let author = signature();
        let rebased = repo.commit(None, &author, &author, "rebased", &tree, &[]);
        let rebased = repo.find_object(rebased.unwrap(), None).unwrap();
        repo.reset(&rebased, ResetType::Hard, None).unwrap();
        check("rebased");

        repo.reset(first.as_object(), ResetType::Hard, None)
            .unwrap();
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
    }

    #[test]
    fn without_a_watch_the_first_diff_pins() {
        let project = Project::with(&[("a.txt", "one\n")]);
        project.write("a.txt", "two\n");
        project.commit();
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
        project.write("a.txt", "three\n");
        project.commit();
        assert_eq!(project.lines("a.txt"), ["-1 _ two", "+_ 1 three"]);
    }

    #[test]
    fn a_repo_without_commits_is_compared_with_nothing() {
        let project = Project::bare();
        init(&project.root);
        project.write("a.txt", "one\n");
        for _ in 0..2 {
            let FileDiff::Diff { added, base, .. } = project.diff("a.txt") else {
                panic!("no diff");
            };
            assert_eq!((added, base.as_str()), (1, EMPTY_TREE));
            project.commit();
        }
    }

    #[test]
    fn a_repo_in_the_place_of_another_is_new() {
        let project = Project::with(&[("a.txt", "one\n")]);
        project.baseline.pin_repo_at(&project.root);
        // More than the clock of a disk is off by.
        std::thread::sleep(std::time::Duration::from_millis(50));
        fs::rename(project.root.join(".git"), project.root.join("old")).unwrap();
        init(&project.root);
        project.write("a.txt", "two\n");
        project.commit();
        assert_eq!(project.counts("a.txt"), Some((1, 0)));
    }

    #[test]
    fn each_repo_has_its_own_baseline() {
        // The opened folder is inside one repo and has another below it.
        let outer = Project::with(&[("app/a.txt", "one\n"), (".gitignore", "nested\n")]);
        let adapter = FilesystemAdapter::new(outer.root.join("app"));
        let mut app = Project {
            root: PathBuf::from(adapter.root().unwrap().id),
            adapter,
            baseline: Baseline::default(),
            _dir: tempdir().unwrap(),
        };
        app.write("nested/b.txt", "one\n");
        let nested = init(&app.root.join("nested"));
        let nested_commit = commit_all(&nested);
        app.baseline = Baseline::default();
        app.baseline.pin_repo_at(&app.root);
        app.write("nested/b.txt", "two\n");
        app.baseline.pin_repo_of(&app.root.join("nested/b.txt"));
        commit_all(&nested);

        app.write("a.txt", "two\n");
        outer.commit();
        assert_eq!(app.lines("a.txt"), ["-1 _ one", "+_ 1 two"]);
        assert_eq!(app.lines("nested/b.txt"), ["-1 _ one", "+_ 1 two"]);
        let FileDiff::Diff { base, .. } = app.diff("nested/b.txt") else {
            panic!("no diff");
        };
        assert_eq!(base, nested_commit.to_string()[..7]);
        // Inside the repo, but outside the opened folder.
        let error = app.try_diff("../.gitignore").unwrap_err().to_string();
        assert!(error.starts_with("This is outside the opened"), "{error}");
    }

    #[test]
    fn a_worktree_and_a_submodule_have_their_own_commit() {
        let project = Project::with(&[("a.txt", "one\n")]);
        let repo = project.repo();
        let tree = project.root.join("tree");
        repo.worktree("tree", &tree, None).unwrap();
        project.write("tree/a.txt", "two\n");
        assert_eq!(project.counts("tree/a.txt"), Some((1, 1)));
        commit_all(&Repository::open(&tree).unwrap());
        assert_eq!(project.counts("tree/a.txt"), Some((1, 1)));
        assert_eq!(project.reason("a.txt"), "Nothing changed.");

        let project = Project::with(&[("a.txt", "one\n")]);
        project.write("module/b.txt", "one\n");
        commit_all(&init(&project.root.join("module")));
        let project = project.starting_now();
        // Adds the module as a commit, as `git submodule add` does.
        let repo = project.repo();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("module")).unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let (author, head) = (signature(), repo.head().unwrap());
        let head = head.peel_to_commit().unwrap();
        repo.commit(Some("HEAD"), &author, &author, "module", &tree, &[&head])
            .unwrap();
        project.write("module/b.txt", "two\n");
        assert_eq!(project.counts("module/b.txt"), Some((1, 1)));
        assert_eq!(project.reason("module"), "This is a folder.");
        fs::rename(project.root.join("module"), project.root.join("moved")).unwrap();
        assert_eq!(project.reason("module"), "This was a git submodule.");
    }

    #[test]
    fn says_why_there_is_no_diff() {
        let project = Project::with(&[
            ("a.txt", "one\n"),
            ("image.png", "a\0b"),
            ("sub/a.txt", "one\n"),
            ("marked.dat", "one\n"),
            (".gitattributes", "marked.dat binary\n*.big filter=lfs\n"),
            ("model.big", "version https://git-lfs.github.com/spec/v1\n"),
            ("shrunk.txt", &"a\n".repeat(MAX_FILE_BYTES)),
        ]);
        project.write("image.png", "a\0c");
        project.write("new.bin", "a\0c");
        project.write("marked.dat", "two\n");
        project.write("model.big", "the real content\n");
        project.write("shrunk.txt", "a\n");
        project.write("huge.txt", vec![b'a'; MAX_FILE_BYTES + 1]);
        for (name, reason) in [
            ("", "This is a folder."),
            ("sub", "This is a folder."),
            ("image.png", "This is a binary file."),
            ("new.bin", "This is a binary file."),
            ("marked.dat", "This is a binary file."),
            (
                "model.big",
                "This file is stored with Git LFS, so its changes cannot be shown.",
            ),
            ("shrunk.txt", "This file is larger than 2 MB."),
            ("huge.txt", "This file is larger than 2 MB."),
            ("never.txt", "This file no longer exists."),
        ] {
            assert_eq!(project.reason(name), reason, "{name}");
        }
        fs::remove_dir_all(project.root.join("sub")).unwrap();
        assert_eq!(project.reason("sub"), "This was a folder.");

        let project = Project::bare();
        project.write("a.txt", "one\n");
        assert!(project.reason("a.txt").starts_with("This is not in a git"));
        Repository::init_bare(project.root.join("bare")).unwrap();
        assert!(project.reason("bare/config").starts_with("This is not in"));
    }

    #[test]
    fn a_file_and_a_folder_can_trade_places() {
        let project = Project::with(&[("a", "one\n"), ("b/c.txt", "one\n")]);
        project.remove("a");
        project.write("a/new.txt", "1\n2\n");
        fs::remove_dir_all(project.root.join("b")).unwrap();
        project.write("b", "1\n2\n3\n");
        assert_eq!(project.reason("a"), "This is a folder.");
        assert_eq!(project.counts("a/new.txt"), Some((2, 0)));
        assert_eq!(project.counts("b"), Some((3, 0)));
        assert_eq!(project.counts("b/c.txt"), Some((0, 1)));
    }

    #[cfg(unix)]
    #[test]
    fn links_are_never_read_through() {
        use std::os::unix::fs::symlink;
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "secret\n").unwrap();
        init(outside.path());
        let project = Project::with(&[("a.txt", "one\n"), ("sub/a.txt", "one\n")]);
        let link = |target: &Path, name: &str| symlink(target, project.root.join(name)).unwrap();
        link(outside.path(), "out");
        link(&outside.path().join("secret.txt"), "new-link");
        project.remove("a.txt");
        link(&outside.path().join("secret.txt"), "a.txt");
        link(Path::new("sub"), "in");

        let error = project.try_diff("out/secret.txt").unwrap_err().to_string();
        assert!(error.starts_with("This is outside the opened"), "{error}");
        assert_eq!(project.reason("out"), "This is a folder.");
        // As in git, the content of a link is where it points.
        let target = outside.path().join("secret.txt");
        let target = target.to_string_lossy();
        assert_eq!(project.lines("new-link"), [format!("+_ 1 {target}")]);
        assert_eq!(
            project.lines("a.txt"),
            ["-1 _ one".to_string(), format!("+_ 1 {target}")]
        );

        project.write("sub/a.txt", "two\n");
        assert_eq!(project.lines("in/a.txt"), ["-1 _ one", "+_ 1 two"]);
        // A tracked folder replaced by a link that leads outside.
        fs::remove_dir_all(project.root.join("sub")).unwrap();
        link(outside.path(), "sub");
        assert!(project.try_diff("sub/a.txt").is_err());
    }

    #[test]
    fn line_endings_follow_the_settings_of_the_repo() {
        let text = numbered(1..6);
        let windows = |text: &str| text.replace('\n', "\r\n");
        let edited = windows(&text.replace("line 3", "line three"));

        // What Git for Windows sets, and a repo that asks for it.
        let by_setting = Project::with(&[("a.txt", &text)]);
        let mut config = by_setting.repo().config().unwrap();
        config.set_bool("core.autocrlf", true).unwrap();
        let by_attribute = Project::with(&[
            ("a.txt", &text),
            (".gitattributes", "* text=auto eol=crlf\n"),
        ]);
        for project in [&by_setting, &by_attribute] {
            project.write("a.txt", windows(&text));
            assert_eq!(project.reason("a.txt"), "Nothing changed.");
            project.write("a.txt", &edited);
            assert_eq!(project.counts("a.txt"), Some((1, 1)));
            assert_eq!(project.lines("a.txt")[2], "-3 _ line 3");
            assert_eq!(project.lines("a.txt")[3], "+_ 3 line three");
            project.write("new.txt", &edited);
            assert_eq!(project.lines("new.txt")[0], "+_ 1 line 1");
        }

        // Committed with CRLF, which git then leaves alone.
        let project = Project::with(&[("a.txt", &windows(&text))]);
        let mut config = project.repo().config().unwrap();
        config.set_bool("core.autocrlf", true).unwrap();
        assert_eq!(project.reason("a.txt"), "Nothing changed.");
        project.write("a.txt", &edited);
        assert_eq!(project.counts("a.txt"), Some((1, 1)));

        // Where no conversion is asked for, git counts each line as changed.
        let project = Project::with(&[("a.txt", &text)]);
        project.write("a.txt", windows(&text));
        assert_eq!(project.counts("a.txt"), Some((5, 5)));
    }

    #[test]
    fn names_can_differ_in_case_where_the_disk_allows_it() {
        let project = Project::with(&[("Docs/Readme.md", "one\n")]);
        let mut config = project.repo().config().unwrap();
        for (ignores_case, expected) in [(true, Some("Docs/Readme.md")), (false, None)] {
            config.set_bool("core.ignorecase", ignores_case).unwrap();
            let git_folder = project.baseline.find_git_folder(&project.root);
            let git_folder = git_folder.unwrap().unwrap();
            let repo = BaseRepo::open(&project.root, git_folder, &project.baseline);
            let found = repo.unwrap().unwrap().find(Path::new("docs/README.md"));
            let path = found.unwrap().map(|file| file.path);
            assert_eq!(path.as_deref(), expected);
        }
        if cfg!(windows) {
            project.write("Docs/Readme.md", "two\n");
            assert_eq!(project.counts("docs/README.md"), Some((1, 1)));
        }
    }

    #[test]
    fn shows_text_that_is_not_utf8_and_files_without_a_last_new_line() {
        let project = Project::with(&[("a.txt", "one\ntwo")]);
        project.write("a.txt", b"one\ncaf\xe9");
        assert_eq!(
            project.lines("a.txt"),
            [" 1 1 one", "-2 _ two", "+_ 2 caf\u{fffd}"]
        );
        project.write("a.txt", "one\ntwo\n");
        assert_eq!(project.lines("a.txt"), [" 1 1 one", "-2 _ two", "+_ 2 two"]);
    }

    #[test]
    fn cuts_what_is_sent_but_counts_everything() {
        let project = Project::with(&[("a.txt", &numbered(0..3000))]);
        project.write("a.txt", numbered(3000..6000));
        let FileDiff::Diff {
            hunks,
            added,
            removed,
            truncated,
            ..
        } = project.diff("a.txt")
        else {
            panic!("no diff");
        };
        assert_eq!((added, removed, truncated), (3000, 3000, true));
        assert_eq!(hunks.iter().map(Vec::len).sum::<usize>(), MAX_LINES);

        let long = "é".repeat(MAX_LINE_CHARS);
        for (line, expected, is_cut) in [
            (long.clone(), long.clone(), false),
            (format!("{long}é"), format!("{long}…"), true),
        ] {
            project.write("long.txt", format!("{line}\r\n"));
            let FileDiff::Diff {
                hunks, truncated, ..
            } = project.diff("long.txt")
            else {
                panic!("no diff");
            };
            assert_eq!((&hunks[0][0].text, truncated), (&expected, is_cut));
        }
    }

    #[test]
    fn counts_many_files_and_skips_those_without_a_diff() {
        let project = Project::with(&[("a.txt", "one\n"), ("same.txt", "one\n")]);
        project.write("nested/b.txt", "one\n");
        commit_all(&init(&project.root.join("nested")));
        let project = project.starting_now();
        // Not a repo that can be opened.
        project.write("broken/.git", "gitdir: nowhere\n");
        project.write("broken/c.txt", "one\n");
        project.write("a.txt", "two\nthree\n");
        project.write("nested/b.txt", "two\n");
        let ids = [
            "a.txt",
            "../a.txt",
            "same.txt",
            "broken/c.txt",
            "nested/b.txt",
            "a.txt",
        ]
        .map(|name| project.id(name));
        let mut comparer = Comparer::new(&project.adapter, &project.baseline);
        let counts = comparer.count(&ids);
        let count = |added, removed| Some(ChangeCount { added, removed });
        assert_eq!(
            counts,
            [
                count(2, 1),
                None,
                count(0, 0),
                None,
                count(1, 1),
                count(2, 1)
            ]
        );
        assert_eq!(comparer.repos.len(), 2);
    }

    #[test]
    fn a_watch_can_keep_the_baseline_or_start_over() {
        let project = Project::with(&[("a.txt", "one\n")]);
        let baselines = Baselines::default();
        let count = |project: &Project| {
            let baseline = baselines.current();
            let mut comparer = Comparer::new(&project.adapter, &baseline);
            count_of(&comparer.compare(&project.id("a.txt"), MAX_LINES).unwrap())
        };
        let start = |watch_id, keep| {
            let baseline = baselines.for_watch(keep);
            baseline.pin_repo_at(&project.root);
            baselines.replace(watch_id, baseline);
        };
        // Nothing to keep yet, so this one pins.
        start(1, true);
        project.write("a.txt", "two\n");
        project.commit();
        assert_eq!(count(&project), Some((1, 1)));
        start(2, true);
        assert_eq!(count(&project), Some((1, 1)));
        start(3, false);
        assert_eq!(count(&project), None);
    }

    #[test]
    fn a_repo_made_since_is_compared_with_nothing() {
        // Without a repo when watching starts. The agent makes one and commits everything.
        let project = Project::bare();
        project.write("before.txt", "one\n");
        project.baseline.pin_repo_at(&project.root);
        project.write("a.txt", "one\ntwo\n");
        init(&project.root);
        project.commit();
        project.write("a.txt", "one\ntwo\nthree\n");
        project.commit();
        let FileDiff::Diff { added, base, .. } = project.diff("a.txt") else {
            panic!("no diff: {:?}", project.diff("a.txt"));
        };
        assert_eq!((added, base.as_str()), (3, EMPTY_TREE));
        // Nothing tells how it was before.
        assert_eq!(project.counts("before.txt"), Some((1, 0)));

        // The same in a folder below, known from the first edit there.
        let project = Project::bare();
        project.baseline.pin_repo_at(&project.root);
        project.write("app/src/a.txt", "one\n");
        project
            .baseline
            .pin_repo_of(&project.root.join("app/src/a.txt"));
        commit_all(&init(&project.root.join("app")));
        assert_eq!(project.counts("app/src/a.txt"), Some((1, 0)));
    }

    /// Nothing was seen of the folder before the repo was complete, as with `git clone`.
    #[test]
    fn a_repo_that_arrives_whole_is_new() {
        let project = Project::bare();
        fs::create_dir(project.root.join("old")).unwrap();
        project.write("old/a.txt", "one\n");
        commit_all(&init(&project.root.join("old")));
        // More than the clock of a disk is off by.
        std::thread::sleep(std::time::Duration::from_millis(50));
        let project = project.starting_now();
        project.baseline.pin_repo_at(&project.root);
        std::thread::sleep(std::time::Duration::from_millis(50));
        project.write("new/a.txt", "one\n");
        commit_all(&init(&project.root.join("new")));
        assert_eq!(project.counts("new/a.txt"), Some((1, 0)));
        // One that was there is compared with its last commit.
        assert_eq!(project.reason("old/a.txt"), "Nothing changed.");
        // A second folder of a repo that was there is no new repo.
        let repo = Repository::open(project.root.join("old")).unwrap();
        repo.worktree("tree", &project.root.join("tree"), None)
            .unwrap();
        project
            .baseline
            .pin_repo_of(&project.root.join("tree/a.txt"));
        project.write("tree/a.txt", "two\n");
        assert_eq!(project.counts("tree/a.txt"), Some((1, 1)));
    }

    /// Reading must survive a file that shrinks, and never stand in the way of a save.
    #[test]
    fn files_can_be_saved_while_they_are_compared() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let text = |lines| numbered(0..lines);
        let project = Project::with(&[("a.txt", &text(20_000)), ("b.txt", &text(20_000))]);
        project.baseline.pin_repo_at(&project.root);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for i in 0..600 {
                    // Cut short and written again, and replaced as a whole.
                    let content = format!("{i}\n{}", text(20_000 - i % 7 * 3000));
                    fs::write(project.root.join("a.txt"), &content).expect("could not save");
                    fs::write(project.root.join("b.tmp"), &content).unwrap();
                    fs::rename(project.root.join("b.tmp"), project.root.join("b.txt"))
                        .expect("could not replace");
                }
                done.store(true, Ordering::SeqCst);
            });
            while !done.load(Ordering::SeqCst) {
                for name in ["a.txt", "b.txt"] {
                    project.try_diff(name).expect("could not compare");
                }
            }
        });
        assert!(project.counts("a.txt").is_some());
    }

    /// The recap leaves out the first group and lists the second without a count.
    #[test]
    fn counts_tell_unchanged_files_from_those_without_a_count() {
        let project = Project::with(&[
            ("back.txt", "one\n"),
            ("same.png", "a\0b"),
            ("changed.png", "a\0b"),
            ("emptied.txt", ""),
            ("sub/a.txt", "one\n"),
        ]);
        let count = |project: &Project, name: &str| {
            Comparer::new(&project.adapter, &project.baseline)
                .count(&[project.id(name)])
                .remove(0)
        };
        project.write("back.txt", "two\n");
        project.write("back.txt", "one\n");
        project.write("brief.txt", "one\n");
        project.remove("brief.txt");
        for name in ["back.txt", "same.png", "brief.txt"] {
            let zeros = ChangeCount {
                added: 0,
                removed: 0,
            };
            assert_eq!(count(&project, name), Some(zeros), "{name}");
        }

        project.write("changed.png", "a\0c");
        project.write("new.png", "a\0c");
        project.write("huge.txt", vec![b'a'; MAX_FILE_BYTES + 1]);
        project.write("new-and-empty.txt", "");
        project.remove("emptied.txt");
        for name in [
            "changed.png",
            "new.png",
            "huge.txt",
            "new-and-empty.txt",
            "emptied.txt",
            "sub",
            "../gone.txt",
        ] {
            assert_eq!(count(&project, name), None, "{name}");
        }
        // Gone as well, but not in a repo.
        assert_eq!(count(&Project::bare(), "brief.txt"), None);
    }

    #[test]
    fn a_late_start_does_not_replace_a_newer_baseline() {
        let baselines = Baselines::default();
        let (second, third) = (Arc::new(Baseline::default()), Arc::new(Baseline::default()));
        baselines.replace(3, third.clone());
        baselines.replace(2, second);
        assert!(Arc::ptr_eq(&baselines.current(), &third));
    }

    /// Runs git itself. Returns None if it is not installed.
    fn git(folder: &Path, arguments: &[&str]) -> Option<String> {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(folder)
            .args(arguments)
            .output()
            .ok()?;
        assert!(output.status.success(), "{output:?}");
        Some(String::from_utf8(output.stdout).unwrap())
    }

    #[test]
    fn counts_equal_those_of_git() {
        // Small and repeatable, so that a failure can be looked into.
        let mut seed = 7_u64;
        let mut random = |below: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (seed >> 33) % below
        };
        let project = Project::bare();
        init(&project.root);
        let names: Vec<String> = (0..60).map(|i| format!("d{}/f{i}.txt", i % 7)).collect();
        let mut texts: Vec<Vec<String>> = Vec::new();
        for name in &names {
            let lines = (0..random(200)).map(|_| format!("line {}", random(12)));
            texts.push(lines.collect());
            project.write(name, texts.last().unwrap().join("\n"));
        }
        let base = project.commit().to_string();
        project.baseline.pin_repo_at(&project.root);
        for (i, (name, lines)) in names.iter().zip(&mut texts).enumerate() {
            for _ in 0..random(8) {
                let at = random(lines.len() as u64 + 1) as usize;
                match random(3) {
                    0 => lines.insert(at, format!("new {}", random(12))),
                    1 if at < lines.len() => drop(lines.remove(at)),
                    _ if at < lines.len() => lines[at] = "changed".to_string(),
                    _ => {}
                }
            }
            match i % 10 {
                0 => project.remove(name),
                1 => project.write(name, lines.join("\r\n")),
                _ => project.write(name, lines.join("\n")),
            }
            if i % 20 == 0 {
                project.commit();
            }
        }

        assert!(assert_counts_equal_git(&project, &names, &base) > 40);
    }

    /// Returns how many files have a count, or `usize::MAX` if git is not installed.
    fn assert_counts_equal_git(project: &Project, names: &[String], base: &str) -> usize {
        let Some(expected) = git(&project.root, &["diff", "--numstat", base]) else {
            eprintln!("skipped: git is not installed");
            return usize::MAX;
        };
        // Git writes "-" for the lines of a binary file.
        let mut expected: Vec<&str> = expected.lines().filter(|l| !l.starts_with('-')).collect();
        let ids: Vec<String> = names.iter().map(|name| project.id(name)).collect();
        let counts = Comparer::new(&project.adapter, &project.baseline).count(&ids);
        let mut ours: Vec<String> = names
            .iter()
            .zip(counts)
            .filter_map(|(name, count)| {
                let ChangeCount { added, removed } = count?;
                // Git leaves out files that did not change.
                (added + removed > 0).then(|| format!("{added}\t{removed}\t{name}"))
            })
            .collect();
        expected.sort_unstable();
        ours.sort_unstable();
        assert_eq!(ours, expected);
        ours.len()
    }

    /// Every kind of line ending before and after, under every rule for them.
    #[test]
    fn line_endings_are_counted_as_git_does() {
        let contents = [
            "a\nb\nc\n",
            "a\r\nb\r\nc\r\n",
            "a\r\nb\nc\r\n",
            "a\nB\nc\n",
            "a\r\nB\r\nc\r\n",
            "a\r\nb\rx\r\nc\r\n",
            "a\r\nb\r\nc",
            "a\r\nb\r\nc\r\n\x1a",
            "a\r\n\x01\x02\r\nc\r\n",
            "a\r\nb\0\r\n",
        ];
        let rules = [
            "",
            "text",
            "-text",
            "text=auto",
            "eol=lf",
            "eol=crlf",
            "text=auto eol=crlf",
            "text eol=lf",
            "crlf",
            "-crlf",
            "binary",
        ];
        for autocrlf in ["false", "true", "input"] {
            let project = Project::bare();
            let repo = init(&project.root);
            let mut names = Vec::new();
            let mut attributes = String::new();
            for (rule_number, rule) in rules.iter().enumerate() {
                attributes += &format!("r{rule_number}/* {rule}\n");
                for (i, before) in contents.iter().enumerate() {
                    for j in 0..contents.len() {
                        let name = format!("r{rule_number}/{i}-{j}.txt");
                        project.write(&name, before);
                        names.push(name);
                    }
                }
            }
            // Stored exactly as written, whatever the rules are.
            let base = project.commit().to_string();
            project.write(".gitattributes", attributes);
            let mut config = repo.config().unwrap();
            config.set_str("core.autocrlf", autocrlf).unwrap();
            let project = project.starting_now();
            for name in &names {
                let after = name.rsplit(['-', '.']).nth(1).unwrap();
                project.write(name, contents[after.parse::<usize>().unwrap()]);
            }
            assert!(assert_counts_equal_git(&project, &names, &base) > 300);
        }
    }
}
