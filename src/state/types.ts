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

export type EdgeType = 'contains' | 'depends_on' | 'references';

export interface Node {
  id: string;
  parent_id: string | null;
  node_type: NodeType;
  label: string;
  metadata: Record<string, unknown>;
}

export interface Edge {
  source: string;
  target: string;
  edge_type: EdgeType;
}

export interface AdapterResult {
  nodes: Node[];
  edges: Edge[];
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
