/**
 * Background index of the opened tree, so search reaches folders not visited yet.
 * Walks breadth-first through the normal adapter calls, within a node budget. Opening a
 * folder by hand extends the budget, so search is always deep around where you are.
 */
import { create } from 'zustand';
import { adapter } from '../adapters';
import { parentPath } from './paths';
import type { Level } from './store';
import { isContainer, metaNumber } from './types';
import type { Node } from './types';

const BUDGET = 15_000;
const EXTRA_PER_OPEN = 3_000;
/** Folders this full are listed only when opened. One of them could eat the whole budget. */
const HUGE_FOLDER = 2_000;
const SKIP = new Set([
  'node_modules',
  'target',
  'dist',
  'build',
  '__pycache__',
  'venv',
  'site-packages',
]);

interface Entry {
  node: Node;
  parentId: string | null;
}

const entries = new Map<string, Entry>();
const levels = new Map<string, Level>();
let queue: Node[] = [];
let budget = 0;
let run = 0;
let walking = false;

interface IndexStatus {
  /** Bumped as entries arrive, so open search results refresh. */
  version: number;
  size: number;
  /** False while walking, and when the budget ran out before the tree did. */
  complete: boolean;
}

export const useIndexStatus = create<IndexStatus>(() => ({ version: 0, size: 0, complete: false }));

function publish(): void {
  const complete = queue.length === 0 && !walking;
  useIndexStatus.setState((s) => ({ version: s.version + 1, size: entries.size, complete }));
}

function add(level: Level): Node[] {
  levels.set(level.root.id, level);
  for (const node of level.nodes) {
    if (!entries.has(node.id)) entries.set(node.id, { node, parentId: level.root.id });
  }
  return level.nodes.filter(
    (n) =>
      isContainer(n) &&
      !levels.has(n.id) &&
      !SKIP.has(n.label) &&
      (metaNumber(n, 'child_count') ?? 0) <= HUGE_FOLDER
  );
}

async function walk(id: number): Promise<void> {
  if (walking) return;
  walking = true;
  let sincePublish = 0;
  while (queue.length > 0 && entries.size < budget) {
    const folder = queue.shift() as Node;
    if (levels.has(folder.id)) continue;
    try {
      const result = await adapter.listChildren(folder.id);
      if (id !== run) return;
      queue.push(...add({ root: folder, ...result }));
    } catch {
      // Unreadable folder. Opening it directly shows the reason.
      if (id !== run) return;
    }
    if (++sincePublish === 40) {
      sincePublish = 0;
      publish();
      await new Promise((r) => setTimeout(r));
      if (id !== run) return;
    }
  }
  walking = false;
  publish();
}

/** Restart the index from a freshly loaded top level. */
export function buildIndex(top: Level): void {
  run++;
  walking = false;
  entries.clear();
  levels.clear();
  budget = BUDGET;
  entries.set(top.root.id, { node: top.root, parentId: null });
  const folders = add(top);
  // Commits form a chain, not a tree worth walking ahead of time.
  queue = top.root.node_type === 'commit' ? [] : folders;
  publish();
  void walk(run);
}

/** Record a level opened by hand and look inside its folders next. */
export function indexLevel(level: Level): void {
  if (!entries.has(level.root.id)) return;
  const folders = add(level);
  if (level.root.node_type !== 'commit') queue.unshift(...folders);
  budget = Math.max(budget, entries.size + EXTRA_PER_OPEN);
  publish();
  void walk(run);
}

/** A folder already read, as it was last listed. */
export function levelOf(id: string): Level | undefined {
  return levels.get(id);
}

export function nodeOf(id: string): Node | undefined {
  return entries.get(id)?.node;
}

/**
 * Read the folders on the way down to `folderId` that the walk has not reached, so an edit
 * deep in a large tree can be shown. False if it is hidden, gone, or outside the tree.
 */
export async function reachFolder(folderId: string): Promise<boolean> {
  const id = run;
  const missing: string[] = [];
  for (let at = folderId; !levels.has(at); at = parentPath(at)) {
    missing.unshift(at);
    if (parentPath(at) === at) return false;
  }
  for (const next of missing) {
    const root = levels.get(parentPath(next))?.nodes.find((n) => n.id === next);
    if (!root) return false;
    try {
      const result = await adapter.listChildren(next);
      if (id !== run) return false;
      add({ root, ...result });
    } catch {
      return false;
    }
  }
  if (missing.length > 0) publish();
  return true;
}

function forget(id: string): void {
  for (const child of levels.get(id)?.nodes ?? []) {
    if (entries.get(child.id)?.parentId === id) forget(child.id);
  }
  levels.delete(id);
  entries.delete(id);
}

/** Replace a folder's contents after its files changed. */
export function updateLevel(level: Level): void {
  const present = new Set(level.nodes.map((n) => n.id));
  for (const old of levels.get(level.root.id)?.nodes ?? []) {
    if (!present.has(old.id)) forget(old.id);
  }
  for (const node of level.nodes) entries.set(node.id, { node, parentId: level.root.id });
  queue.push(...add(level).filter((folder) => !queue.includes(folder)));
  publish();
  void walk(run);
}

export function indexedNodes(): Iterable<Entry> {
  return entries.values();
}

export function labelOf(id: string | null): string {
  return (id && entries.get(id)?.node.label) || '';
}

/** Every folder from the top level down to the one holding `id`, with its contents. */
export function pathTo(id: string): Level[] | null {
  const path: Level[] = [];
  let parentId = entries.get(id)?.parentId ?? null;
  while (parentId) {
    const level = levels.get(parentId);
    if (!level) return null;
    path.unshift(level);
    parentId = entries.get(parentId)?.parentId ?? null;
  }
  return path.length > 0 ? path : null;
}
