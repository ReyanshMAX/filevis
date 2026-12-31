/**
 * Live edits: which files under the opened folder were changed, most recent first.
 * Owns the watch. The scene, the panel and Follow only read from here.
 */
import { create } from 'zustand';
import { adapter } from '../adapters';
import type { ChangeCount, FileEdit } from '../adapters/adapter';
import { reducedMotion } from '../animation/reduced-motion';
import { commandBus } from '../input/command-bus';
import { applyEdits, resetLiveTree } from './live-tree';
import { useAtlasStore } from './store';
import type { Node } from './types';

export interface RecentEdit extends FileEdit {
  /** Rises with every edit, so readers can tell which ones they have not seen. */
  seq: number;
  /** The first thing seen of this file was that it appeared. */
  isNew: boolean;
}

interface ActivityState {
  /**
   * Live edits are on. In the browser this means the sample replay is playing. Off only
   * pauses on the desktop: the list stays, and goes on when they are on again.
   */
  watching: boolean;
  /** Rises when the watch has started, as diffs can come out differently from then on. */
  watch: number;
  /** The view moves to wherever edits happen. */
  following: boolean;
  /** Newest first, one per file. */
  edits: RecentEdit[];
  /** How many files were edited in all. More than `edits.length` when the list was cut. */
  seen: number;
  /**
   * Lines changed per file. Null: this file has no diff. Missing: not known yet. Apart from
   * `edits`, so that an answer does not look like another edit.
   */
  counts: ReadonlyMap<string, ChangeCount | null>;
}

const MAX_EDITS = 200;
/** Edits closer together than this share one question. */
const COUNT_WAIT_MS = 300;
/** Rest between an answer and the next question. */
const COUNT_EVERY_MS = 1000;
const SAVED_KEY = 'atlas:live-edits';
/** The browser only has a replay to show, so there it waits to be asked. */
const isReplay = adapter.kind === 'sample';

export const useActivity = create<ActivityState>(() => ({
  watching: false,
  watch: 0,
  following: false,
  ...nothingYet(),
}));

function nothingYet(): Pick<ActivityState, 'edits' | 'seen' | 'counts'> {
  return { edits: [], seen: 0, counts: new Map() };
}

/** What the user asked for. `watching` can be off anyway, when a folder can't be watched. */
let wanted = !isReplay && localStorage.getItem(SAVED_KEY) !== 'off';
let watchedId: string | null = null;
/** The folder the list is about. The replay has a list only while it plays. */
let listedId: string | null = null;
/** Bumped when the list is cleared. */
let list = 0;
/** What the listed files are compared with was set by an earlier watch, and still counts. */
let hasBaseline = false;
let stopWatch: (() => void) | null = null;
/** Bumped by every start and stop. A start that finishes late sees it is outdated. */
let watchRun = 0;
let seq = 0;
/** Every file edited since the list was cleared, and whether it was new then. */
const firstSeen = new Map<string, boolean>();

/** Commits never change, so git history has nothing to watch. */
export function canWatch(top: Node | null): boolean {
  return top !== null && top.node_type !== 'commit';
}

function topRoot(): Node | null {
  const { breadcrumbs, currentRoot } = useAtlasStore.getState();
  return breadcrumbs[0]?.root ?? currentRoot;
}

function record(edits: FileEdit[]): void {
  for (const { id, kind } of edits) {
    if (!firstSeen.has(id)) firstSeen.set(id, kind === 'created');
  }
  const added = edits
    .map((edit): RecentEdit => ({ ...edit, seq: ++seq, isNew: firstSeen.get(edit.id) === true }))
    .reverse();
  const ids = new Set(added.map((e) => e.id));
  useActivity.setState((s) => ({
    edits: [...added, ...s.edits.filter((e) => !ids.has(e.id))].slice(0, MAX_EDITS),
    seen: firstSeen.size,
  }));
  applyEdits(edits);
  if (isReplay) return;
  for (const id of ids) uncounted.add(id);
  scheduleCount();
}

/** Files edited since they were last counted. */
const uncounted = new Set<string>();
let countTimer = 0;
let counting = false;
let countedAt = -Infinity;

function scheduleCount(): void {
  if (uncounted.size === 0 || countTimer !== 0 || counting) return;
  const rest = countedAt + COUNT_EVERY_MS - performance.now();
  countTimer = window.setTimeout(
    () => {
      countTimer = 0;
      void countLines();
    },
    Math.max(COUNT_WAIT_MS, rest)
  );
}

/** One question at a time, so an answer can never overwrite a newer one. */
async function countLines(): Promise<void> {
  const { edits, counts } = useActivity.getState();
  // Those without a count are asked about again, as the folder can have become a repo since.
  const ids = edits.map((e) => e.id).filter((id) => uncounted.has(id) || counts.get(id) === null);
  uncounted.clear();
  if (ids.length === 0) return;
  const asked = list;
  counting = true;
  // Files show as edited without a count if this fails. Their next edit asks again.
  const answer = await adapter.changeCounts(ids).catch(() => null);
  counting = false;
  countedAt = performance.now();
  if (asked === list) {
    const answers = new Map(ids.map((id, i) => [id, answer?.[i] ?? null]));
    useActivity.setState(({ edits, counts }) => {
      const known = new Map(counts);
      for (const [id, count] of answers) known.set(id, count);
      const listed = new Set(edits.map((e) => e.id));
      return { counts: new Map([...known].filter(([id]) => listed.has(id))) };
    });
  }
  scheduleCount();
}

/** What all edits to a file come to, compared with how it was before the first. */
export type Outcome =
  | 'created'
  | 'edited'
  | 'deleted'
  /** Edited, and then put back as it was. */
  | 'same'
  /** Created and deleted again. */
  | 'gone';

export function outcomeOf(edit: RecentEdit, count: ChangeCount | null | undefined): Outcome {
  // Saving over a file can look like a new one. Removed lines show that it was there before.
  const isNew = edit.isNew && !count?.removed;
  if (edit.kind === 'removed') return isNew ? 'gone' : 'deleted';
  if (count && count.added + count.removed === 0) return 'same';
  return isNew ? 'created' : 'edited';
}

/** False when a file ended up as it was before it was edited. */
export function isChanged(edit: RecentEdit, count: ChangeCount | null | undefined): boolean {
  const outcome = outcomeOf(edit, count);
  return outcome !== 'same' && outcome !== 'gone';
}

function stop(): void {
  watchRun++;
  watchedId = null;
  stopWatch?.();
  stopWatch = null;
  resetLiveTree();
}

function clearList(): void {
  list++;
  hasBaseline = false;
  firstSeen.clear();
  uncounted.clear();
  useActivity.setState(nothingYet());
}

/** Make the running watch match what is wanted and what is open. */
function sync(): void {
  const top = topRoot();
  const folder = top && canWatch(top) ? top : null;
  const target = wanted ? folder : null;
  const listed = (isReplay ? target : folder)?.id ?? null;
  if (listed !== listedId) {
    listedId = listed;
    clearList();
  }
  if ((target?.id ?? null) === watchedId) return;

  stop();
  if (!target) {
    useActivity.setState({ watching: false, following: false });
    return;
  }
  const run = watchRun;
  watchedId = target.id;
  useActivity.setState({ watching: true });
  adapter
    .watchEdits(
      target.id,
      (edits) => {
        if (run === watchRun && edits.length > 0) record(edits);
      },
      hasBaseline
    )
    .then(
      (stopThis) => {
        if (run !== watchRun) {
          stopThis();
          return;
        }
        stopWatch = stopThis;
        hasBaseline = true;
        useActivity.setState((s) => ({ watch: s.watch + 1 }));
        // Listed files may have changed while it was paused.
        if (isReplay) return;
        for (const { id } of useActivity.getState().edits) uncounted.add(id);
        scheduleCount();
      },
      (err: unknown) => {
        if (run !== watchRun) return;
        // watchedId stays, so this folder is not retried until the user asks.
        useActivity.setState({ watching: false, following: false });
        const reason = err instanceof Error ? err.message : String(err);
        useAtlasStore.getState().notify(`Can't follow edits in ${target.label}: ${reason}`);
      }
    );
}

export function setWatching(on: boolean): void {
  wanted = on;
  if (!isReplay) localStorage.setItem(SAVED_KEY, on ? 'on' : 'off');
  // After a failed start, turning it on again is a retry.
  if (!useActivity.getState().watching) stop();
  sync();
  // The replay is there to be watched, so the view goes along with it.
  if (on && isReplay && !reducedMotion()) setFollowing(true);
}

/** Clear the list, and compare with how everything is now. */
export function startOver(): void {
  clearList();
  stop();
  sync();
}

export function setFollowing(on: boolean): void {
  const store = useAtlasStore.getState();
  // The detail panel would cover the scene that Follow is showing.
  if (on && store.detailNode) {
    store.setDetail(null);
    store.setSelected(null);
  }
  useActivity.setState({ following: on && useActivity.getState().watching });
}

/** The user is steering. Follow never fights that. */
export function stopFollowing(): void {
  if (useActivity.getState().following) setFollowing(false);
}

let started = false;

export function startActivity(): void {
  if (started) return;
  started = true;
  useAtlasStore.subscribe(sync);
  commandBus.subscribe((cmd) => {
    // Every other command is a deliberate move, whichever device it came from.
    if (cmd.type !== 'hover' && cmd.type !== 'release') stopFollowing();
  });
  sync();
}
