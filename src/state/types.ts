export type NodeType =
  | 'folder'
  | 'file'
  | 'project'
  | 'task'
  | 'function'
  | 'class'
  | 'identifier'
  | 'commit'
  | 'branch';

export interface Node {
  id: string;
  parent_id: string | null;
  node_type: NodeType;
  label: string;
  metadata: Record<string, unknown>;
}

export interface AdapterResult {
  nodes: Node[];
  /** How many children exist. More than nodes.length when the listing was cut short. */
  total: number;
}

export const TRUNCATED_ID = '__truncated__';

/** Nodes that open into a level of their own. Everything else opens the detail panel. */
export function isContainer(node: Node): boolean {
  return (
    node.id !== TRUNCATED_ID && ['folder', 'project', 'commit', 'branch'].includes(node.node_type)
  );
}

export function metaNumber(node: Node, key: string): number | null {
  const v = node.metadata[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** A file that is not in the tree, because it was deleted. Its changes can still be shown. */
export function unlisted(node: Node): Node {
  return { ...node, metadata: { unlisted: true } };
}

export function isUnlisted(node: Node): boolean {
  return node.metadata.unlisted === true;
}
