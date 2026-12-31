import * as THREE from 'three';
import { homes, positionsMap } from '../scene/positions-map';
import { ALPHA_MIN, SPHERE_RADIUS, createSimulation, sphereDirections } from './spherical-force';
import type { SimNode, Simulation } from './spherical-force';

const TICKS_PER_SECOND = 120;
const FRAME_BUDGET_MS = 6;
const SEED_RADIUS = 0.6;

let sim: Simulation | null = null;
let simNodes: SimNode[] = [];
let owed = 0;

/** Seed nodes in a tight ball at the centre, so the layout reads as a burst outward. */
export function seedAtCentre(places: Map<string, THREE.Vector3>): void {
  for (const [id, place] of places) {
    positionsMap.set(id, place.clone().multiplyScalar(SEED_RADIUS / SPHERE_RADIUS));
  }
}

/**
 * Start laying out nodes that already have positions. With `straightOut` each goes to the
 * point on the sphere it is on the way to. Otherwise they move over to make room.
 */
export function startLayout(ids: string[], nodeRadius: number, straightOut: boolean): void {
  simNodes = ids.flatMap((id) => {
    const p = positionsMap.get(id);
    return p ? [{ id, x: p.x, y: p.y, z: p.z }] : [];
  });
  homes.clear();
  if (straightOut) {
    for (const { id, x, y, z } of simNodes)
      homes.set(id, new THREE.Vector3(x, y, z).setLength(SPHERE_RADIUS));
  }
  sim =
    simNodes.length > 0
      ? createSimulation(simNodes, nodeRadius, straightOut ? [...homes.values()] : null)
      : null;
  owed = 0;
}

export function stopLayout(): void {
  sim = null;
  simNodes = [];
  homes.clear();
}

export function isLayoutRunning(): boolean {
  return sim !== null;
}

/** Evenly spread places a new node may take. Dense enough to hit any gap that matters. */
const CANDIDATES = sphereDirections(512).map(([x, y, z]) =>
  new THREE.Vector3(x, y, z).multiplyScalar(SPHERE_RADIUS)
);

/**
 * Add nodes to a settled level without moving the ones already there: each goes in the
 * middle of the widest gap left. Returns the tightest gap that had to be used.
 */
export function placeInGaps(positions: Map<string, THREE.Vector3>, ids: string[]): number {
  if (ids.length === 0) return Infinity;
  // Distance from each candidate to its nearest node, kept up to date as nodes are added.
  const room = CANDIDATES.map((c) => {
    let nearest = Infinity;
    for (const p of positions.values()) nearest = Math.min(nearest, c.distanceTo(p));
    return nearest;
  });
  let tightest = Infinity;
  for (const id of ids) {
    const best = room.reduce((a, r, i) => (r > room[a] ? i : a), 0);
    tightest = Math.min(tightest, room[best]);
    const place = CANDIDATES[best].clone();
    positions.set(id, place);
    CANDIDATES.forEach((c, i) => {
      room[i] = Math.min(room[i], c.distanceTo(place));
    });
  }
  return tightest;
}

/** Advance the layout by real time, within a fixed budget per frame. */
export function stepLayout(dt: number): void {
  if (!sim) return;
  owed = Math.min(owed + dt * TICKS_PER_SECOND, 8);
  const start = performance.now();
  while (owed >= 1 && performance.now() - start < FRAME_BUDGET_MS) {
    sim.tick();
    owed -= 1;
  }
  for (const n of simNodes) {
    if (Number.isFinite(n.x + n.y + n.z)) positionsMap.get(n.id)?.set(n.x, n.y, n.z);
  }
  if (sim.alpha() >= ALPHA_MIN) return;
  // A pixel or so away by now. Exact places make the same view come out the same every time.
  for (const [id, home] of homes) positionsMap.get(id)?.copy(home);
  stopLayout();
}
