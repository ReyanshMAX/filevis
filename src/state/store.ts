import { create } from 'zustand';
import type * as THREE from 'three';
import { TRUNCATED_ID, isContainer, metaNumber } from './types';
import type { Node } from './types';

/** An open node and what is inside it. */
export interface Level {
  root: Node;
  nodes: Node[];
  total: number;
}

export interface Breadcrumb extends Level {
  positions: Map<string, THREE.Vector3>;
  orientation: THREE.Quaternion;
}

export type Phase = 'idle' | 'charging' | 'bursting' | 'settling' | 'collapsing';
export type LoadStatus = 'loading' | 'ready' | 'error';

interface AtlasState {
  /** The open node. Drawn at the centre of the sphere. */
  currentRoot: Node | null;
  /** Children on screen, capped at MAX_NODES. */
  currentNodes: Node[];
  /** Every child of the open node, uncapped. Search uses this. */
  levelNodes: Node[];
  /** How many children the open node really has. */
  levelTotal: number;
  /** Ancestors of currentRoot, outermost first. */
  breadcrumbs: Breadcrumb[];
  hoveredId: string | null;
  selectedId: string | null;
  /** Node shown in the detail panel. */
  detailNode: Node | null;
  phase: Phase;
  status: LoadStatus;
  error: string | null;
  /** Short transient message. `at` makes repeats distinct. */
  notice: { text: string; at: number } | null;

  setLevel: (level: Level, breadcrumbs: Breadcrumb[]) => void;
  setHovered: (id: string | null) => void;
  setSelected: (id: string | null) => void;
  setDetail: (node: Node | null) => void;
  setPhase: (phase: Phase) => void;
  setStatus: (status: LoadStatus, error?: string) => void;
  notify: (text: string) => void;
}

export const MAX_NODES = 200;

/** Over the cap, keep folders first and then the most recently modified files. */
export function capNodes({ root, nodes, total }: Level): Node[] {
  if (nodes.length <= MAX_NODES) return nodes;
  const kept = [...nodes]
    .sort(
      (a, b) =>
        Number(isContainer(b)) - Number(isContainer(a)) ||
        (metaNumber(b, 'modified') ?? 0) - (metaNumber(a, 'modified') ?? 0)
    )
    .slice(0, MAX_NODES);
  return [
    ...kept,
    {
      id: TRUNCATED_ID,
      parent_id: root.id,
      node_type: 'folder',
      label: `+${total - MAX_NODES} more`,
      metadata: {},
    },
  ];
}

export const useAtlasStore = create<AtlasState>((set) => ({
  currentRoot: null,
  currentNodes: [],
  levelNodes: [],
  levelTotal: 0,
  breadcrumbs: [],
  hoveredId: null,
  selectedId: null,
  detailNode: null,
  phase: 'idle',
  status: 'loading',
  error: null,
  notice: null,

  setLevel: (level, breadcrumbs) =>
    set({
      currentRoot: level.root,
      currentNodes: capNodes(level),
      levelNodes: level.nodes,
      levelTotal: level.total,
      breadcrumbs,
      hoveredId: null,
      selectedId: null,
      detailNode: null,
      notice: null,
    }),
  setHovered: (hoveredId) => set((s) => (s.hoveredId === hoveredId ? s : { hoveredId })),
  setSelected: (selectedId) => set({ selectedId }),
  setDetail: (detailNode) => set({ detailNode }),
  setPhase: (phase) => set({ phase }),
  setStatus: (status, error) => set({ status, error: error ?? null }),
  notify: (text) => set({ notice: { text, at: Date.now() } }),
}));
