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
import { reducedMotion } from '../animation/reduced-motion';
import { parentPath } from './paths';
import { buildIndex, levelOf, nodeOf, pathTo, reachFolder } from './search-index';
import { hideStart, showStart, useShell } from './shell';
import type { Problem } from './shell';
import { rememberSource, savedSource } from './sources';
import type { Source } from './sources';
import { capNodes, useAtlasStore } from './store';
import type { Breadcrumb, Level } from './store';
import { TRUNCATED_ID, isContainer } from './types';
import type { Node } from './types';

type OpenNodes = Pick<ReturnType<typeof useAtlasStore.getState>, 'detailNode' | 'currentRoot'>;

let loadId = 0;
/** Bumped by every deliberate move, so one still waiting for its turn gives way to a later one. */
let trip = 0;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type Loaded = 'done' | 'replaced' | { problem: Problem };

async function load(requested: Source): Promise<Loaded> {
  // Explorer's "Copy as path" wraps the path in quotes.
  const source = { ...requested, path: requested.path.trim().replace(/^"(.*)"$/, '$1') };
  const id = ++loadId;
  trip++;
  const store = useAtlasStore.getState();
  store.setStatus('loading');
  try {
    await tauriAdapter?.open(source.type, source.path);
    if (id !== loadId) return 'replaced';
    const root = await adapter.root();
    const level: Level = { root, ...(await adapter.listChildren(root.id)) };
    if (id !== loadId) return 'replaced';
    cancelTransitions();
    presentLevel(level, []);
    store.setPhase('idle');
    store.setStatus('ready');
    buildIndex(level);
    if (tauriAdapter) {
      rememberSource(source, source.type === 'filesystem' ? root.id : source.path);
      hideStart();
    }
    return 'done';
  } catch (err) {
    if (id !== loadId) return 'replaced';
    return { problem: { source, reason: message(err) } };
  }
}

/** Load a source as the new top level. The current scene stays up if it fails. */
export async function loadSource(requested: Source): Promise<boolean> {
  const result = await load(requested);
  if (typeof result === 'string') return result === 'done';
  const store = useAtlasStore.getState();
  if (store.currentRoot) {
    store.setStatus('ready');
    store.notify(result.problem.reason);
  } else {
    store.setStatus('error', result.problem.reason);
  }
  return false;
}

/** The same, asked for on the start screen, which then says what went wrong. */
export async function loadFromStart(requested: Source): Promise<void> {
  useShell.setState({ problem: null });
  const result = await load(requested);
  if (typeof result === 'string') return;
  useAtlasStore.getState().setStatus('ready');
  showStart(result.problem);
}

/**
 * First load. The desktop app opens the last folder, or asks for one when there is none or
 * it no longer opens. The browser has only the sample project.
 */
export async function loadInitial(): Promise<void> {
  if (!tauriAdapter) {
    await loadSource({ type: 'filesystem', path: '' });
    return;
  }
  const saved = savedSource();
  if (saved) {
    await loadFromStart(saved);
  } else {
    useAtlasStore.getState().setStatus('ready');
    showStart();
  }
}

/** Act on a node: open containers, show details for files, go up from the centre. */
export function activate(nodeId: string): void {
  const store = useAtlasStore.getState();
  trip++;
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

interface Travel {
  /** Asked between steps. The journey ends when it turns false. */
  still: () => boolean;
  /** Skip the camera flight. */
  cut: boolean;
}

/**
 * Move the view to a folder: through the folders on the way when they are few, straight
 * there otherwise. False if it did not get there.
 */
async function travelToFolder(id: string, { still, cut }: Travel): Promise<boolean> {
  const here = () => useAtlasStore.getState().currentRoot?.id;
  if (here() === id) return true;
  const target = nodeOf(id);
  if (!target) return false;

  const trail = [...(pathTo(id) ?? []).map((level) => level.root), target];
  const { breadcrumbs, currentRoot } = useAtlasStore.getState();
  const open = [...breadcrumbs.map((c) => c.root.id), currentRoot?.id ?? ''];
  let shared = 0;
  while (shared < open.length && open[shared] === trail[shared]?.id) shared++;
  const down = trail.slice(shared);
  const up = shared < open.length;
  if (cut || shared === 0 || Number(up) + down.length > MAX_STEPS) {
    const level = (await reachFolder(id)) && levelOf(id);
    if (!level) {
      useAtlasStore.getState().notify(`Can't open ${target.label}.`);
      return false;
    }
    return still() && jumpTo([...(pathTo(id) ?? []), level]);
  }
  if (up) {
    await closeTo(shared - 1);
    await untilIdle();
  }
  for (const step of down) {
    if (!still() || here() !== step.parent_id) return false;
    await openNode(step);
  }
  return here() === id;
}

/** Move the view to a file for Follow. Nothing is selected and no details open. */
export async function travelTo(id: string, travel: Travel): Promise<void> {
  if (!(await travelToFolder(parentPath(id), travel))) return;
  if (travel.still() && positionsMap.has(id)) flyToNode(id, travel.cut ? 1 : undefined);
}

/** A transition takes about a second. An open that hangs longer on a slow folder is given up. */
const PATIENCE_MS = 900;

/**
 * Go to a node picked from a list, wherever it is in the opened tree: into a folder, or to
 * a file and its details. During a transition it waits its turn, and the last pick wins.
 */
export async function goToNode(node: Node): Promise<void> {
  const mine = ++trip;
  const still = () => mine === trip;
  const since = performance.now();
  while (useAtlasStore.getState().phase !== 'idle') {
    const { phase } = useAtlasStore.getState();
    if (phase === 'charging' && performance.now() - since > PATIENCE_MS) void closeTo();
    await delay(50);
    if (!still()) return;
  }
  if (isContainer(node)) await travelToFolder(node.id, { still, cut: reducedMotion() });
  else await focusNode(node);
}

/** Turn to a node anywhere in the indexed tree, opening its folder first if needed. */
export async function focusNode(node: Node): Promise<void> {
  const store = useAtlasStore.getState();
  trip++;
  if (store.phase !== 'idle') return;
  if (!store.levelNodes.some((n) => n.id === node.id) && !(await jumpTo(pathTo(node.id)))) return;
  if (positionsMap.has(node.id)) flyToNode(node.id);
  store.setSelected(node.id);
  if (!isContainer(node)) store.setDetail(node);
}

/** The file panel is open over the level. A commit's own details belong to its level. */
export function isFileOpen({ detailNode, currentRoot }: OpenNodes): boolean {
  return detailNode !== null && detailNode.id !== currentRoot?.id;
}

/** Close the file panel, or go up a level when there is none. */
export function goBack(): void {
  const store = useAtlasStore.getState();
  trip++;
  if (isFileOpen(store) && store.phase === 'idle') {
    store.setDetail(null);
    store.setSelected(null);
    return;
  }
  void closeTo();
}

export function goTo(index: number): void {
  trip++;
  void closeTo(index);
}
