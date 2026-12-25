/**
 * Background index of the opened tree, so search reaches folders not visited yet.
 * Walks breadth-first through the normal adapter calls, within a fixed node budget.
 */
import { adapter } from '../adapters';
import { isContainer } from './types';
import type { Node } from './types';

const MAX_INDEXED = 5000;
const SKIP = new Set(['node_modules', 'target', 'dist', 'build', '__pycache__', 'venv', '$RECYCLE.BIN']);

interface Entry {
  node: Node;
  parentId: string | null;
}

const entries = new Map<string, Entry>();
const children = new Map<string, Node[]>();
let run = 0;

function add(parentId: string, nodes: Node[]): void {
  children.set(parentId, nodes);
  for (const node of nodes) if (!entries.has(node.id)) entries.set(node.id, { node, parentId });
}

/** Restart the index from a freshly loaded root. */
export async function buildIndex(root: Node, firstLevel: Node[]): Promise<void> {
  const id = ++run;
  entries.clear();
  children.clear();
  entries.set(root.id, { node: root, parentId: null });
  add(root.id, firstLevel);
  // Commits form a chain, not a tree worth walking ahead of time.
  if (root.node_type === 'commit') return;

  const queue = firstLevel.filter((n) => isContainer(n) && !SKIP.has(n.label));
  for (let i = 0; i < queue.length && entries.size < MAX_INDEXED; i++) {
    try {
      const { nodes } = await adapter.listChildren(queue[i].id);
      if (id !== run) return;
      add(queue[i].id, nodes);
      for (const n of nodes) if (isContainer(n) && !SKIP.has(n.label)) queue.push(n);
    } catch {
      // Unreadable folder. Opening it directly shows the reason.
    }
    if (i % 20 === 19) await new Promise((r) => setTimeout(r));
    if (id !== run) return;
  }
}

/** Record a level opened by hand, which may lie beyond the budget. */
export function indexLevel(root: Node, nodes: Node[]): void {
  if (entries.has(root.id)) add(root.id, nodes);
}

export function indexedNodes(): Iterable<Entry> {
  return entries.values();
}

export function labelOf(id: string | null): string {
  return (id && entries.get(id)?.node.label) || '';
}

/** Every folder from the top level down to the one holding `id`, with its contents. */
export function pathTo(id: string): { root: Node; nodes: Node[] }[] | null {
  const path: { root: Node; nodes: Node[] }[] = [];
  let parentId = entries.get(id)?.parentId ?? null;
  while (parentId) {
    const entry = entries.get(parentId);
    const nodes = children.get(parentId);
    if (!entry || !nodes) return null;
    path.unshift({ root: entry.node, nodes });
    parentId = entry.parentId;
  }
  return path.length > 0 ? path : null;
}
