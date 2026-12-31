import { create } from 'zustand';
import type * as THREE from 'three';
import { adapter } from '../adapters';
import { TRUNCATED_ID, isContainer, isUnlisted, metaNumber, unlisted } from './types';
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
  /** How many levels will be above the open node once every step up asked for is done. */
  climbTo: number | null;
  status: LoadStatus;
  error: string | null;
  /** Short transient message. `at` makes repeats distinct. */
  notice: { text: string; at: number } | null;

  setLevel: (level: Level, breadcrumbs: Breadcrumb[]) => void;
  /** New contents for the open level. Hover, selection and details stay where they can. */
  updateLevel: (level: Level) => void;
  setBreadcrumbs: (breadcrumbs: Breadcrumb[]) => void;
  setHovered: (id: string | null) => void;
  setSelected: (id: string | null) => void;
  setDetail: (node: Node | null) => void;
  setPhase: (phase: Phase) => void;
  setClimbTo: (climbTo: number | null) => void;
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
  climbTo: null,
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
  updateLevel: (level) =>
    set((s) => {
      const byId = new Map(level.nodes.map((n) => [n.id, n]));
      const isHere = (id: string) => byId.has(id) || id === level.root.id || id === TRUNCATED_ID;
      const keep = (id: string | null) => (id !== null && isHere(id) ? id : null);
      const { detailNode } = s;
      const detailGone = detailNode !== null && !isHere(detailNode.id) && !isUnlisted(detailNode);
      // On the desktop the details stay open, as they show what was in the file.
      const left = detailNode && adapter.kind === 'tauri' ? unlisted(detailNode) : null;
      return {
        currentNodes: capNodes(level),
        levelNodes: level.nodes,
        levelTotal: level.total,
        hoveredId: keep(s.hoveredId),
        selectedId: keep(s.selectedId),
        detailNode: detailGone ? left : detailNode && (byId.get(detailNode.id) ?? detailNode),
        notice: detailGone
          ? { text: `${detailNode.label} was deleted.`, at: Date.now() }
          : s.notice,
      };
    }),
  setBreadcrumbs: (breadcrumbs) => set({ breadcrumbs }),
  setHovered: (hoveredId) => set((s) => (s.hoveredId === hoveredId ? s : { hoveredId })),
  setSelected: (selectedId) => set({ selectedId }),
  setDetail: (detailNode) => set({ detailNode }),
  setPhase: (phase) => set({ phase }),
  setClimbTo: (climbTo) => set({ climbTo }),
  setStatus: (status, error) => set({ status, error: error ?? null }),
  notify: (text) => set({ notice: { text, at: Date.now() } }),
}));
