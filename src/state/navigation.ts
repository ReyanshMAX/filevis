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
import { parentPath, isInside } from './paths';
import { buildIndex, levelOf, pathTo } from './search-index';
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

/** Show the last level of a path straight away. False if there is none or it was interrupted. */
async function jumpTo(path: Level[] | null): Promise<boolean> {
  const store = useAtlasStore.getState();
  const here = path?.[path.length - 1];
  if (!path || !here) return false;
  const isCurrent = beginRun();
  store.setPhase('settling');
  presentLevel(here, path.slice(0, -1).map(asBreadcrumb));
  await delay(500);
  if (!isCurrent()) return false;
  store.setPhase('idle');
  return true;
}

export async function untilIdle(): Promise<void> {
  while (useAtlasStore.getState().phase !== 'idle') await delay(50);
}

/** More levels than this in one go is a jump, not a journey. */
const MAX_STEPS = 2;

/**
 * Move the view to a file for the user: through the folders on the way when they are few,
 * straight there otherwise. Nothing is selected and no details open. Stops between steps
 * when `still` turns false. `cut` skips the camera flight.
 */
export async function travelTo(
  id: string,
  { still, cut }: { still: () => boolean; cut: boolean }
): Promise<void> {
  const folder = parentPath(id);
  const here = () => useAtlasStore.getState().currentRoot?.id;

  if (here() !== folder) {
    const target = levelOf(folder);
    if (!target) return;
    const path = [...(pathTo(folder) ?? []), target];
    const { breadcrumbs, currentRoot } = useAtlasStore.getState();
    const open = [...breadcrumbs.map((c) => c.root.id), currentRoot?.id ?? ''];
    const above = open.map((o) => o === folder || isInside(folder, o)).lastIndexOf(true);
    const down = path.slice(above + 1).map((level) => level.root);
    const up = above < open.length - 1;
    if (cut || above < 0 || Number(up) + down.length > MAX_STEPS) {
      if (!(await jumpTo(path))) return;
    } else {
      if (up) {
        await closeTo(above);
        await untilIdle();
      }
      for (const step of down) {
        if (!still() || here() !== step.parent_id) return;
        await openNode(step);
      }
    }
  }
  if (still() && here() === folder && positionsMap.has(id)) flyToNode(id, cut ? 1 : undefined);
}

/** Turn to a node anywhere in the indexed tree, opening its folder first if needed. */
export async function focusNode(node: Node): Promise<void> {
  const store = useAtlasStore.getState();
  if (store.phase !== 'idle') return;
  if (!store.levelNodes.some((n) => n.id === node.id) && !(await jumpTo(pathTo(node.id)))) return;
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
