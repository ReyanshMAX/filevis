import * as THREE from 'three';
import { positionsMap } from '../scene/positions-map';
import { ALPHA_MIN, createSimulation, sphereDirections } from './spherical-force';
import type { SimNode, Simulation } from './spherical-force';

const TICKS_PER_SECOND = 120;
const FRAME_BUDGET_MS = 6;

let sim: Simulation | null = null;
let simNodes: SimNode[] = [];
let owed = 0;

/** Seed nodes in a tight ball at the centre, so the layout reads as a burst outward. */
export function seedAtCentre(ids: string[]): void {
  const dirs = sphereDirections(ids.length);
  ids.forEach((id, i) => {
    const [x, y, z] = dirs[i];
    positionsMap.set(id, new THREE.Vector3(x, y, z).multiplyScalar(0.6));
  });
}

/** Start laying out nodes that already have positions. */
export function startLayout(ids: string[], nodeRadius: number): void {
  simNodes = ids.flatMap((id) => {
    const p = positionsMap.get(id);
    return p ? [{ id, x: p.x, y: p.y, z: p.z }] : [];
  });
  sim = simNodes.length > 0 ? createSimulation(simNodes, nodeRadius) : null;
  owed = 0;
}

export function stopLayout(): void {
  sim = null;
  simNodes = [];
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
  if (sim.alpha() < ALPHA_MIN) stopLayout();
}
