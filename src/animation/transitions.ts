/**
 * Level transitions.
 *
 * Open:  the node flies to the centre while its siblings shrink (charge), then its
 *        children burst out of it onto the sphere.
 * Close: the children fall back into the centre, then the parent level returns and the
 *        node flies back to where it was.
 *
 * Every run holds an epoch. Loading a new root or cancelling bumps it, and a stale run
 * stops at its next step. Phases end on timers, never on simulation energy, so no level
 * (empty, huge or failed) can leave the state machine stuck.
 */
import * as TWEEN from '@tweenjs/tween.js';
import * as THREE from 'three';
import { adapter } from '../adapters';
import { audioEngine } from '../audio/synth';
import { SPHERE_RADIUS } from '../layout/spherical-force';
import { placeInGaps, seedAtCentre, startLayout, stopLayout } from '../layout/layout-runner';
import { planLevel } from '../layout/front-view';
import type { Plan, View } from '../layout/front-view';
import { cameraRig, openAt, orientationOf, setFront, turnTo, viewOf } from '../scene/camera-rig';
import { clearInstanceOverrides, nodeEmissive, nodeScales } from '../scene/instance-overrides';
import { crowdScale } from '../scene/node-visuals';
import { positionsMap } from '../scene/positions-map';
import type { Breadcrumb, Level } from '../state/store';
import { capNodes, useAtlasStore } from '../state/store';
import { indexLevel } from '../state/search-index';
import type { AdapterResult, Node } from '../state/types';
import { delay, tweenManager } from './tween-manager';

const CHARGE_MS = 340;
const SPAWN_MS = 420;
const STAGGER_TOTAL_MS = 260;
const PULL_MS = 340;
const RESTORE_MS = 480;
const LEAVE_MS = 320;
/** Say what is happening once a folder has taken this long to list. */
const SLOW_MS = 700;

const { In, Out } = TWEEN.Easing.Cubic;
const CENTRE = new THREE.Vector3(0, 0, 0);

let epoch = 0;

/** The view each folder last opened with, for a reset after coming back up to it. */
const fronts = new Map<string, View>();

/** What an open that has not swapped levels yet came from. */
let leaving: { crumb: Breadcrumb; id: string } | null = null;

/** Plan a level and remember the view it opens with. */
function plan(level: Level): Plan {
  const made = planLevel(level);
  fronts.set(level.root.id, made.view);
  return made;
}

/** The open level as it is now, to come back to. */
function leaveLevel(): Breadcrumb | null {
  const { currentRoot, levelNodes, levelTotal } = useAtlasStore.getState();
  return (
    currentRoot && {
      root: currentRoot,
      nodes: levelNodes,
      total: levelTotal,
      positions: new Map([...positionsMap].map(([id, p]) => [id, p.clone()])),
      orientation: cameraRig.orientation.clone(),
    }
  );
}

/**
 * A folder above the one that is about to be shown. One that is open already stays as the
 * user knows it. Any other is laid out as if it had been opened and left alone.
 */
export function levelAbove(level: Level): Breadcrumb {
  const { breadcrumbs, currentRoot } = useAtlasStore.getState();
  const { id } = level.root;
  const known = id === currentRoot?.id ? leaveLevel() : breadcrumbs.find((c) => c.root.id === id);
  if (known && capNodes(level).every((n) => known.positions.has(n.id)))
    return { ...level, positions: known.positions, orientation: known.orientation };
  const { positions, view } = plan(level);
  return { ...level, positions, orientation: orientationOf(view) };
}

function nextRun(): () => boolean {
  const run = ++epoch;
  return () => run === epoch;
}

/** A move somewhere else. True until another one starts. Take one before awaiting anything. */
export function beginRun(): () => boolean {
  useAtlasStore.getState().setClimbTo(null);
  return nextRun();
}

/** Stop whatever is running and invalidate it. */
export function cancelTransitions(): void {
  epoch++;
  useAtlasStore.getState().setClimbTo(null);
  tweenManager.cancelAll();
  stopLayout();
}

function moveNode(id: string, to: THREE.Vector3, ms: number, easing: (t: number) => number): void {
  const pos = positionsMap.get(id);
  if (!pos) return;
  const from = pos.clone();
  tweenManager.run('explode', { ms, easing, onUpdate: (t) => pos.lerpVectors(from, to, t) });
}

function scaleNode(id: string, to: number, ms: number, wait = 0, easing = Out): void {
  const from = nodeScales.get(id) ?? 1;
  tweenManager.run('explode', {
    ms,
    delay: wait,
    easing,
    onUpdate: (t) => nodeScales.set(id, from + (to - from) * t),
  });
}

/** Swap in a level whose nodes start at the centre, and let them burst outward. */
export function presentLevel(level: Level, breadcrumbs: Breadcrumb[]): void {
  tweenManager.cancelAll();
  stopLayout();
  clearInstanceOverrides();
  positionsMap.clear();
  leaving = null;
  const isFirst = useAtlasStore.getState().currentRoot === null;
  useAtlasStore.getState().setLevel(level, breadcrumbs);

  const { positions, view } = plan(level);
  seedAtCentre(positions);
  const ids = useAtlasStore.getState().currentNodes.map((n) => n.id);
  ids.forEach((id, i) => {
    nodeScales.set(id, 0);
    scaleNode(id, 1, SPAWN_MS, (i / ids.length) * STAGGER_TOTAL_MS);
  });
  settle(true);
  openAt(view, isFirst ? 1 : SPAWN_MS);
}

/** Room each node needs around it. */
function nodeRadius(count: number): number {
  return 0.6 * crowdScale(count);
}

function settle(straightOut: boolean): void {
  const ids = useAtlasStore.getState().currentNodes.map((n) => n.id);
  startLayout(ids, nodeRadius(ids.length), straightOut);
}

/**
 * Update the open level in place. Deleted nodes shrink away and new ones grow into gaps;
 * the view and every other node stay put. Returns false if a transition got in the way,
 * in which case nothing was changed.
 */
export async function refreshLevel(level: Level): Promise<boolean> {
  const { currentNodes, phase } = useAtlasStore.getState();
  if (phase !== 'idle') return false;
  const run = epoch;
  const shown = capNodes(level);
  const ids = new Set(shown.map((n) => n.id));
  const leaving = currentNodes.filter((n) => !ids.has(n.id));
  if (leaving.length > 0) {
    for (const n of leaving) scaleNode(n.id, 0, LEAVE_MS, 0, In);
    await delay(LEAVE_MS);
    if (run !== epoch) return false;
  }
  for (const { id } of leaving) {
    positionsMap.delete(id);
    nodeScales.delete(id);
  }
  const arriving = [...ids].filter((id) => !positionsMap.has(id));
  const gap = placeInGaps(positionsMap, arriving);
  for (const id of arriving) {
    nodeScales.set(id, 0);
    scaleNode(id, 1, SPAWN_MS);
  }
  useAtlasStore.getState().updateLevel(level);
  // Far more arrived than there were gaps for, so the level has to make room.
  if (gap < 1.5 * nodeRadius(shown.length)) settle(false);
  return true;
}

export async function openNode(node: Node): Promise<void> {
  const store = useAtlasStore.getState();
  const parent = store.currentRoot;
  const crumb = leaveLevel();
  if (store.phase !== 'idle' || !parent || !crumb) return;
  const isCurrent = beginRun();

  leaving = { crumb, id: node.id };
  store.setPhase('charging');
  store.setSelected(node.id);
  store.setDetail(null);
  audioEngine.playCharge();
  stopLayout();
  moveNode(node.id, CENTRE, CHARGE_MS, TWEEN.Easing.Cubic.InOut);
  scaleNode(node.id, 1.5, CHARGE_MS);
  tweenManager.run('explode', {
    ms: CHARGE_MS,
    onUpdate: (t) => nodeEmissive.set(node.id, 1 + 1.6 * t),
  });
  scaleNode(parent.id, 0, CHARGE_MS * 0.6);
  for (const n of store.currentNodes) {
    if (n.id !== node.id) scaleNode(n.id, 0, CHARGE_MS * 0.8);
  }

  const children = adapter.listChildren(node.id).then(
    (result): AdapterResult | Error => result,
    (err: unknown) => new Error(err instanceof Error ? err.message : String(err))
  );
  const slow = setTimeout(() => {
    if (isCurrent()) store.notify(`Opening ${node.label}…`);
  }, SLOW_MS);
  await delay(CHARGE_MS);
  const result = await children;
  clearTimeout(slow);
  if (!isCurrent()) return;

  if (result instanceof Error) {
    restoreLevel(crumb, store.breadcrumbs, node.id);
    store.notify(`Can't open ${node.label}: ${result.message}`);
    return;
  }

  indexLevel({ root: node, ...result });
  store.setPhase('bursting');
  audioEngine.playBurst();
  presentLevel({ root: node, ...result }, [...store.breadcrumbs, crumb]);
  if (node.node_type === 'commit') store.setDetail(node);
  await delay(SPAWN_MS);
  if (!isCurrent()) return;
  store.setPhase('settling');
  await delay(STAGGER_TOTAL_MS);
  if (isCurrent()) store.setPhase('idle');
}

/** Bring back a level at its saved layout. `from` is the node that grows out of the centre. */
function restoreLevel(crumb: Breadcrumb, breadcrumbs: Breadcrumb[], from: string): void {
  const isCurrent = nextRun();
  tweenManager.cancelAll();
  stopLayout();
  const store = useAtlasStore.getState();
  leaving = null;
  store.setPhase('collapsing');
  clearInstanceOverrides();
  positionsMap.clear();
  for (const [id, p] of crumb.positions) positionsMap.set(id, p.clone());
  for (const id of crumb.positions.keys()) {
    if (id === from) continue;
    nodeScales.set(id, 0);
    scaleNode(id, 1, RESTORE_MS);
  }
  const home = positionsMap.get(from)?.clone();
  if (home) {
    positionsMap.get(from)?.set(0, 0, 0);
    moveNode(from, home, RESTORE_MS, Out);
  }
  store.setLevel(crumb, breadcrumbs);

  const view = viewOf(crumb.orientation);
  setFront(fronts.get(crumb.root.id) ?? view);
  turnTo(view, RESTORE_MS);

  void delay(RESTORE_MS).then(() => {
    if (!isCurrent()) return;
    store.setPhase('idle');
    // The level was left before its nodes had settled, so let them finish.
    const unsettled = [...crumb.positions].some(
      ([id, p]) => id !== crumb.root.id && Math.abs(p.length() - SPHERE_RADIUS) > 0.4
    );
    if (unsettled) settle(true);
  });
}

/**
 * Go up to the ancestor at `index`, or one level when omitted. While a transition runs, it
 * is remembered and follows on, so every press counts and none goes further than asked.
 */
export async function closeTo(index?: number): Promise<void> {
  const store = useAtlasStore.getState();
  if (store.phase === 'charging') {
    // Interrupt an open that has not swapped levels yet. Everything goes back to its place.
    if (leaving) restoreLevel(leaving.crumb, store.breadcrumbs, leaving.id);
    if (index === undefined) return;
  }
  const from = store.climbTo ?? store.breadcrumbs.length;
  const target = index ?? from - 1;
  if (target < 0 || target >= from) return;
  store.setClimbTo(target);
  if (useAtlasStore.getState().phase === 'idle') await climb();
}

/** Close the open level, for the ancestor asked for last. */
async function climb(): Promise<void> {
  const store = useAtlasStore.getState();
  const { breadcrumbs, currentRoot, climbTo } = store;
  const crumb = climbTo === null ? undefined : breadcrumbs[climbTo];
  if (climbTo === null || !crumb || !currentRoot) {
    store.setClimbTo(null);
    return;
  }
  const isCurrent = nextRun();

  store.setPhase('collapsing');
  audioEngine.playCollapse();
  stopLayout();
  for (const n of store.currentNodes) {
    moveNode(n.id, CENTRE, PULL_MS, In);
    scaleNode(n.id, 0, PULL_MS, 0, In);
  }
  await delay(PULL_MS);
  if (!isCurrent()) return;
  const from = breadcrumbs[climbTo + 1]?.root ?? currentRoot;
  restoreLevel(crumb, breadcrumbs.slice(0, climbTo), from.id);
}

// Whatever ran last, steps up asked for meanwhile come next. Before anything else can start:
// others look for an idle moment on timers.
useAtlasStore.subscribe((s, before) => {
  if (s.phase === 'idle' && before.phase !== 'idle' && s.climbTo !== null) {
    queueMicrotask(() => {
      if (useAtlasStore.getState().phase === 'idle') void climb();
    });
  }
});
