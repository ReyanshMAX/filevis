//! Reports file edits under a folder while they happen, whichever program makes them.
//!
//! `notify` calls [`Translator`] on its own thread. That drops noise and queues the rest for a
//! second thread, which merges changes in a [`Batch`] and hands each batch to a callback.
//!
//! Linux watches each folder on its own, and a new one only once its creation is known. Files
//! written before that cause no event, so [`Batch`] looks for them. Windows needs none of this.

use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Result};
use notify::event::{CreateKind, ModifyKind, RemoveKind, RenameMode};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{ipc::Channel, State};

use crate::adapters::filesystem::{has_hidden_attribute, require_folder, strip_verbatim};
use crate::diff::Baseline;
use crate::ipc::AdapterRegistry;

/// A batch is sent once nothing has changed for this long...
const QUIET: Duration = Duration::from_millis(150);
/// ...or this long after its first change.
const MAX_WAIT: Duration = Duration::from_millis(400);
/// Most edits in one batch. The newest are kept.
const MAX_EDITS: usize = 200;
/// Most files remembered between batches. More than `MAX_EDITS`, as many turn out to be nothing.
const MAX_PENDING: usize = 1000;
/// When the queue is full, `notify` waits and Windows drops what does not fit in its buffer.
const MAX_QUEUED: usize = 1024;
/// A file whose content was just edited has a modified time this close to the event.
const EDIT_TIME_TOLERANCE: Duration = Duration::from_secs(3);

const IGNORED_NAMES: [&str; 9] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    "venv",
    "site-packages",
    "AppData",
    // Vim creates this file to test whether a folder is writable.
    "4913",
];

/// Mirrors `FileEdit` in `src/adapters/adapter.ts`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct FileEdit {
    /// The id `FilesystemAdapter` gives the same file.
    id: String,
    kind: EditKind,
    /// Unix milliseconds.
    at: u64,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum EditKind {
    Created,
    Modified,
    Removed,
}

/// The one active watch.
#[derive(Default)]
pub struct WatchRegistry {
    active: Mutex<Option<(u64, Watch)>>,
    last_id: AtomicU64,
}

impl WatchRegistry {
    fn next_id(&self) -> u64 {
        self.last_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Replaces the active watch, unless that one was asked for later than this one.
    fn activate(&self, id: u64, watch: Watch) {
        let mut active = lock(&self.active);
        if active.as_ref().is_none_or(|(active_id, _)| *active_id < id) {
            *active = Some((id, watch));
        }
    }

    /// Does nothing if a newer watch has taken over.
    fn stop(&self, id: u64) {
        lock(&self.active).take_if(|(active_id, _)| *active_id == id);
    }
}

#[tauri::command]
pub async fn watch_start(
    adapters: State<'_, AdapterRegistry>,
    watches: State<'_, WatchRegistry>,
    root: String,
    on_edits: Channel<Vec<FileEdit>>,
    keep_baseline: bool,
) -> Result<u64, String> {
    let id = watches.next_id();
    let watch = adapters
        .run_on_source(move |source| {
            let root = source.adapter.local_path(&root)?;
            let baseline = source.baselines.for_watch(keep_baseline);
            let watch = Watch::start(&root, baseline.clone(), move |edits| {
                on_edits.send(edits).is_ok()
            })?;
            source.baselines.replace(id, baseline);
            Ok(watch)
        })
        .await?;
    watches.activate(id, watch);
    Ok(id)
}

#[tauri::command]
pub async fn watch_stop(watches: State<'_, WatchRegistry>, watch_id: u64) -> Result<(), String> {
    watches.stop(watch_id);
    Ok(())
}

/// Empty once the watch has ended. Dropping the watcher also ends both threads.
type SharedWatcher = Arc<Mutex<Option<RecommendedWatcher>>>;

/// Runs until it is dropped or its callback returns false.
struct Watch {
    watcher: SharedWatcher,
}

impl Watch {
    /// `root` must be the root id of a `FilesystemAdapter`. `baseline` gets the current
    /// commit of its repo now, and that of any other repo when a file in it is first edited.
    fn start(
        root: &Path,
        baseline: Arc<Baseline>,
        on_edits: impl FnMut(Vec<FileEdit>) -> bool + Send + 'static,
    ) -> Result<Self> {
        require_folder(root)?;
        baseline.pin_repo_at(root);
        let (queue, changes) = sync_channel(MAX_QUEUED);
        let watcher = open_watcher(root, &queue)
            .map_err(|e| anyhow!("Could not watch {}: {e}", root.display()))?;
        // The watcher now has the only sender, so dropping it disconnects `changes`.
        drop(queue);

        let watcher = Arc::new(Mutex::new(Some(watcher)));
        let batch = Batch::new(root.to_path_buf());
        thread::Builder::new()
            .name("file edits".to_string())
            .spawn({
                let watcher = watcher.clone();
                move || deliver(batch, &changes, &watcher, &baseline, on_edits)
            })?;
        Ok(Self { watcher })
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        lock(&self.watcher).take();
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn open_watcher(root: &Path, queue: &SyncSender<Change>) -> notify::Result<RecommendedWatcher> {
    let open = |tells_folders_apart: bool| {
        let mut translator = Translator::new(root.to_path_buf());
        let queue = queue.clone();
        let mut watcher = RecommendedWatcher::new(
            move |event: notify::Result<Event>| {
                for change in event.iter().flat_map(|event| translator.translate(event)) {
                    // Fails only when the watch is ending.
                    let _ = queue.send(change);
                }
            },
            Config::default().with_windows_extended_information(tells_folders_apart),
        )?;
        watcher.watch(root, RecursiveMode::Recursive)?;
        Ok(watcher)
    };
    // Drives that are not NTFS can refuse the first form. With the second, a removed folder
    // is reported like a removed file.
    open(true).or_else(|_| open(false))
}

#[derive(Debug, PartialEq)]
struct Change {
    path: PathBuf,
    action: Action,
    /// Old path, if the file appeared under a new name.
    renamed_from: Option<PathBuf>,
    at: SystemTime,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Action {
    Appeared,
    Edited,
    Gone,
    /// What appeared or went at this path was a folder.
    WasFolder,
    /// A folder was made here, and may have files that no event tells about.
    #[cfg(target_os = "linux")]
    NewFolder,
}

/// Turns `notify` events into changes to files, without noise.
struct Translator {
    root: PathBuf,
    /// Old path of a rename whose new path is the next event.
    renamed_from: Option<PathBuf>,
}

impl Translator {
    fn new(root: PathBuf) -> Self {
        Self {
            root,
            renamed_from: None,
        }
    }

    fn translate(&mut self, event: &Event) -> Option<Change> {
        let path = event.paths.first()?;
        let renamed_from = self.renamed_from.take();
        let action = match event.kind {
            #[cfg(target_os = "linux")]
            EventKind::Create(CreateKind::Folder) => return self.new_folder(path),
            #[cfg(not(target_os = "linux"))]
            EventKind::Create(CreateKind::Folder) => return None,
            EventKind::Remove(RemoveKind::Folder) => Action::WasFolder,
            EventKind::Create(_) => Action::Appeared,
            EventKind::Remove(_) => Action::Gone,
            EventKind::Modify(ModifyKind::Name(mode)) => match mode {
                RenameMode::From => {
                    self.renamed_from = Some(path.clone());
                    Action::Gone
                }
                // Only the new path can tell whether a folder was renamed.
                RenameMode::To if path.is_dir() => {
                    return self.change(&renamed_from?, Action::WasFolder, None)
                }
                RenameMode::To => Action::Appeared,
                RenameMode::Any if fs::symlink_metadata(path).is_ok() => Action::Appeared,
                RenameMode::Any => Action::Gone,
                // Follows a From and a To for the same rename.
                RenameMode::Both | RenameMode::Other => return None,
            },
            EventKind::Modify(ModifyKind::Metadata(_)) => return None,
            EventKind::Modify(_) => Action::Edited,
            _ => return None,
        };
        self.change(path, action, renamed_from)
    }

    fn change(&self, path: &Path, action: Action, renamed_from: Option<PathBuf>) -> Option<Change> {
        (!is_noise(&self.root, path)).then(|| Change {
            path: path.to_path_buf(),
            action,
            renamed_from,
            at: SystemTime::now(),
        })
    }

    #[cfg(target_os = "linux")]
    fn new_folder(&self, path: &Path) -> Option<Change> {
        // Asks about a file in it, as only files can have the name of a temporary one.
        (!is_noise(&self.root, &path.join("file"))).then(|| Change {
            path: path.to_path_buf(),
            action: Action::NewFolder,
            renamed_from: None,
            at: SystemTime::now(),
        })
    }
}

/// Judges only the part below `root`, as the user may open a folder inside `.config`.
fn is_noise(root: &Path, path: &Path) -> bool {
    let Ok(inside) = path.strip_prefix(root) else {
        return true;
    };
    let ignored = |part: Component| {
        let name = part.as_os_str().to_string_lossy();
        name.starts_with('.') || IGNORED_NAMES.contains(&name.as_ref())
    };
    match inside.file_name() {
        None => true,
        Some(name) => is_temp_name(&name.to_string_lossy()) || inside.components().any(ignored),
    }
}

/// Names that editors and agents write to before renaming the file over the real one.
fn is_temp_name(name: &str) -> bool {
    let name = name.to_lowercase();
    name.contains(".tmp.")
        || [".tmp", "~", ".swp", ".crswap"]
            .iter()
            .any(|ending| name.ends_with(ending))
}

/// Collects changes into batches until the watch is dropped or `on_edits` returns false.
fn deliver(
    mut batch: Batch,
    changes: &Receiver<Change>,
    watcher: &SharedWatcher,
    baseline: &Baseline,
    mut on_edits: impl FnMut(Vec<FileEdit>) -> bool,
) {
    // Folders whose repo was looked up for this batch.
    let mut looked_up = HashSet::new();
    loop {
        let next = match batch.due() {
            None => changes.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(due) => changes.recv_timeout(due.saturating_duration_since(Instant::now())),
        };
        match next {
            Ok(change) => {
                // Not when the batch is sent, as the edit can be committed before that.
                if let Some(folder) = change.path.parent() {
                    if !looked_up.contains(folder) {
                        looked_up.insert(folder.to_path_buf());
                        baseline.pin_repo_of(&change.path);
                    }
                }
                batch.add(change);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if batch.due().is_none_or(|due| due > Instant::now()) {
            continue;
        }
        looked_up.clear();
        let edits = batch.take_edits();
        if lock(watcher).is_none() {
            return;
        }
        if !edits.is_empty() && !on_edits(edits) {
            lock(watcher).take();
            return;
        }
    }
}

/// What has happened to each file since the last batch.
struct Batch {
    root: PathBuf,
    files: HashMap<String, PendingFile>,
    /// Modified times of files reported in the last few seconds. One save causes several
    /// events, and those that miss the batch must not count as another edit.
    reported: HashMap<String, SystemTime>,
    started: Instant,
    last_change: Instant,
    changes_seen: u64,
    /// Folders to search for files. Whatever is in one was not there before.
    #[cfg(target_os = "linux")]
    new_folders: HashMap<PathBuf, NewFolder>,
    /// When a file in a new folder was reported. Its own event can still follow.
    #[cfg(target_os = "linux")]
    reported_as_new: HashMap<String, Instant>,
}

#[cfg(target_os = "linux")]
struct NewFolder {
    at: SystemTime,
    /// The files found in it get this position and the next ones.
    order: u64,
    searched: bool,
}

struct PendingFile {
    path: PathBuf,
    renamed_from: Option<PathBuf>,
    /// Whether it was there before the first change.
    existed: bool,
    /// Whether it should be there after the last change.
    exists: bool,
    /// Whether it was created, removed or renamed, and not only written to.
    replaced: bool,
    /// Whether it was already held back once because the disk said otherwise.
    held_back: bool,
    at: SystemTime,
    /// Position of the last change among all changes.
    order: u64,
}

impl Batch {
    fn new(root: PathBuf) -> Self {
        let now = Instant::now();
        Self {
            root,
            files: HashMap::new(),
            reported: HashMap::new(),
            started: now,
            last_change: now,
            changes_seen: 0,
            #[cfg(target_os = "linux")]
            new_folders: HashMap::new(),
            #[cfg(target_os = "linux")]
            reported_as_new: HashMap::new(),
        }
    }

    /// When to send the batch. None while it is empty.
    fn due(&self) -> Option<Instant> {
        #[cfg(target_os = "linux")]
        if !self.new_folders.is_empty() {
            return Some((self.last_change + QUIET).min(self.started + MAX_WAIT));
        }
        (!self.files.is_empty()).then(|| (self.last_change + QUIET).min(self.started + MAX_WAIT))
    }

    fn add(&mut self, change: Change) {
        let Change {
            path,
            action,
            renamed_from,
            at,
        } = change;
        if action == Action::WasFolder {
            self.forget_folder(path);
            return;
        }
        #[cfg(target_os = "linux")]
        if action == Action::NewFolder {
            self.add_new_folder(path, at);
            return;
        }
        #[cfg(target_os = "linux")]
        let (action, was_there) = self.correct_for_new_folder(&path, action);
        #[cfg(not(target_os = "linux"))]
        let was_there = action != Action::Appeared;

        self.last_change = Instant::now();
        if self.files.is_empty() {
            self.started = self.last_change;
        }
        self.changes_seen += 1;

        let file = self
            .files
            .entry(path_key(&path))
            .or_insert_with(|| PendingFile {
                path: path.clone(),
                renamed_from: None,
                existed: was_there,
                exists: true,
                replaced: false,
                held_back: false,
                at,
                order: 0,
            });
        if action != Action::Edited {
            file.exists = action == Action::Appeared;
            file.replaced = true;
        }
        file.path = path;
        file.renamed_from = renamed_from.or(file.renamed_from.take());
        file.held_back = false;
        file.at = at;
        file.order = self.changes_seen;

        if self.files.len() > MAX_PENDING {
            self.forget_older_half();
        }
    }

    #[cfg(target_os = "linux")]
    fn add_new_folder(&mut self, path: PathBuf, at: SystemTime) {
        self.last_change = Instant::now();
        if self.files.is_empty() && self.new_folders.is_empty() {
            self.started = self.last_change;
        }
        let folder = NewFolder {
            at,
            order: self.changes_seen + 1,
            searched: false,
        };
        self.changes_seen += MAX_PENDING as u64;
        self.new_folders.insert(path, folder);

        if self.new_folders.len() > MAX_PENDING {
            let mut orders: Vec<u64> = self.new_folders.values().map(|f| f.order).collect();
            orders.sort_unstable();
            let middle = orders[orders.len() / 2];
            self.new_folders.retain(|_, folder| folder.order >= middle);
        }
    }

    /// What really happened to a file, and whether it was there before.
    #[cfg(target_os = "linux")]
    fn correct_for_new_folder(&mut self, path: &Path, action: Action) -> (Action, bool) {
        let key = path_key(path);
        let was_reported = self.reported_as_new.remove(&key).is_some();
        if was_reported && action == Action::Appeared && !self.files.contains_key(&key) {
            // The search was faster than the event. Counts only if it was written to since.
            return (Action::Edited, true);
        }
        let is_new = self.is_in_new_folder(path) && !was_reported;
        (action, action != Action::Appeared && !is_new)
    }

    #[cfg(target_os = "linux")]
    fn is_in_new_folder(&self, path: &Path) -> bool {
        path.parent()
            .is_some_and(|folder| self.new_folders.contains_key(folder))
    }

    /// Adds the files of new folders that no event has told about. Folders in them have been
    /// reported as new themselves. Looks at a limited number of files, and leaves the other
    /// folders for the next batch. What it finds never takes the place of a reported edit.
    #[cfg(target_os = "linux")]
    fn search_new_folders(&mut self) {
        // Until then, it may not be watched yet, and a file could still be missed.
        let is_watched = |folder: &NewFolder| folder.at.elapsed().map_or(true, |age| age >= QUIET);
        let mut folders: Vec<_> = self
            .new_folders
            .iter()
            .filter(|(_, folder)| is_watched(folder))
            .map(|(path, folder)| (path.clone(), folder.at, folder.order))
            .collect();
        folders.sort_unstable_by_key(|(_, _, order)| *order);

        let mut found = Vec::new();
        let mut files_left = MAX_PENDING;
        for (folder, at, order) in folders {
            if files_left == 0 {
                break;
            }
            if let Some(folder) = self.new_folders.get_mut(&folder) {
                folder.searched = true;
            }
            let mut files = files_made_since(&self.root, &folder, at, &mut files_left);
            files.sort_unstable();
            for (position, (made, path)) in files.into_iter().enumerate() {
                let key = path_key(&path);
                if self.files.contains_key(&key) || self.reported_as_new.contains_key(&key) {
                    continue;
                }
                let file = PendingFile {
                    path,
                    renamed_from: None,
                    existed: false,
                    exists: true,
                    replaced: true,
                    held_back: false,
                    at: made,
                    order: order + position as u64,
                };
                found.push((key, file));
            }
        }
        // The newest are kept.
        let room = MAX_EDITS.saturating_sub(self.files.len());
        let extra = found.len().saturating_sub(room);
        self.files.extend(found.into_iter().skip(extra));
    }

    /// Also forgets its earlier names. A folder that was renamed and then renamed again or
    /// removed was already gone when the first rename was looked at.
    fn forget_folder(&mut self, path: PathBuf) {
        let mut next = Some(path);
        while let Some(path) = next {
            let file = self.files.remove(&path_key(&path));
            next = file.and_then(|file| file.renamed_from);
        }
    }

    fn forget_older_half(&mut self) {
        let mut orders: Vec<u64> = self.files.values().map(|file| file.order).collect();
        orders.sort_unstable();
        let middle = orders[orders.len() / 2];
        self.files.retain(|_, file| file.order >= middle);
    }

    /// Empties the batch and returns the net edits, oldest first.
    fn take_edits(&mut self) -> Vec<FileEdit> {
        #[cfg(target_os = "linux")]
        {
            self.search_new_folders();
            self.reported_as_new
                .retain(|_, reported| reported.elapsed() < EDIT_TIME_TOLERANCE);
        }
        let mut files: Vec<(String, PendingFile)> = self.files.drain().collect();
        files.sort_unstable_by_key(|(_, file)| std::cmp::Reverse(file.order));

        let now = SystemTime::now();
        self.reported
            .retain(|_, modified| is_same_moment(*modified, now));

        let mut hidden_folders = HashMap::new();
        let mut edits = Vec::new();
        for (key, mut file) in files {
            if edits.len() == MAX_EDITS {
                break;
            }
            let on_disk = fs::symlink_metadata(&file.path).ok();
            if on_disk.is_some() != file.exists && !file.held_back {
                // A change that explains the difference is most likely on its way.
                file.held_back = true;
                self.files.insert(key, file);
                continue;
            }
            if is_in_hidden_folder(&self.root, &file.path, &mut hidden_folders) {
                continue;
            }
            let modified = on_disk.as_ref().and_then(|m| m.modified().ok());
            if !file.replaced && modified.is_some() && modified.as_ref() == self.reported.get(&key)
            {
                continue;
            }
            if let Some(kind) = net_edit(&file, on_disk.as_ref()) {
                #[cfg(target_os = "linux")]
                if self.is_in_new_folder(&file.path) {
                    self.reported_as_new.insert(key.clone(), Instant::now());
                }
                if let Some(modified) = modified {
                    self.reported.insert(key, modified);
                }
                edits.push(FileEdit {
                    id: node_id(&self.root, &file.path, on_disk.as_ref()),
                    kind,
                    at: unix_millis(file.at),
                });
            }
        }
        #[cfg(target_os = "linux")]
        self.new_folders.retain(|_, folder| !folder.searched);
        self.started = Instant::now();
        self.last_change = self.started;
        edits.reverse();
        edits
    }
}

/// Files directly in a new folder that were made or moved there themselves, with the time.
/// Those that came along with an older folder were not, as on Windows. Follows no links.
#[cfg(target_os = "linux")]
fn files_made_since(
    root: &Path,
    folder: &Path,
    since: SystemTime,
    files_left: &mut usize,
) -> Vec<(SystemTime, PathBuf)> {
    use std::os::unix::fs::MetadataExt;
    // Also false for a folder that was reached through a link.
    let is_real = folder.canonicalize().is_ok_and(|real| real == folder);
    let Some(entries) = is_real.then(|| fs::read_dir(folder).ok()).flatten() else {
        return Vec::new();
    };
    let since = since - EDIT_TIME_TOLERANCE;
    entries
        .take(*files_left)
        .inspect(|_| *files_left -= 1)
        .flatten()
        .filter(|entry| !is_noise(root, &entry.path()))
        .filter_map(|entry| {
            let metadata = entry.metadata().ok().filter(|m| !m.is_dir())?;
            // Unlike the modified time, a copy or a move cannot carry this over.
            let (seconds, nanos) = (metadata.ctime(), metadata.ctime_nsec());
            let made = UNIX_EPOCH + Duration::new(seconds.try_into().ok()?, nanos as u32);
            (made >= since).then(|| (made, entry.path()))
        })
        .collect()
}

/// Windows treats names that differ only in case as the same file.
fn path_key(path: &Path) -> String {
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.into_owned()
    }
}

/// None for anything that is not an edit to a file shown in the scene.
fn net_edit(file: &PendingFile, on_disk: Option<&Metadata>) -> Option<EditKind> {
    let Some(metadata) = on_disk else {
        return file.existed.then_some(EditKind::Removed);
    };
    let is_folder = metadata.is_dir() || (metadata.is_symlink() && file.path.is_dir());
    if is_folder || has_hidden_attribute(metadata) {
        return None;
    }
    if !file.existed {
        return Some(EditKind::Created);
    }
    // Windows also reports changed attributes and permissions as edits.
    (file.replaced || was_edited_at(metadata, file.at)).then_some(EditKind::Modified)
}

fn was_edited_at(metadata: &Metadata, at: SystemTime) -> bool {
    metadata
        .modified()
        .is_ok_and(|modified| is_same_moment(modified, at))
}

fn is_same_moment(a: SystemTime, b: SystemTime) -> bool {
    let difference = a.duration_since(b).unwrap_or_else(|e| e.duration());
    difference <= EDIT_TIME_TOLERANCE
}

fn is_in_hidden_folder(root: &Path, path: &Path, known: &mut HashMap<PathBuf, bool>) -> bool {
    path.ancestors()
        .skip(1)
        .take_while(|folder| *folder != root)
        .any(|folder| {
            *known.entry(folder.to_path_buf()).or_insert_with(|| {
                fs::symlink_metadata(folder).is_ok_and(|m| has_hidden_attribute(&m))
            })
        })
}

/// The path with the names as they are on disk. An event can carry another casing.
fn node_id(root: &Path, path: &Path, on_disk: Option<&Metadata>) -> String {
    let real_path = match on_disk {
        Some(metadata) if !metadata.is_symlink() => path.canonicalize().ok(),
        // The last name is kept if the file is gone, or is a link that would be followed.
        _ => path
            .parent()
            .zip(path.file_name())
            .and_then(|(folder, name)| Some(folder.canonicalize().ok()?.join(name))),
    };
    real_path
        .map(|path| strip_verbatim(&path.to_string_lossy()))
        .filter(|id| Path::new(id).starts_with(root))
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn unix_millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::{filesystem::FilesystemAdapter, Adapter};
    use serde_json::json;
    use std::fs::File;
    use std::sync::mpsc::channel;
    use std::sync::Weak;
    use tempfile::{tempdir, TempDir};
    use EditKind::{Created, Modified, Removed};

    /// Generous, as it only delays a failing test.
    const DEADLINE: Duration = Duration::from_secs(20);
    /// Written last, to show that everything before it has been handled.
    const LAST: &str = "last.txt";

    struct Folder {
        _dir: TempDir,
        root: PathBuf,
    }

    impl Folder {
        fn new() -> Self {
            let dir = tempdir().unwrap();
            let adapter = FilesystemAdapter::new(dir.path().to_path_buf());
            let root = PathBuf::from(adapter.root().unwrap().id);
            Self { _dir: dir, root }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.root.join(name)
        }

        fn write(&self, name: &str) {
            let path = self.path(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, name).unwrap();
        }

        fn rename(&self, from: &str, to: &str) {
            fs::rename(self.path(from), self.path(to)).unwrap();
        }

        fn name_of(&self, edit: &FileEdit) -> String {
            let path = Path::new(&edit.id).strip_prefix(&self.root).unwrap();
            path.to_string_lossy().replace('\\', "/")
        }

        fn watch(&self) -> (Watch, Receiver<Vec<FileEdit>>) {
            let (sender, batches) = channel();
            let watch = Watch::start(&self.root, Arc::default(), move |edits| {
                sender.send(edits).is_ok()
            });
            (watch.unwrap(), batches)
        }

        /// Every edit reported from now until after `LAST` is written.
        fn edits_so_far(&self, batches: &Receiver<Vec<FileEdit>>) -> Vec<(String, EditKind)> {
            self.write(LAST);
            let mut edits = Vec::new();
            loop {
                for edit in batches.recv_timeout(DEADLINE).expect("no edit arrived") {
                    let name = self.name_of(&edit);
                    if name == LAST {
                        return edits;
                    }
                    edits.push((name, edit.kind));
                }
            }
        }

        /// The net edits of these changes, without a watcher.
        fn merge(&self, changes: &[(&str, Action)]) -> Vec<(String, EditKind)> {
            let mut batch = Batch::new(self.root.clone());
            for (name, action) in changes {
                batch.add(change(self.path(name), *action));
            }
            let edits = batch.take_edits();
            assert!(batch.files.is_empty());
            edits.iter().map(|e| (self.name_of(e), e.kind)).collect()
        }
    }

    fn change(path: PathBuf, action: Action) -> Change {
        let at = SystemTime::now();
        Change {
            path,
            action,
            renamed_from: None,
            at,
        }
    }

    fn edit(name: &str, kind: EditKind) -> (String, EditKind) {
        (name.to_string(), kind)
    }

    fn wait_until(what: &str, done: impl Fn() -> bool) {
        let start = Instant::now();
        while !done() {
            assert!(start.elapsed() < DEADLINE, "timed out: {what}");
            thread::sleep(Duration::from_millis(5));
        }
    }

    /// The returned pointer is dead once the thread that owns the callback has ended.
    fn watch_with_probe(folder: &Folder, keep_going: bool) -> (Watch, Weak<()>, Receiver<()>) {
        let (called, calls) = channel();
        let probe = Arc::new(());
        let weak = Arc::downgrade(&probe);
        let watch = Watch::start(&folder.root, Arc::default(), move |_| {
            let _probe = &probe;
            let _ = called.send(());
            keep_going
        });
        (watch.unwrap(), weak, calls)
    }

    #[test]
    fn json_matches_the_frontend_type() {
        let edit = FileEdit {
            id: "a".into(),
            kind: Modified,
            at: 5,
        };
        assert_eq!(
            serde_json::to_value(edit).unwrap(),
            json!({"id": "a", "kind": "modified", "at": 5})
        );
    }

    #[test]
    fn reports_create_edit_and_remove() {
        let folder = Folder::new();
        let (_watch, batches) = folder.watch();
        folder.write("sub/a.txt");
        let created = folder.edits_so_far(&batches);
        assert_eq!(created, [edit("sub/a.txt", Created)]);

        fs::write(folder.path("sub/a.txt"), "edited").unwrap();
        let edited = folder.edits_so_far(&batches);
        assert_eq!(edited, [edit("sub/a.txt", Modified)]);

        fs::remove_file(folder.path("sub/a.txt")).unwrap();
        fs::remove_dir(folder.path("sub")).unwrap();
        let removed = folder.edits_so_far(&batches);
        assert_eq!(removed, [edit("sub/a.txt", Removed)]);
    }

    #[test]
    fn atomic_saves_show_only_the_real_file() {
        let folder = Folder::new();
        folder.write("old.ts");
        let (_watch, batches) = folder.watch();
        for (temp, target) in [("old.ts.tmp.4242.17", "old.ts"), ("new.ts.tmp", "new.ts")] {
            folder.write(temp);
            folder.rename(temp, target);
        }
        assert_eq!(
            folder.edits_so_far(&batches),
            [edit("old.ts", Modified), edit("new.ts", Created)]
        );
    }

    /// Used by .NET programs. It first moves the target out of the way.
    #[cfg(windows)]
    #[test]
    fn replace_file_is_one_edit() {
        let folder = Folder::new();
        folder.write("a & b.txt");
        folder.write("a.tmp");
        let (_watch, batches) = folder.watch();
        let script = format!(
            "[IO.File]::Replace('{}', '{}', '{}')",
            folder.path("a.tmp").display(),
            folder.path("a & b.txt").display(),
            folder.path("a & b.txt~").display(),
        );
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(folder.edits_so_far(&batches), [edit("a & b.txt", Modified)]);
    }

    #[test]
    fn renames_are_a_remove_and_a_create() {
        let folder = Folder::new();
        folder.write("a.txt");
        folder.write("folder/inside.txt");
        let (_watch, batches) = folder.watch();
        folder.rename("a.txt", "b.txt");
        folder.rename("folder", "folder2");
        folder.rename("folder2", "dist");
        assert_eq!(
            folder.edits_so_far(&batches),
            [edit("a.txt", Removed), edit("b.txt", Created)]
        );
    }

    #[test]
    fn ignores_noise_but_not_in_the_root_itself() {
        let outer = Folder::new();
        let root = outer.path(".config/node_modules/app");
        fs::create_dir_all(&root).unwrap();
        let folder = Folder {
            _dir: outer._dir,
            root,
        };
        let (_watch, batches) = folder.watch();
        for name in [
            ".env",
            ".git/index",
            "node_modules/x/index.js",
            "sub/target/debug/app.d",
            "dist/a.js",
            "build/a.js",
            "__pycache__/a.pyc",
            "venv/a.py",
            "lib/site-packages/a.py",
            "AppData/Local/a.log",
            "a.tmp",
            "A.TMP",
            "a.ts.tmp.12.34",
            "a.txt~",
            "a.swp",
            "a.crswap",
            "4913",
        ] {
            folder.write(name);
        }
        folder.write("targets/builder.rs");
        assert_eq!(
            folder.edits_so_far(&batches),
            [edit("targets/builder.rs", Created)]
        );
    }

    #[cfg(windows)]
    #[test]
    fn ignores_hidden_files_and_folders() {
        let folder = Folder::new();
        for name in ["hidden/a.txt", "hidden.txt", "system.txt"] {
            folder.write(name);
        }
        for (flag, name) in [("+h", "hidden"), ("+h", "hidden.txt"), ("+s", "system.txt")] {
            let status = std::process::Command::new("attrib")
                .arg(flag)
                .arg(folder.path(name))
                .status();
            assert!(status.unwrap().success());
        }
        let changed = ["hidden/a.txt", "hidden.txt", "system.txt"];
        assert_eq!(folder.merge(&changed.map(|n| (n, Action::Edited))), []);
    }

    #[test]
    fn merges_to_the_net_result() {
        use Action::{Appeared, Edited, Gone, WasFolder};
        let folder = Folder::new();
        folder.write("here");
        folder.write("folder/x");
        type Case = (
            &'static [(&'static str, Action)],
            &'static [(&'static str, EditKind)],
        );
        let cases: [Case; 10] = [
            (
                &[("here", Appeared), ("here", Edited)],
                &[("here", Created)],
            ),
            (&[("here", Edited), ("here", Edited)], &[("here", Modified)]),
            (&[("here", Gone), ("here", Appeared)], &[("here", Modified)]),
            (
                &[("here", Appeared), ("here", Gone), ("here", Appeared)],
                &[("here", Created)],
            ),
            (&[("lost", Appeared), ("lost", Gone)], &[]),
            (&[("lost", Edited), ("lost", Gone)], &[("lost", Removed)]),
            (
                &[("lost", Gone), ("lost", Appeared), ("lost", Gone)],
                &[("lost", Removed)],
            ),
            (&[("lost", Gone), ("lost", WasFolder)], &[]),
            (&[("folder", Edited)], &[]),
            // Ordered by last change.
            (
                &[("here", Edited), ("lost", Gone), ("here", Edited)],
                &[("lost", Removed), ("here", Modified)],
            ),
        ];
        for (changes, expected) in cases {
            let expected: Vec<_> = expected.iter().map(|(n, k)| edit(n, *k)).collect();
            assert_eq!(folder.merge(changes), expected, "{changes:?}");
        }
    }

    #[test]
    fn a_folder_renamed_twice_is_not_a_file() {
        let folder = Folder::new();
        let mut batch = Batch::new(folder.root.clone());
        batch.add(change(folder.path("one"), Action::Gone));
        batch.add(Change {
            renamed_from: Some(folder.path("one")),
            ..change(folder.path("two"), Action::Appeared)
        });
        batch.add(change(folder.path("two"), Action::Gone));
        batch.add(change(folder.path("two"), Action::WasFolder));
        assert!(batch.files.is_empty());
    }

    /// As when a batch is sent halfway through a save.
    #[test]
    fn waits_once_when_the_disk_is_ahead_of_the_events() {
        let folder = Folder::new();
        folder.write("a.txt");
        let mut batch = Batch::new(folder.root.clone());
        batch.add(change(folder.path("a.txt"), Action::Gone));
        assert_eq!(batch.take_edits(), []);
        batch.add(change(folder.path("a.txt"), Action::Appeared));
        assert_eq!(batch.take_edits()[0].kind, Modified);

        // If no event follows, the disk is right.
        batch.add(change(folder.path("missing"), Action::Edited));
        assert_eq!(batch.take_edits(), []);
        assert_eq!(batch.take_edits()[0].kind, Removed);
        assert_eq!(batch.due(), None);
    }

    #[test]
    fn late_events_of_a_reported_save_are_not_another_edit() {
        let folder = Folder::new();
        folder.write("a.txt");
        let mut batch = Batch::new(folder.root.clone());
        let mut report = |action| {
            batch.add(change(folder.path("a.txt"), action));
            batch.take_edits().first().map(|edit| edit.kind)
        };
        assert_eq!(report(Action::Appeared), Some(Created));
        assert_eq!(report(Action::Edited), None);

        let file = File::options().write(true).open(folder.path("a.txt"));
        let next_save = SystemTime::now() + Duration::from_millis(50);
        file.unwrap().set_modified(next_save).unwrap();
        assert_eq!(report(Action::Edited), Some(Modified));
        assert_eq!(report(Action::Edited), None);
    }

    #[test]
    fn an_old_modified_time_means_no_edit() {
        let folder = Folder::new();
        folder.write("a.txt");
        let file = File::options()
            .write(true)
            .open(folder.path("a.txt"))
            .unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(60))
            .unwrap();
        drop(file);
        assert_eq!(folder.merge(&[("a.txt", Action::Edited)]), []);
        // Replaced by an older version, as `git checkout` or `mv` can do.
        assert_eq!(
            folder.merge(&[("a.txt", Action::Gone), ("a.txt", Action::Appeared)]),
            [edit("a.txt", Modified)]
        );
    }

    #[test]
    fn a_batch_keeps_the_newest_edits_oldest_first() {
        let folder = Folder::new();
        let names: Vec<String> = (0..MAX_EDITS + 50).map(|i| format!("{i:03}")).collect();
        let changes: Vec<_> = names
            .iter()
            .inspect(|name| folder.write(name))
            .map(|name| (name.as_str(), Action::Appeared))
            .collect();
        let expected: Vec<_> = names[50..].iter().map(|n| edit(n, Created)).collect();
        assert_eq!(folder.merge(&changes), expected);
    }

    #[test]
    fn a_batch_does_not_grow_without_limit() {
        let mut batch = Batch::new(PathBuf::from("root"));
        for i in 0..MAX_PENDING * 5 {
            batch.add(change(format!("root/{i}").into(), Action::Gone));
            assert!(batch.files.len() <= MAX_PENDING);
        }
        let newest = format!("root/{}", MAX_PENDING * 5 - 1);
        assert!(batch.files.contains_key(&path_key(Path::new(&newest))));
    }

    #[test]
    fn a_flood_arrives_in_capped_batches() {
        let folder = Folder::new();
        let (_watch, batches) = folder.watch();
        for i in 0..3000 {
            fs::write(folder.path(&format!("{i}.txt")), "").unwrap();
        }
        folder.write(LAST);
        loop {
            let batch = batches.recv_timeout(DEADLINE).expect("no edit arrived");
            assert!(batch.len() <= MAX_EDITS);
            if batch.iter().any(|edit| folder.name_of(edit) == LAST) {
                break;
            }
        }
    }

    #[test]
    fn ids_equal_those_of_the_filesystem_adapter() {
        let folder = Folder::new();
        fs::create_dir(folder.path("Sub Folder")).unwrap();
        fs::write(folder.path("Sub Folder/Añ & b.TXT"), "").unwrap();
        let (_watch, batches) = folder.watch();
        // Another casing opens the same file on Windows.
        let name = if cfg!(windows) {
            "sub folder/añ & B.txt"
        } else {
            "Sub Folder/Añ & b.TXT"
        };
        fs::write(folder.path(name), "edited").unwrap();
        let edits = batches.recv_timeout(DEADLINE).unwrap();

        let adapter = FilesystemAdapter::new(folder.root.clone());
        let sub = &adapter
            .list_children(&adapter.root().unwrap().id)
            .unwrap()
            .nodes[0];
        let file = &adapter.list_children(&sub.id).unwrap().nodes[0];
        assert_eq!(edits[0].id, file.id);

        // Also when the event itself has another casing.
        let mut batch = Batch::new(folder.root.clone());
        batch.add(change(folder.path(name), Action::Edited));
        assert_eq!(batch.take_edits()[0].id, file.id);
    }

    /// The commits come as soon as the watcher can know about the edits.
    #[test]
    fn edits_are_compared_with_the_commit_before_them() {
        use crate::diff::{
            tests::{commit_all, count_of, init},
            Comparer,
        };
        let folder = Folder::new();
        folder.write("a.txt");
        let repo = init(&folder.root);
        commit_all(&repo);
        // Known only once a file in it is edited.
        folder.write("nested/b.txt");
        let nested = init(&folder.path("nested"));
        commit_all(&nested);

        let baseline = Arc::new(Baseline::default());
        let (sender, batches) = channel();
        let _watch = Watch::start(&folder.root, baseline.clone(), move |edits| {
            sender.send(edits).is_ok()
        });
        fs::write(folder.path("a.txt"), "edited").unwrap();
        fs::write(folder.path("nested/b.txt"), "edited").unwrap();
        // Less than it takes to send a batch.
        thread::sleep(QUIET / 2);
        assert!(batches.try_recv().is_err());
        commit_all(&nested);
        folder.edits_so_far(&batches);

        let adapter = FilesystemAdapter::new(folder.root.clone());
        let mut comparer = Comparer::new(&adapter, &baseline);
        for name in ["a.txt", "nested/b.txt"] {
            let diff = comparer.compare(&folder.path(name).to_string_lossy(), 10);
            assert_eq!(count_of(&diff.unwrap()), Some((1, 1)), "{name}");
        }
    }

    #[test]
    fn a_late_stop_does_not_end_a_newer_watch() {
        let folder = Folder::new();
        let watches = WatchRegistry::default();
        let (first, second, third) = (watches.next_id(), watches.next_id(), watches.next_id());

        let (watch, first_thread, _) = watch_with_probe(&folder, true);
        watches.activate(first, watch);
        let (watch, batches) = folder.watch();
        watches.activate(third, watch);
        wait_until("replacing ends the old watch", || {
            first_thread.upgrade().is_none()
        });

        // Asked for before the third, but slower to open.
        let (watch, second_thread, _) = watch_with_probe(&folder, true);
        watches.activate(second, watch);
        wait_until("a late start is dropped", || {
            second_thread.upgrade().is_none()
        });

        watches.stop(first);
        watches.stop(second);
        folder.write("a.txt");
        assert_eq!(folder.edits_so_far(&batches), [edit("a.txt", Created)]);

        watches.stop(third);
        assert!(lock(&watches.active).is_none());
        let start = Instant::now();
        while batches.recv_timeout(DEADLINE).is_ok() {}
        assert!(start.elapsed() < DEADLINE, "the thread did not end");
    }

    #[test]
    fn a_closed_channel_ends_the_watch() {
        let folder = Folder::new();
        let (watch, thread, calls) = watch_with_probe(&folder, false);
        folder.write("a.txt");
        wait_until("the thread ends", || thread.upgrade().is_none());
        assert!(lock(&watch.watcher).is_none());
        assert_eq!(calls.iter().count(), 1);
    }

    #[test]
    fn a_missing_folder_or_a_file_cannot_be_watched() {
        let folder = Folder::new();
        folder.write("a.txt");
        for (name, message) in [("missing", "Not found: "), ("a.txt", "Not a folder: ")] {
            let error = Watch::start(&folder.path(name), Arc::default(), |_| true)
                .err()
                .unwrap();
            assert!(error.to_string().starts_with(message), "{error}");
        }
    }

    /// About what a coding agent does in two seconds.
    #[test]
    fn an_agent_session_is_reported_edit_by_edit() {
        let folder = Folder::new();
        for i in 0..12 {
            folder.write(&format!("src/old{i}.ts"));
        }
        let (_watch, batches) = folder.watch();
        let mut expected = Vec::new();
        for i in 0..20 {
            expected.push(match i {
                0..6 => {
                    fs::write(folder.path(&format!("src/old{i}.ts")), "edited").unwrap();
                    edit(&format!("src/old{i}.ts"), Modified)
                }
                6..11 => {
                    let (temp, target) = (
                        format!("src/old{i}.ts.tmp.99.{i}"),
                        format!("src/old{i}.ts"),
                    );
                    folder.write(&temp);
                    folder.rename(&temp, &target);
                    edit(&target, Modified)
                }
                11 => {
                    fs::remove_file(folder.path("src/old11.ts")).unwrap();
                    edit("src/old11.ts", Removed)
                }
                _ => {
                    folder.write(&format!("src/new/{i}.ts"));
                    edit(&format!("src/new/{i}.ts"), Created)
                }
            });
            folder.write("node_modules/.cache/noise.json");
            thread::sleep(Duration::from_millis(100));
        }
        let mut edits = folder.edits_so_far(&batches);
        println!("{} edits made, {} reported", expected.len(), edits.len());
        // A batch can end between creating a file and writing to it, which gives two edits.
        let mut seen = std::collections::HashSet::new();
        edits.retain(|(name, _)| seen.insert(name.clone()));
        assert_eq!(edits, expected);
    }

    /// Linux starts to watch a new folder only after it was made.
    #[cfg(target_os = "linux")]
    mod new_folders {
        use super::*;
        use std::os::unix::fs::symlink;
        use Action::{Appeared, Edited, Gone, NewFolder};

        /// A batch that was told about these folders, `age` ago.
        fn batch_with(folder: &Folder, names: &[&str], age: Duration) -> Batch {
            let mut batch = Batch::new(folder.root.clone());
            for name in names {
                let mut change = change(folder.path(name), NewFolder);
                change.at -= age;
                batch.add(change);
            }
            batch
        }

        fn take(folder: &Folder, batch: &mut Batch) -> Vec<(String, EditKind)> {
            let edits = batch.take_edits();
            edits.iter().map(|e| (folder.name_of(e), e.kind)).collect()
        }

        #[test]
        fn files_written_right_after_the_folder_are_reported_once() {
            let folder = Folder::new();
            let (_watch, batches) = folder.watch();
            let mut expected = Vec::new();
            for i in 0..40 {
                for name in ["a.txt", "b.txt"] {
                    folder.write(&format!("new{i}/{name}"));
                    expected.push(edit(&format!("new{i}/{name}"), Created));
                }
                // Now and then in the middle of a batch.
                thread::sleep(Duration::from_millis(i % 7 * 5));
            }
            // The newest folders are searched with the next batch, which can come after `LAST`.
            thread::sleep(MAX_WAIT + QUIET);
            let mut edits = folder.edits_so_far(&batches);
            edits.sort_by_key(|(name, _)| name.clone());
            expected.sort_by_key(|(name, _)| name.clone());
            assert_eq!(edits, expected);
        }

        #[test]
        fn files_in_several_nested_new_folders_are_reported_once() {
            let folder = Folder::new();
            let (_watch, batches) = folder.watch();
            let mut expected = Vec::new();
            for i in 0..10 {
                for name in [
                    "one/two/three/a.txt",
                    "one/b.txt",
                    "one/two/c.txt",
                    "x/y/d.txt",
                ] {
                    folder.write(&format!("new{i}/{name}"));
                    expected.push(edit(&format!("new{i}/{name}"), Created));
                }
                folder.write(&format!("new{i}/node_modules/app/index.js"));
                folder.write(&format!("new{i}/.git/config"));
                folder.write(&format!("new{i}/a.txt.tmp"));
            }
            // The newest folders are searched with the next batch, which can come after `LAST`.
            thread::sleep(MAX_WAIT + QUIET);
            let mut edits = folder.edits_so_far(&batches);
            edits.sort_by_key(|(name, _)| name.clone());
            expected.sort_by_key(|(name, _)| name.clone());
            assert_eq!(edits, expected);
        }

        #[test]
        fn a_folder_moved_in_is_not_an_edit() {
            let (folder, outside) = (Folder::new(), Folder::new());
            outside.write("old/sub/a.txt");
            let (_watch, batches) = folder.watch();
            fs::rename(outside.path("old"), folder.path("old")).unwrap();
            assert_eq!(folder.edits_so_far(&batches), []);
        }

        /// As when an old folder is moved into a new one before that is watched.
        #[test]
        fn only_files_made_since_are_new() {
            let folder = Folder::new();
            folder.write("new/a.txt");
            // An old modified time, as `cp -p` gives a copy.
            let file = File::options().write(true).open(folder.path("new/a.txt"));
            let old = SystemTime::now() - Duration::from_secs(60);
            file.unwrap().set_modified(old).unwrap();
            let mut batch = batch_with(&folder, &["new"], QUIET);
            assert_eq!(take(&folder, &mut batch), [edit("new/a.txt", Created)]);

            let mut batch = Batch::new(folder.root.clone());
            let mut later = change(folder.path("new"), NewFolder);
            later.at += EDIT_TIME_TOLERANCE * 2;
            batch.add(later);
            assert_eq!(batch.take_edits(), []);
        }

        #[test]
        fn links_are_not_followed() {
            let (folder, outside) = (Folder::new(), Folder::new());
            outside.write("sub/secret.txt");
            fs::create_dir(folder.path("new")).unwrap();
            symlink(&outside.root, folder.path("new/link")).unwrap();
            let names = ["new", "new/link", "new/link/sub"];
            let mut batch = batch_with(&folder, &names, QUIET);
            assert_eq!(batch.take_edits(), []);
        }

        #[test]
        fn a_file_found_and_reported_by_an_event_is_one_edit() {
            let folder = Folder::new();
            folder.write("new/a.txt");
            // It was made before the folder was watched, and written to after.
            let mut batch = batch_with(&folder, &["new"], QUIET);
            batch.add(change(folder.path("new/a.txt"), Edited));
            assert_eq!(take(&folder, &mut batch), [edit("new/a.txt", Created)]);

            // The event comes after the search.
            batch.add(change(folder.path("new/a.txt"), Appeared));
            assert_eq!(batch.take_edits(), []);

            // The search comes after the batch with the event, as the folder is too new.
            let mut batch = batch_with(&folder, &["new"], Duration::ZERO);
            batch.add(change(folder.path("new/a.txt"), Appeared));
            assert_eq!(take(&folder, &mut batch), [edit("new/a.txt", Created)]);
            assert!(batch.due().is_some());
            thread::sleep(QUIET);
            assert_eq!(batch.take_edits(), []);
            assert_eq!(batch.due(), None);

            // Made and deleted again before anyone saw it.
            let mut batch = batch_with(&folder, &["new"], QUIET);
            fs::remove_file(folder.path("new/a.txt")).unwrap();
            batch.add(change(folder.path("new/a.txt"), Gone));
            assert_eq!(batch.take_edits(), []);
        }

        #[test]
        fn found_files_keep_their_place_among_other_edits() {
            let folder = Folder::new();
            for name in ["before", "new/a.txt", "after"] {
                folder.write(name);
            }
            let mut batch = Batch::new(folder.root.clone());
            batch.add(change(folder.path("before"), Appeared));
            let mut new = change(folder.path("new"), NewFolder);
            new.at -= QUIET;
            batch.add(new);
            batch.add(change(folder.path("after"), Appeared));
            let expected = ["before", "new/a.txt", "after"].map(|name| edit(name, Created));
            assert_eq!(take(&folder, &mut batch), expected);
        }

        #[test]
        fn huge_folders_are_searched_in_part() {
            let folder = Folder::new();
            for i in 0..MAX_PENDING * 3 {
                fs::create_dir_all(folder.path("huge")).unwrap();
                fs::write(folder.path(&format!("huge/{i}")), "").unwrap();
            }
            folder.write("small/a.txt");
            // The folders can be announced after an edit that was made later.
            folder.write("edited.txt");
            let mut batch = Batch::new(folder.root.clone());
            batch.add(change(folder.path("edited.txt"), Appeared));
            for name in ["huge", "small"] {
                let mut new = change(folder.path(name), NewFolder);
                new.at -= QUIET;
                batch.add(new);
            }
            let edits = take(&folder, &mut batch);
            assert_eq!(edits.len(), MAX_EDITS);
            assert_eq!(edits[0], edit("edited.txt", Created));
            // The next batch goes on with the other folder.
            assert_eq!(take(&folder, &mut batch), [edit("small/a.txt", Created)]);
            assert_eq!(batch.due(), None);

            for i in 0..MAX_PENDING * 3 {
                batch.add(change(folder.path(&format!("{i}")), NewFolder));
                assert!(batch.new_folders.len() <= MAX_PENDING);
            }
        }

        #[test]
        fn a_flood_of_new_folders_does_not_stall() {
            let folder = Folder::new();
            let (_watch, batches) = folder.watch();
            for i in 0..3000 {
                folder.write(&format!("{}/{i}/a.txt", i % 50));
            }
            folder.write(LAST);
            let start = Instant::now();
            loop {
                let batch = batches.recv_timeout(DEADLINE).expect("no edit arrived");
                assert!(batch.len() <= MAX_EDITS);
                if batch.iter().any(|edit| folder.name_of(edit) == LAST) {
                    break;
                }
            }
            println!("caught up after {:?}", start.elapsed());
            assert!(start.elapsed() < DEADLINE);
        }
    }
}
