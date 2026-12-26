/** Which nodes on screen stand for recently edited files, and how strongly they glow. */
import * as THREE from 'three';
import { useActivity } from '../state/activity';
import { isInside } from '../state/paths';
import { useAtlasStore } from '../state/store';
import { isContainer } from '../state/types';

/** Same as --live in index.css. */
export const EDITED = new THREE.Color('#FF5C9A');

const GLOW_MS = 20_000;

const editedAt = new Map<string, number>();
let seenEdits: unknown = null;
let seenNodes: unknown = null;

/** The node a path belongs to in the open level: itself, or the folder it is in. */
function childFor(id: string): string | null {
  let folder: string | null = null;
  for (const n of useAtlasStore.getState().currentNodes) {
    if (n.id === id) return id;
    if (isContainer(n) && isInside(id, n.id)) folder = n.id;
  }
  return folder;
}

/** Like `childFor`, with the open folder at the centre standing for everywhere else. */
export function nodeFor(id: string): string | null {
  return childFor(id) ?? useAtlasStore.getState().currentRoot?.id ?? null;
}

/** Call once per frame. Does nothing unless the edits or the open level changed. */
export function updateGlow(): void {
  const { edits } = useActivity.getState();
  const { currentNodes } = useAtlasStore.getState();
  if (edits === seenEdits && currentNodes === seenNodes) return;
  seenEdits = edits;
  seenNodes = currentNodes;
  editedAt.clear();
  for (const { id, at } of edits) {
    if (Date.now() - at > GLOW_MS) continue;
    const node = childFor(id);
    // Newest first, so the first edit found for a folder is its latest.
    if (node && !editedAt.has(node)) editedAt.set(node, at);
  }
}

/** 1 right after an edit, falling to 0 over GLOW_MS. */
export function glowOf(id: string, now: number): number {
  const at = editedAt.get(id);
  if (at === undefined) return 0;
  const left = 1 - Math.max(0, now - at) / GLOW_MS;
  return left <= 0 ? 0 : left ** 1.4;
}
