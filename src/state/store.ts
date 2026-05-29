import { create } from 'zustand';
import * as THREE from 'three';
import type { Node, Edge } from './types';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BreadcrumbEntry {
  rootId: string;
  nodes: Node[];
  edges: Edge[];
  positions: Map<string, Vec3>;
  cameraOrientation: THREE.Quaternion;
}

interface AtlasState {
  currentRootId: string | null;
  currentNodes: Node[];
  currentEdges: Edge[];
  breadcrumbs: BreadcrumbEntry[];
  cache: Map<string, { nodes: Node[]; edges: Edge[]; positions: Map<string, Vec3> }>;
  hoveredId: string | null;
  selectedId: string | null;
  phase: 'idle' | 'charging' | 'bursting' | 'settling' | 'collapsing';
  cameraOrientation: THREE.Quaternion;
  cameraDistance: number;
  adapterName: string;

  // Actions
  setCurrentLevel: (rootId: string, nodes: Node[], edges: Edge[]) => void;
  setHovered: (id: string | null) => void;
  setSelected: (id: string | null) => void;
  setPhase: (phase: AtlasState['phase']) => void;
  pushBreadcrumb: (entry: BreadcrumbEntry) => void;
  popBreadcrumb: () => BreadcrumbEntry | undefined;
  cacheLevel: (
    rootId: string,
    nodes: Node[],
    edges: Edge[],
    positions: Map<string, Vec3>,
  ) => void;
  updateCameraOrientation: (q: THREE.Quaternion) => void;
  updateCameraDistance: (d: number) => void;
  resetStore: () => void;
}

const MAX_NODES = 200;

function applyNodeCap(rootId: string, nodes: Node[]): Node[] {
  if (nodes.length <= MAX_NODES) return nodes;
  const originalCount = nodes.length;
  const truncationNode: Node = {
    id: '__truncated__',
    parent_id: rootId,
    node_type: 'folder',
    label: `+${originalCount - MAX_NODES} more`,
    metadata: { truncated: true },
  };
  return [...nodes.slice(0, MAX_NODES), truncationNode];
}

export const useAtlasStore = create<AtlasState>((set) => ({
  currentRootId: null,
  currentNodes: [],
  currentEdges: [],
  breadcrumbs: [],
  cache: new Map(),
  hoveredId: null,
  selectedId: null,
  phase: 'idle',
  cameraOrientation: new THREE.Quaternion(),
  cameraDistance: -5,
  adapterName: 'filesystem',

  setCurrentLevel: (rootId, nodes, edges) =>
    set(() => ({
      currentRootId: rootId,
      currentNodes: applyNodeCap(rootId, nodes),
      currentEdges: edges,
      hoveredId: null,
      selectedId: null,
    })),

  setHovered: (id) => set({ hoveredId: id }),

  setSelected: (id) => set({ selectedId: id }),

  setPhase: (phase) => set({ phase }),

  pushBreadcrumb: (entry) =>
    set((s) => ({ breadcrumbs: [...s.breadcrumbs, entry] })),

  popBreadcrumb: () => {
    let popped: BreadcrumbEntry | undefined;
    set((s) => {
      if (s.breadcrumbs.length === 0) return {};
      const next = [...s.breadcrumbs];
      popped = next.pop();
      return { breadcrumbs: next };
    });
    return popped;
  },

  cacheLevel: (rootId, nodes, edges, positions) =>
    set((s) => {
      const next = new Map(s.cache);
      next.set(rootId, { nodes, edges, positions });
      return { cache: next };
    }),

  updateCameraOrientation: (q) => set({ cameraOrientation: q }),

  updateCameraDistance: (d) =>
    set({ cameraDistance: Math.max(-20, Math.min(-1, d)) }),

  resetStore: () =>
    set({
      currentRootId: null,
      currentNodes: [],
      currentEdges: [],
      breadcrumbs: [],
      cache: new Map(),
      hoveredId: null,
      selectedId: null,
      phase: 'idle',
      cameraOrientation: new THREE.Quaternion(),
      cameraDistance: -5,
    }),
}));
