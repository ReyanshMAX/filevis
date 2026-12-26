/**
 * Live edits: which files under the opened folder were changed, most recent first.
 * Owns the watch. The scene, the panel and Follow only read from here.
 */
import { create } from 'zustand';
import { adapter } from '../adapters';
import type { FileEdit } from '../adapters/adapter';
import { reducedMotion } from '../animation/reduced-motion';
import { commandBus } from '../input/command-bus';
import { applyEdits, resetLiveTree } from './live-tree';
import { useAtlasStore } from './store';
import type { Node } from './types';

export interface RecentEdit extends FileEdit {
  /** Rises with every edit, so readers can tell which ones they have not seen. */
  seq: number;
}

interface ActivityState {
  /** Live edits are on. In the browser this means the sample replay is playing. */
  watching: boolean;
  /** The view moves to wherever edits happen. */
  following: boolean;
  /** Newest first, one per file. */
  edits: RecentEdit[];
}

const MAX_EDITS = 50;
const SAVED_KEY = 'atlas:live-edits';
/** The browser only has a replay to show, so there it waits to be asked. */
const isReplay = adapter.kind === 'sample';

export const useActivity = create<ActivityState>(() => ({
  watching: false,
  following: false,
  edits: [],
}));

/** What the user asked for. `watching` can be off anyway, when a folder can't be watched. */
let wanted = !isReplay && localStorage.getItem(SAVED_KEY) !== 'off';
let watchedId: string | null = null;
let stopWatch: (() => void) | null = null;
/** Bumped by every start and stop. A start that finishes late sees it is outdated. */
let watchRun = 0;
let seq = 0;

/** Commits never change, so git history has nothing to watch. */
export function canWatch(top: Node | null): boolean {
  return top !== null && top.node_type !== 'commit';
}

function topRoot(): Node | null {
  const { breadcrumbs, currentRoot } = useAtlasStore.getState();
  return breadcrumbs[0]?.root ?? currentRoot;
}

function record(edits: FileEdit[]): void {
  const added = edits.map((edit): RecentEdit => ({ ...edit, seq: ++seq })).reverse();
  const ids = new Set(added.map((e) => e.id));
  useActivity.setState((s) => ({
    edits: [...added, ...s.edits.filter((e) => !ids.has(e.id))].slice(0, MAX_EDITS),
  }));
  applyEdits(edits);
}

function stop(): void {
  watchRun++;
  watchedId = null;
  stopWatch?.();
  stopWatch = null;
  resetLiveTree();
}

/** Make the running watch match what is wanted and what is open. */
function sync(): void {
  const top = topRoot();
  const target = wanted && top && canWatch(top) ? top : null;
  if ((target?.id ?? null) === watchedId) return;

  stop();
  if (!target) {
    useActivity.setState({ watching: false, following: false, edits: [] });
    return;
  }
  const run = watchRun;
  watchedId = target.id;
  useActivity.setState({ watching: true, edits: [] });
  adapter
    .watchEdits(target.id, (edits) => {
      if (run === watchRun && edits.length > 0) record(edits);
    })
    .then(
      (stopThis) => {
        if (run === watchRun) stopWatch = stopThis;
        else stopThis();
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
