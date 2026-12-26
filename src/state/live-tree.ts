/**
 * Keeps folders already read in step with the disk while files change underneath.
 *
 * Edits mark folders as stale; one refresh lists each stale folder once, however many
 * edits arrived. The search index is updated at once. Levels on screen wait until no
 * transition is running, and are then changed in place.
 */
import { adapter } from '../adapters';
import type { FileEdit } from '../adapters/adapter';
import { delay } from '../animation/tween-manager';
import { closeTo, refreshLevel } from '../animation/transitions';
import { isLayoutRunning, placeInGaps } from '../layout/layout-runner';
import { isInside, parentPath } from './paths';
import { levelOf, updateLevel } from './search-index';
import { capNodes, useAtlasStore } from './store';
import type { Breadcrumb, Level } from './store';

/** Edits closer together than this share one refresh. */
const MERGE_MS = 300;
const POLL_MS = 60;

const stale = new Set<string>();
let timer = 0;
let refreshing = false;
/** Bumped when a different tree is opened, which ends any refresh of the old one. */
let run = 0;

export function resetLiveTree(): void {
  run++;
  stale.clear();
  clearTimeout(timer);
  timer = 0;
}

/** Folders whose listing changed because of an edit. Folders never read need no update. */
function foldersTouchedBy(edit: FileEdit): string[] {
  const folder = parentPath(edit.id);
  if (levelOf(folder)) {
    // Creating and deleting also changes the item count shown one level up.
    return edit.kind === 'modified' ? [folder] : [folder, parentPath(folder)];
  }
  // The folder is unknown. If it, or one above it, is new, the first known folder on the
  // way up is missing it.
  let child = folder;
  for (let up = parentPath(child); up !== child; child = up, up = parentPath(up)) {
    const level = levelOf(up);
    if (!level) continue;
    const listed = level.nodes.some((n) => n.id === child);
    return listed && edit.kind !== 'removed' ? [] : [up];
  }
  return [];
}

export function applyEdits(edits: FileEdit[]): void {
  for (const edit of edits) {
    for (const folder of foldersTouchedBy(edit)) stale.add(folder);
  }
  schedule();
}

function schedule(): void {
  if (stale.size === 0 || timer !== 0 || refreshing) return;
  timer = window.setTimeout(() => {
    timer = 0;
    void refreshStale();
  }, MERGE_MS);
}

async function refreshStale(): Promise<void> {
  refreshing = true;
  const current = run;
  const folders = [...stale];
  stale.clear();
  for (const id of folders) {
    if (current !== run) break;
    await refreshFolder(id, () => current === run);
  }
  refreshing = false;
  schedule();
}

async function refreshFolder(id: string, isCurrent: () => boolean): Promise<void> {
  const known = levelOf(id);
  if (!known) return;
  let level: Level;
  try {
    level = { root: known.root, ...(await adapter.listChildren(id)) };
  } catch {
    if (isCurrent()) await handleUnreadable(id, isCurrent);
    return;
  }
  if (!isCurrent()) return;
  updateLevel(level);
  if (!isOnScreen(id)) return;

  await untilStill();
  if (!isCurrent()) return;
  const { currentRoot } = useAtlasStore.getState();
  if (currentRoot?.id === id) {
    // Interrupted by the user moving on: try again once they have arrived.
    if (!(await refreshLevel(level)) && isCurrent()) stale.add(id);
  } else {
    updateBreadcrumb(level);
  }
}

/** The open folder or one of its ancestors. */
function isOnScreen(id: string): boolean {
  const { currentRoot, breadcrumbs } = useAtlasStore.getState();
  return currentRoot?.id === id || breadcrumbs.some((c) => c.root.id === id);
}

/** Wait for transitions to end and for a fresh level to settle. */
async function untilStill(): Promise<void> {
  while (useAtlasStore.getState().phase !== 'idle' || isLayoutRunning()) await delay(POLL_MS);
}

/** A folder above the open one changed. Going back up must show it as it is now. */
function updateBreadcrumb(level: Level): Breadcrumb | null {
  const store = useAtlasStore.getState();
  const index = store.breadcrumbs.findIndex((c) => c.root.id === level.root.id);
  if (index < 0) return null;
  const { positions, orientation } = store.breadcrumbs[index];
  const shown = new Set(capNodes(level).map((n) => n.id));
  const kept = new Map([...positions].filter(([id]) => shown.has(id) || id === level.root.id));
  placeInGaps(
    kept,
    [...shown].filter((id) => !kept.has(id))
  );
  const crumb = { ...level, positions: kept, orientation };
  store.setBreadcrumbs(store.breadcrumbs.map((c, i) => (i === index ? crumb : c)));
  return crumb;
}

/** A folder that can't be listed was deleted, or lost its permissions. Its parent knows. */
async function handleUnreadable(id: string, isCurrent: () => boolean): Promise<void> {
  const { currentRoot } = useAtlasStore.getState();
  if (currentRoot && (currentRoot.id === id || isInside(currentRoot.id, id))) {
    await leaveDeletedFolder(isCurrent);
  } else if (levelOf(parentPath(id)) && parentPath(id) !== id) {
    stale.add(parentPath(id));
  }
}

/** Go up from an open folder that no longer exists to the nearest one that does. */
async function leaveDeletedFolder(isCurrent: () => boolean): Promise<void> {
  await untilStill();
  if (!isCurrent()) return;
  const { currentRoot, breadcrumbs } = useAtlasStore.getState();
  if (!currentRoot) return;

  for (let i = breadcrumbs.length - 1; i >= 0; i--) {
    const { root } = breadcrumbs[i];
    const lost = breadcrumbs[i + 1]?.root ?? currentRoot;
    let level: Level;
    try {
      level = { root, ...(await adapter.listChildren(root.id)) };
    } catch {
      continue;
    }
    // Still listed, so it exists and only refuses to be read. Leave the view alone.
    if (!isCurrent() || level.nodes.some((n) => n.id === lost.id)) return;
    updateLevel(level);
    await untilStill();
    // The user may have left in the meantime.
    if (!isCurrent() || useAtlasStore.getState().currentRoot?.id !== currentRoot.id) return;
    updateBreadcrumb(level);
    await closeTo(i);
    useAtlasStore.getState().notify(`${lost.label} was deleted. This is ${root.label}.`);
    return;
  }

  // Nothing above it to go to. One retry, in case a sync tool was only replacing it.
  await delay(1000);
  const top = breadcrumbs[0]?.root ?? currentRoot;
  const gone = await adapter.listChildren(top.id).then(
    () => false,
    () => true
  );
  if (gone && isCurrent()) {
    useAtlasStore.getState().setStatus('error', `${top.label} was deleted or can't be read.`);
  }
}
