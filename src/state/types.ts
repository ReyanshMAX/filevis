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
