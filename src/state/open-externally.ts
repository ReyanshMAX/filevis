/** Open files and folders outside Atlas. Desktop only: a browser has no real files to open. */
import { useEffect } from 'react';
import { tauriAdapter } from '../adapters';
import { isTyping } from '../input/is-typing';
import { useAtlasStore } from './store';
import { isUnlisted } from './types';
import type { Node } from './types';

const agent = navigator.userAgent;
/** What people call it on this system. */
export const FILE_MANAGER = agent.includes('Windows')
  ? 'File Explorer'
  : agent.includes('Mac')
    ? 'Finder'
    : 'file manager';

/** Real files and folders that are still there. Commits live inside git. */
export function isOpenable(node: Node): boolean {
  if (tauriAdapter === null || isUnlisted(node)) return false;
  return node.node_type === 'file' || node.node_type === 'folder';
}

function report(node: Node, err: unknown): void {
  const reason = err instanceof Error ? err.message : String(err);
  useAtlasStore.getState().notify(`Couldn't open ${node.label}: ${reason}`);
}

/** A file in its default app, or a folder in the file manager. */
export async function openInApp(node: Node): Promise<void> {
  // Some apps take seconds to show up.
  const where = node.node_type === 'folder' ? FILE_MANAGER : 'its app';
  useAtlasStore.getState().notify(`Opening ${node.label} in ${where}`);
  await tauriAdapter?.openInApp(node.id).catch((err: unknown) => report(node, err));
}

/** For input that names a node by its id. */
export function openById(id: string): void {
  const { detailNode, levelNodes } = useAtlasStore.getState();
  const node = detailNode?.id === id ? detailNode : levelNodes.find((n) => n.id === id);
  if (node && isOpenable(node)) void openInApp(node);
}

/** Selected inside its folder in the file manager. */
export async function reveal(node: Node): Promise<void> {
  await tauriAdapter?.reveal(node.id).catch((err: unknown) => report(node, err));
}

/** The selected node, else the one under the pointer, else the open folder. */
function keyTarget(): Node | null {
  const { selectedId, hoveredId, levelNodes, currentRoot } = useAtlasStore.getState();
  const find = (id: string | null) => levelNodes.find((n) => n.id === id);
  return find(selectedId) ?? find(hoveredId) ?? currentRoot;
}

/** O opens, E shows in the file manager. */
export function useOpenKeys(): void {
  useEffect(() => {
    if (!tauriAdapter) return;
    function onKeyDown(e: KeyboardEvent) {
      if (isTyping(e) || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'o' && key !== 'e') return;
      const node = keyTarget();
      if (node && isOpenable(node)) void (key === 'o' ? openInApp : reveal)(node);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
