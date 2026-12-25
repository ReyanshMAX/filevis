/** User-level navigation. The only module that loads data into the store. */
import { adapter, tauriAdapter } from '../adapters';
import * as THREE from 'three';
import {
  beginRun,
  cancelTransitions,
  closeTo,
  openNode,
  presentLevel,
} from '../animation/transitions';
import { SPHERE_RADIUS, sphereDirections } from '../layout/spherical-force';
import { flyToNode } from '../scene/camera-rig';
import { delay } from '../animation/tween-manager';
import { positionsMap } from '../scene/positions-map';
import { buildIndex, pathTo } from './search-index';
import { capNodes, useAtlasStore } from './store';
import type { Breadcrumb, Level } from './store';
import { TRUNCATED_ID, isContainer } from './types';
import type { Node } from './types';

export interface Source {
  type: 'filesystem' | 'git';
  /** Empty means the home folder. */
  path: string;
}

const LAST_SOURCE_KEY = 'atlas:last-source';
let loadId = 0;

export function lastSource(): Source {
  try {
    const s = JSON.parse(localStorage.getItem(LAST_SOURCE_KEY) ?? '') as Partial<Source>;
    if ((s.type === 'filesystem' || s.type === 'git') && typeof s.path === 'string') {
      return { type: s.type, path: s.path };
    }
  } catch {
    // Nothing saved yet, or not readable. Use the default.
  }
  return { type: 'filesystem', path: '' };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Load a source as the new top level. The current scene stays up if it fails. */
export async function loadSource(requested: Source): Promise<boolean> {
  // Explorer's "Copy as path" wraps the path in quotes.
  const source = { ...requested, path: requested.path.trim().replace(/^"(.*)"$/, '$1') };
  const id = ++loadId;
  const store = useAtlasStore.getState();
  store.setStatus('loading');
  try {
    await tauriAdapter?.open(source.type, source.path);
    if (id !== loadId) return false;
    const root = await adapter.root();
    const level: Level = { root, ...(await adapter.listChildren(root.id)) };
    if (id !== loadId) return false;
    cancelTransitions();
    presentLevel(level, []);
    store.setPhase('idle');
    store.setStatus('ready');
    buildIndex(level);
    if (tauriAdapter) {
      localStorage.setItem(LAST_SOURCE_KEY, JSON.stringify(source));
    }
    return true;
  } catch (err) {
    if (id !== loadId) return false;
    if (store.currentRoot) {
      store.setStatus('ready');
      store.notify(message(err));
    } else {
      store.setStatus('error', message(err));
    }
    return false;
  }
}

/** First load: last used source, falling back to the home folder. */
export async function loadInitial(): Promise<void> {
  const last = lastSource();
  const ok = await loadSource(last);
  if (ok || last.path === '' || useAtlasStore.getState().status !== 'error') return;
  if (await loadSource({ type: 'filesystem', path: '' })) {
    useAtlasStore.getState().notify(`Couldn't open ${last.path}, showing your home folder`);
  }
}

/** Act on a node: open containers, show details for files, go up from the centre. */
export function activate(nodeId: string): void {
  const store = useAtlasStore.getState();
  if (store.phase !== 'idle') return;
  if (nodeId === store.currentRoot?.id) {
    void closeTo();
    return;
  }
  if (nodeId === TRUNCATED_ID) {
    const hidden = store.levelTotal - store.currentNodes.length + 1;
    store.notify(`${hidden} more not shown. Search finds them by name.`);
    return;
  }
  const node = store.levelNodes.find((n) => n.id === nodeId);
  if (!node) return;
  if (isContainer(node)) {
    void openNode(node);
  } else {
    store.setSelected(node.id);
    store.setDetail(node);
  }
}

/** A level that was never on screen, laid out where the simulation would settle it. */
function asBreadcrumb(level: Level): Breadcrumb {
  const shown = capNodes(level);
  const positions = new Map([[level.root.id, new THREE.Vector3()]]);
  sphereDirections(shown.length).forEach(([x, y, z], i) =>
    positions.set(shown[i].id, new THREE.Vector3(x, y, z).multiplyScalar(SPHERE_RADIUS))
  );
  return { ...level, positions, orientation: new THREE.Quaternion() };
}

/** Turn to a node anywhere in the indexed tree, opening its folder first if needed. */
export async function focusNode(node: Node): Promise<void> {
  const store = useAtlasStore.getState();
  if (store.phase !== 'idle') return;
  if (!store.levelNodes.some((n) => n.id === node.id)) {
    const path = pathTo(node.id);
    const here = path?.pop();
    if (!path || !here) return;
    const isCurrent = beginRun();
    store.setPhase('settling');
    presentLevel(here, path.map(asBreadcrumb));
    await delay(500);
    if (!isCurrent()) return;
    store.setPhase('idle');
  }
  if (positionsMap.has(node.id)) flyToNode(node.id);
  store.setSelected(node.id);
  if (!isContainer(node)) store.setDetail(node);
}

export function goBack(): void {
  const store = useAtlasStore.getState();
  if (store.detailNode && store.phase === 'idle' && store.detailNode.id !== store.currentRoot?.id) {
    store.setDetail(null);
    store.setSelected(null);
    return;
  }
  void closeTo();
}

export function goTo(index: number): void {
  void closeTo(index);
}
