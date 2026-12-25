import type { AdapterResult, Node } from '../state/types';
import type { Adapter, NodePreview } from './adapter';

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
}
