import type { AdapterResult, Node } from '../state/types';
import type { Adapter, ChangeCount, FileDiff, FileEdit, NodePreview } from './adapter';
import { NEW_FILE, NEW_FILE_TEXT, REPLAY_PAUSE_MS, SAMPLE_SESSION } from './sample-session';
import type { SampleEdit } from './sample-session';

/** Shape of sample-tree.json, written by scripts/build-sample-tree.mjs. */
interface SampleTree {
  nodes: Node[];
  previews: Record<string, NodePreview>;
}

interface SampleIndex {
  root: Node;
  byId: Map<string, Node>;
  childrenOf: Map<string, Node[]>;
  previews: Map<string, NodePreview>;
}

const NEWEST_FILE_AGE_S = 3600;

function modifiedOf(node: Node): number | null {
  const { modified } = node.metadata;
  return typeof modified === 'number' ? modified : null;
}

/** Shift every date so the newest file is one hour old, whenever the demo is opened. */
function shiftDates(nodes: Node[]): Node[] {
  let newest = -Infinity;
  for (const node of nodes) {
    if (node.node_type === 'file') newest = Math.max(newest, modifiedOf(node) ?? -Infinity);
  }
  if (!Number.isFinite(newest)) return nodes;

  const shift = Math.floor(Date.now() / 1000) - NEWEST_FILE_AGE_S - newest;
  return nodes.map((node) => {
    const modified = modifiedOf(node);
    if (modified === null) return node;
    return { ...node, metadata: { ...node.metadata, modified: modified + shift } };
  });
}

async function loadIndex(): Promise<SampleIndex> {
  const tree = (await import('./sample-tree.json')).default as SampleTree;
  const byId = new Map<string, Node>();
  const childrenOf = new Map<string, Node[]>();
  let root: Node | null = null;

  for (const node of shiftDates(tree.nodes)) {
    byId.set(node.id, node);
    if (node.node_type === 'folder') childrenOf.set(node.id, []);
    // Parents are listed before their children.
    if (node.parent_id === null) root = node;
    else childrenOf.get(node.parent_id)?.push(node);
  }
  if (!root) throw new Error('The sample project has no root folder.');
  return { root, byId, childrenOf, previews: new Map(Object.entries(tree.previews)) };
}

/** Serves the bundled sample project. Used when there is no Tauri backend. */
export class SampleAdapter implements Adapter {
  readonly kind = 'sample';
  private index: Promise<SampleIndex> | null = null;
  private stopReplay: () => void = () => {};
  /** Sizes before the replay touched them. */
  private originalSizes = new Map<string, number>();

  private load(): Promise<SampleIndex> {
    this.index ??= loadIndex().catch((error: unknown) => {
      // Let the next call try again, for example after a dropped connection.
      this.index = null;
      throw error;
    });
    return this.index;
  }

  async root(): Promise<Node> {
    return (await this.load()).root;
  }

  async listChildren(parentId: string): Promise<AdapterResult> {
    const { byId, childrenOf } = await this.load();
    const parent = byId.get(parentId);
    if (!parent) throw new Error(`"${parentId}" is not in the sample project.`);
    const children = childrenOf.get(parentId);
    if (!children) throw new Error(`${parent.label} is a file, so it has nothing inside.`);
    return { nodes: [...children], total: children.length };
  }

  async preview(id: string): Promise<NodePreview> {
    const { byId, previews } = await this.load();
    const node = byId.get(id);
    if (!node) throw new Error(`"${id}" is not in the sample project.`);
    if (node.node_type === 'folder') return { kind: 'none', reason: 'This is a folder.' };
    return previews.get(id) ?? { kind: 'none', reason: 'No preview for this file.' };
  }

  // The replay has no before and after text yet, so the UI leaves changes out of the demo.
  diff(): Promise<FileDiff> {
    return Promise.resolve({ kind: 'none', reason: 'The sample project has no changes to show.' });
  }

  changeCounts(ids: string[]): Promise<(ChangeCount | null)[]> {
    return Promise.resolve(ids.map(() => null));
  }

  /** There are no real files to watch, so this replays the scripted session, over and over. */
  async watchEdits(rootId: string, onEdits: (edits: FileEdit[]) => void): Promise<() => void> {
    this.stopReplay();
    let stopped = false;
    let timer = 0;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
    };
    this.stopReplay = stop;
    const index = await this.load();

    const send = (id: string, kind: FileEdit['kind']) => {
      if (id.startsWith(`${rootId}/`)) onEdits([{ id, kind, at: Date.now() }]);
    };
    const play = (step: number) => {
      if (step === 0 && this.removeNewFile(index)) {
        send(`${index.root.id}/${NEW_FILE}`, 'removed');
      }
      if (step === SAMPLE_SESSION.length) {
        timer = window.setTimeout(play, REPLAY_PAUSE_MS, 0);
        return;
      }
      const edit = SAMPLE_SESSION[step];
      timer = window.setTimeout(() => {
        this.applyEdit(index, edit);
        send(`${index.root.id}/${edit.path}`, edit.creates ? 'created' : 'modified');
        play(step + 1);
      }, edit.wait);
    };
    if (!stopped) play(0);
    return stop;
  }

  private applyEdit(index: SampleIndex, edit: SampleEdit): void {
    const id = `${index.root.id}/${edit.path}`;
    const modified = Math.floor(Date.now() / 1000);
    if (edit.creates) {
      const cut = id.lastIndexOf('/');
      const folder = id.slice(0, cut);
      const node: Node = {
        id,
        parent_id: folder,
        node_type: 'file',
        label: id.slice(cut + 1),
        metadata: { size: new Blob([NEW_FILE_TEXT]).size, modified },
      };
      index.byId.set(id, node);
      index.previews.set(id, { kind: 'text', text: NEW_FILE_TEXT, truncated: false });
      this.setChildren(index, folder, [...(index.childrenOf.get(folder) ?? []), node]);
      return;
    }
    const node = index.byId.get(id);
    if (!node) return;
    const original = this.originalSizes.get(id) ?? Number(node.metadata.size);
    this.originalSizes.set(id, original);
    this.replace(index, {
      ...node,
      metadata: { ...node.metadata, size: original + edit.grows, modified },
    });
  }

  /** Undo the one file the session creates, so it can be created again. */
  private removeNewFile(index: SampleIndex): boolean {
    const id = `${index.root.id}/${NEW_FILE}`;
    if (!index.byId.delete(id)) return false;
    index.previews.delete(id);
    const folder = id.slice(0, id.lastIndexOf('/'));
    const rest = (index.childrenOf.get(folder) ?? []).filter((n) => n.id !== id);
    this.setChildren(index, folder, rest);
    return true;
  }

  private setChildren(index: SampleIndex, folderId: string, children: Node[]): void {
    // Folders first, then by name, like the real listing.
    children.sort(
      (a, b) =>
        Number(b.node_type === 'folder') - Number(a.node_type === 'folder') ||
        a.label.localeCompare(b.label)
    );
    index.childrenOf.set(folderId, children);
    const folder = index.byId.get(folderId);
    if (!folder) return;
    const modified = Math.floor(Date.now() / 1000);
    this.replace(index, {
      ...folder,
      metadata: { ...folder.metadata, child_count: children.length, modified },
    });
  }

  /** Nodes are shared with the store, so they are swapped, never changed. */
  private replace(index: SampleIndex, node: Node): void {
    index.byId.set(node.id, node);
    const siblings = node.parent_id && index.childrenOf.get(node.parent_id);
    if (siblings) siblings[siblings.findIndex((n) => n.id === node.id)] = node;
  }
}
