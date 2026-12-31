/**
 * Going to an edited file, and through all of them in a review.
 *
 * The panel and the scene show the same file. The panel changes at once. The scene follows
 * as fast as it can, and skips files that were passed in the meantime.
 */
import { create } from 'zustand';
import { adapter } from '../adapters';
import { delay } from '../animation/tween-manager';
import { isChanged, stopFollowing, useActivity } from './activity';
import type { RecentEdit } from './activity';
import { focusNode, travelTo, untilIdle } from './navigation';
import { baseName, parentPath } from './paths';
import { levelOf, nodeOf, reachFolder } from './search-index';
import { useAtlasStore } from './store';
import type { Node } from './types';
import { unlisted } from './types';

interface ReviewState {
  /** In the order they are shown. Files edited later are added at the end. Empty: no review. */
  files: string[];
  index: number;
  /** Next was asked for at the last file. */
  atEnd: boolean;
}

const NO_REVIEW: ReviewState = { files: [], index: 0, atEnd: false };
/** A new file needs a moment to show up in its folder. */
const APPEAR_MS = 2500;

export const useReview = create<ReviewState>(() => NO_REVIEW);

/** The file under review, if there is a review. */
export function reviewed(s: ReviewState): string | null {
  return s.files[s.index] ?? null;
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

/** Changed files, in the order they are read. */
function toReview(): string[] {
  const { edits, counts } = useActivity.getState();
  return edits
    .filter((e) => isChanged(e, counts.get(e.id)))
    .map((e) => e.id)
    .sort(byPlace);
}

export function startReview(): void {
  const files = toReview();
  if (files.length === 0) return;
  stopFollowing();
  useReview.setState({ files, index: 0, atEnd: false });
  void goTo(files[0]);
}

export function stepReview(by: 1 | -1): void {
  const { files, index } = useReview.getState();
  const next = index + by;
  if (files.length === 0 || next < 0) return;
  if (next === files.length) {
    useReview.setState({ atEnd: true });
    return;
  }
  useReview.setState({ index: next, atEnd: false });
  void goTo(files[next]);
}

/** Stop reviewing, and stop moving. The panel stays as it is. */
function endReview(): void {
  wanted = null;
  if (current()) useReview.setState(NO_REVIEW);
}

/** Open one edited file, wherever it is. */
export function showFile(id: string): void {
  stopFollowing();
  endReview();
  void goTo(id);
}

export function closeFile(): void {
  endReview();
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

async function move(id: string, still: () => boolean): Promise<void> {
  const folder = parentPath(id);
  await reachFolder(folder);
  while (still() && !nodeOf(id) && mayAppear(id)) {
    await delay(100);
    await reachFolder(folder);
  }
  // Follow may be in the middle of a move.
  await untilIdle();
  if (!still()) return;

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

/** Files edited during the review go at the end, so the position never jumps. */
function addLaterFiles(): void {
  const { files } = useReview.getState();
  const known = new Set(files);
  const later = toReview().filter((id) => !known.has(id));
  if (later.length > 0) useReview.setState({ files: [...files, ...later], atEnd: false });
}

/** Ends the review once something else is opened, and keeps it up to date until then. */
export function watchReview(): () => void {
  const stopStore = useAtlasStore.subscribe((s, before) => {
    if (s.detailNode === before.detailNode) return;
    const file = current();
    if (s.detailNode) {
      if (s.detailNode.id !== file && s.detailNode.id !== moving) endReview();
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
    endReview();
  });
  const stopActivity = useActivity.subscribe((s, before) => {
    if (!current()) return;
    if (s.edits.length === 0 || (s.following && !before.following)) endReview();
    else if (s.edits !== before.edits || s.counts !== before.counts) addLaterFiles();
  });
  return () => {
    stopStore();
    stopActivity();
  };
}
