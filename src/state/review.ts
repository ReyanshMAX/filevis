/**
 * Going to an edited file, and through all of them in a review.
 *
 * The panel and the scene show the same file. The panel changes at once. The scene follows
 * as fast as it can, and skips files that were passed in the meantime.
 */
import { create } from 'zustand';
import { adapter } from '../adapters';
import { delay } from '../animation/tween-manager';
import { isChanged, startOver, stopFollowing, useActivity } from './activity';
import type { RecentEdit } from './activity';
import { focusNode, travelTo, untilFree } from './navigation';
import { baseName, parentPath } from './paths';
import { levelOf, nodeOf, reachFolder } from './search-index';
import { useAtlasStore } from './store';
import type { Node } from './types';
import { unlisted } from './types';

interface ReviewState {
  /**
   * In the order they are shown. Files edited later are added at the end. Kept when the panel
   * is closed halfway, so the review can go on from there. Empty: no review.
   */
  files: string[];
  index: number;
  /** The panel shows the file at `index`. */
  open: boolean;
  /** Files looked at in a review, with the `seq` of their last edit at that time. */
  seen: ReadonlyMap<string, number>;
}

const NO_REVIEW: ReviewState = { files: [], index: 0, open: false, seen: new Map() };
/** A new file needs a moment to show up in its folder. */
const APPEAR_MS = 2500;
/** A folder that takes longer to read, such as one on a lost drive, is not waited for. */
const READ_MS = 5000;
/** Next becomes Done at the last file. Pressing it fast should not run past the end. */
const FINISH_MS = 600;

export const useReview = create<ReviewState>(() => NO_REVIEW);

/** The file under review, while a review is open. */
export function reviewed(s: ReviewState): string | null {
  return s.open ? (s.files[s.index] ?? null) : null;
}

/** It was looked at, and has not been edited since. */
export function isSeen(seen: ReviewState['seen'], edit: RecentEdit): boolean {
  return (seen.get(edit.id) ?? -1) >= edit.seq;
}

const current = () => reviewed(useReview.getState());

/** Folder by folder from the top, by name in each. A folder's own files come before its folders. */
function byPlace(a: string, b: string): number {
  const [x, y] = [a, b].map((id) => parentPath(id).split(/[/\\]/));
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = compareNames(x[i], y[i]);
    if (order !== 0) return order;
  }
  return x.length - y.length || compareNames(baseName(a), baseName(b));
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true }) || (a < b ? -1 : Number(a > b));
}

/** Changed files not looked at yet, in the order they are read. */
function toReview(): string[] {
  const { edits, counts } = useActivity.getState();
  const { seen } = useReview.getState();
  return edits
    .filter((e) => isChanged(e, counts.get(e.id)) && !isSeen(seen, e))
    .map((e) => e.id)
    .sort(byPlace);
}

/** Start with everything not looked at yet, or go on with a review that was closed halfway. */
export function startReview(): void {
  const { files, index } = useReview.getState();
  if (files.length > 0) {
    reviewAt(index);
    return;
  }
  const next = toReview();
  if (next.length === 0) return;
  useReview.setState({ files: next });
  reviewAt(0);
}

let steppedAt = -Infinity;

function reviewAt(index: number): void {
  steppedAt = performance.now();
  stopFollowing();
  useReview.setState({ index, open: true });
  markSeen();
  void goTo(useReview.getState().files[index]);
}

function markSeen(): void {
  const file = current();
  if (!file) return;
  const { seen } = useReview.getState();
  const seq = lastEdit(file)?.seq ?? 0;
  if (seen.get(file) !== seq) useReview.setState({ seen: new Map(seen).set(file, seq) });
}

export function stepReview(by: 1 | -1): void {
  const { files, index, open } = useReview.getState();
  const next = index + by;
  if (!open || next < 0) return;
  if (next < files.length) reviewAt(next);
  else if (performance.now() - steppedAt > FINISH_MS) {
    useReview.setState({ files: [] });
    closeFile();
  }
}

/** Stop moving, and close the review. It can go on later, unless all of it was seen. */
function leaveReview(): void {
  wanted = null;
  const { files, seen, open } = useReview.getState();
  if (!open) return;
  const isDone = files.every((id) => seen.has(id));
  useReview.setState(isDone ? { files: [], index: 0, open: false } : { open: false });
}

/** Open a file of the list. A review that has it goes on from there. */
export function showFile(id: string): void {
  const { files, open } = useReview.getState();
  const index = open ? files.indexOf(id) : -1;
  if (index >= 0) {
    reviewAt(index);
    return;
  }
  stopFollowing();
  leaveReview();
  void goTo(id);
}

/** Clear the list between two tasks. Its files are closed with it. */
export function forgetEdits(): void {
  const { detailNode } = useAtlasStore.getState();
  if (current() || (detailNode && lastEdit(detailNode.id))) closeFile();
  startOver();
}

export function closeFile(): void {
  leaveReview();
  const store = useAtlasStore.getState();
  store.setDetail(null);
  store.setSelected(null);
}

let wanted: string | null = null;
let moving: string | null = null;

/** One move at a time. Asking again while one runs only changes where it goes next. */
async function goTo(id: string): Promise<void> {
  wanted = id;
  if (moving) return;
  try {
    while (wanted) {
      moving = wanted;
      await move(moving, () => wanted === moving);
      if (wanted === moving) wanted = null;
    }
  } finally {
    moving = null;
  }
}

/** Read the folders on the way to a file, but give up when it takes too long. */
async function reach(folder: string, still: () => boolean): Promise<void> {
  const since = performance.now();
  let isDone = false;
  const reading = reachFolder(folder).then(() => {
    isDone = true;
  });
  while (!isDone && still() && performance.now() - since < READ_MS) {
    await Promise.race([reading, delay(50)]);
  }
}

async function move(id: string, still: () => boolean): Promise<void> {
  const folder = parentPath(id);
  await reach(folder, still);
  while (still() && levelOf(folder) && !nodeOf(id) && mayAppear(id)) {
    await delay(100);
    await reach(folder, still);
  }
  // Follow may be in the middle of a move, or a folder may be opening.
  if (!(await untilFree(still)) || !still()) return;

  const store = useAtlasStore.getState();
  const node = nodeOf(id);
  if (node) {
    await focusNode(node);
    // Closed while the folder was opening.
    if (wanted === null && useAtlasStore.getState().detailNode?.id === id) closeFile();
    return;
  }

  if (adapter.kind === 'sample') {
    // Nothing to show for a deleted file, but the folder it was in may be there.
    const place = nodeOf(folder);
    if (!place) store.notify(`Can't find the folder of ${baseName(id)} any more.`);
    else if (place.id !== store.currentRoot?.id) await focusNode(place);
    if (place && lastEdit(id)?.kind === 'removed') store.notify(`${baseName(id)} was deleted.`);
    return;
  }

  // Go to its folder, or to the nearest one above that still exists.
  let inside = id;
  while (!levelOf(parentPath(inside)) && parentPath(inside) !== inside) inside = parentPath(inside);
  if (store.currentRoot?.id !== parentPath(inside)) await travelTo(inside, { still, cut: true });
  if (!still()) return;
  if (inside !== id && lastEdit(id)?.kind !== 'removed') {
    store.notify(`Can't open ${baseName(folder)}.`);
  }
  store.setSelected(null);
  store.setDetail(unlistedFile(id));
}

export function lastEdit(id: string): RecentEdit | undefined {
  return useActivity.getState().edits.find((e) => e.id === id);
}

function mayAppear(id: string): boolean {
  const edit = lastEdit(id);
  return edit !== undefined && edit.kind !== 'removed' && Date.now() - edit.at < APPEAR_MS;
}

/** Stands in for a file that is not in the tree, or not reached yet. */
export function unlistedFile(id: string): Node {
  return unlisted({
    id,
    parent_id: parentPath(id),
    node_type: 'file',
    label: baseName(id),
    metadata: {},
  });
}

/** Files edited after the review began go at the end, so the position never jumps. */
function addLaterFiles(): void {
  const { files } = useReview.getState();
  const known = new Set(files);
  const later = toReview().filter((id) => !known.has(id));
  if (later.length > 0) useReview.setState({ files: [...files, ...later] });
}

/** Closes the review once something else is opened, and keeps it up to date. */
export function watchReview(): () => void {
  const stopStore = useAtlasStore.subscribe((s, before) => {
    if (s.detailNode === before.detailNode) return;
    const file = current();
    if (s.detailNode) {
      const { id } = s.detailNode;
      // The same file with a new size or date is not another file.
      if (id !== before.detailNode?.id && id !== file && id !== moving) leaveReview();
      return;
    }
    const left = before.currentRoot;
    if (left && s.currentRoot !== left) {
      // Opening the folder of the next file closes the panel for a moment.
      if (moving) return;
      // The folder was deleted with the file in it. What was in the file can still be read.
      const shown = file ?? before.detailNode?.id;
      if (shown && !nodeOf(left.id) && lastEdit(shown)) {
        void goTo(shown);
        return;
      }
    }
    leaveReview();
  });
  const stopActivity = useActivity.subscribe((s, before) => {
    if (s.edits.length === 0 && before.edits.length > 0) {
      leaveReview();
      useReview.setState(NO_REVIEW);
      return;
    }
    if (s.following && !before.following) leaveReview();
    if (s.edits !== before.edits) markSeen();
    if (useReview.getState().files.length === 0) return;
    if (s.edits !== before.edits || s.counts !== before.counts) addLaterFiles();
  });
  return () => {
    stopStore();
    stopActivity();
  };
}
