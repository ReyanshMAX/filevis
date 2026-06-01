/**
 * Explode animation — triggered when a node is selected in idle phase.
 * Sequence: charge (200ms) → burst (fetch children + swap level, 400ms) → settling.
 * Settling ends when the force sim's alpha drops below threshold (checked in Scene.tsx).
 */

import * as TWEEN from '@tweenjs/tween.js';
import * as THREE from 'three';
import { tweenManager } from './tween-manager';
import { nodeScales, nodeEmissive, nodeAlphas } from '../scene/instance-overrides';
import { positionsMap } from '../scene/positions-map';
import { useAtlasStore } from '../state/store';
import { adapterListChildren } from '../adapters/ipc';
import { audioEngine } from '../audio/synth';

// Exposed so Scene.tsx can gate settling → idle
export const simAlphaRef = { current: 1 };

/** Spherical Fibonacci distribution for burst direction. */
function sphericalFibonacci(n: number, total: number): [number, number, number] {
  const golden = (1 + Math.sqrt(5)) / 2;
  const theta = 2 * Math.PI * (n / golden);
  const phi = Math.acos(1 - 2 * (n + 0.5) / total);
  return [
    Math.sin(phi) * Math.cos(theta),
    Math.cos(phi),
    Math.sin(phi) * Math.sin(theta),
  ];
}

let _running = false;

export function resetExplodeState(): void {
  _running = false;
}

export function startExplode(nodeId: string): void {
  const store = useAtlasStore.getState();
  if (store.phase !== 'idle') return;
  if (_running) return;
  _running = true;

  void _runExplode(nodeId);
}

async function _runExplode(nodeId: string): Promise<void> {
  const store = useAtlasStore.getState();

  // ── CHARGE PHASE (200ms) ─────────────────────────────────────────────────
  store.setPhase('charging');
  store.setSelected(nodeId);
  audioEngine.playCharge();

  // Tween selected node scale 1.0 → 1.15
  const scaleObj = { val: nodeScales.get(nodeId) ?? 1.0 };
  tweenManager.add(
    'explode',
    new TWEEN.Tween(scaleObj)
      .to({ val: 1.15 }, 200)
      .easing(TWEEN.Easing.Quadratic.Out)
      .onUpdate(() => { nodeScales.set(nodeId, scaleObj.val); }),
  );

  // Tween selected node emissive 1.0 → 3.0
  const emissiveObj = { val: nodeEmissive.get(nodeId) ?? 1.0 };
  tweenManager.add(
    'explode',
    new TWEEN.Tween(emissiveObj)
      .to({ val: 3.0 }, 200)
      .easing(TWEEN.Easing.Quadratic.Out)
      .onUpdate(() => { nodeEmissive.set(nodeId, emissiveObj.val); }),
  );

  await delay(200);

  // Check if charging was interrupted (back command during charge)
  if (useAtlasStore.getState().phase !== 'charging') {
    _running = false;
    return;
  }

  // ── BURST PHASE (400ms) ──────────────────────────────────────────────────
  store.setPhase('bursting');
  audioEngine.playBurst();

  // Snapshot previous level state for breadcrumb
  const prevStore = useAtlasStore.getState();
  const prevRootId = prevStore.currentRootId ?? nodeId;
  const prevNodes = [...prevStore.currentNodes];
  const prevEdges = [...prevStore.currentEdges];

  // Build breadcrumb positions snapshot
  const prevPositions = new Map<string, { x: number; y: number; z: number }>();
  for (const node of prevNodes) {
    const pos = positionsMap.get(node.id);
    if (pos) prevPositions.set(node.id, { x: pos.x, y: pos.y, z: pos.z });
  }

  // Snapshot camera orientation for breadcrumb
  const prevCamera = prevStore.cameraOrientation.clone();

  // Push breadcrumb
  store.pushBreadcrumb({
    rootId: prevRootId,
    nodes: prevNodes,
    edges: prevEdges,
    positions: prevPositions,
    cameraOrientation: prevCamera,
  });

  // Fetch children (adapterListChildren already calls validateAdapterResult internally)
  let result: Awaited<ReturnType<typeof adapterListChildren>>;
  try {
    result = await adapterListChildren(nodeId);
  } catch (err) {
    console.error('[atlas] explode: failed to fetch children:', err);
    // Roll back
    store.popBreadcrumb();
    store.setPhase('idle');
    _running = false;
    return;
  }

  // Get parent position to spawn children from
  const parentPos = positionsMap.get(nodeId) ?? new THREE.Vector3(0, 0, 0);

  // Swap level — store applies 200-node cap inside setCurrentLevel
  store.setCurrentLevel(nodeId, result.nodes, result.edges);

  // Read back capped children (avoids animating past-cap ghosts)
  const cappedChildren = useAtlasStore.getState().currentNodes;
  const total = cappedChildren.length;

  // Seed children into positionsMap at parent position + small Fibonacci offset.
  // Seeding all children at the exact same point would give d3-force-3d coincident
  // nodes with no symmetry to break, potentially causing NaN forces.  A 0.5-unit
  // Fibonacci-sphere offset gives each child a distinct start position so the sim
  // separates them correctly.  useLayoutSim reads these positions on the next
  // useLayoutEffect flush and will not re-init them (existing entries are preserved).
  const BURST_SEED_RADIUS = 0.5;
  for (let i = 0; i < total; i++) {
    const child = cappedChildren[i];
    const [dx, dy, dz] = sphericalFibonacci(i, Math.max(total, 1));
    positionsMap.set(
      child.id,
      new THREE.Vector3(
        parentPos.x + dx * BURST_SEED_RADIUS,
        parentPos.y + dy * BURST_SEED_RADIUS,
        parentPos.z + dz * BURST_SEED_RADIUS,
      ),
    );
    // Init alpha=0 for fade-in
    nodeAlphas.set(child.id, 0);
    nodeEmissive.set(child.id, 0);
    nodeScales.set(child.id, 1.0);
  }

  // Stagger fade-in per child
  for (let i = 0; i < total; i++) {
    const child = cappedChildren[i];
    const staggerMs = i * 10;

    // Schedule staggered spawn (burst direction already applied to initial position above)
    scheduleChildSpawn(child.id, staggerMs);
  }

  // Camera slerp toward centroid of children (computed from pre-seeded parent pos)
  // Since all children start at parent pos, target is a quaternion facing that direction
  _slerpCameraToward(parentPos, 400);

  // Move selected (parent) node to parent ring position
  positionsMap.set(nodeId, new THREE.Vector3(0, 0, -2));
  nodeScales.set(nodeId, 0.6);
  nodeAlphas.set(nodeId, 0.3);
  // SPEC-DEFER: per-instance partial opacity (0.3) not achievable with shared MeshStandardMaterial.
  // Zero-scale is used as the effective visibility gate; parent ring is visually suppressed.

  await delay(400);

  // ── SETTLE PHASE ─────────────────────────────────────────────────────────
  store.setPhase('settling');
  // Scene.tsx polls simAlphaRef and transitions to 'idle' when sim energy drops.
  // That also clears _running.
}

function scheduleChildSpawn(
  childId: string,
  staggerMs: number,
): void {
  // Alpha fade-in
  const alphaObj = { val: 0 };
  const alphaDelay = staggerMs;
  tweenManager.add(
    'explode',
    new TWEEN.Tween(alphaObj)
      .delay(alphaDelay)
      .to({ val: 1 }, 200)
      .easing(TWEEN.Easing.Quadratic.Out)
      .onUpdate(() => { nodeAlphas.set(childId, alphaObj.val); })
      .onComplete(() => { nodeAlphas.set(childId, 1); }),
  );

  // Emissive fade-in
  const emissObj = { val: 0 };
  tweenManager.add(
    'explode',
    new TWEEN.Tween(emissObj)
      .delay(alphaDelay)
      .to({ val: 1 }, 200)
      .easing(TWEEN.Easing.Quadratic.Out)
      .onUpdate(() => { nodeEmissive.set(childId, emissObj.val); }),
  );
}

function _slerpCameraToward(targetPos: THREE.Vector3, durationMs: number): void {
  // Guard: zero-length targetPos would produce a NaN quaternion.
  if (targetPos.lengthSq() < 0.0001) return;

  const store = useAtlasStore.getState();
  const startQ = store.cameraOrientation.clone();

  // Build a quaternion that rotates the world group so the selected node faces the camera.
  // Camera is at +Z; we want Q such that Q * targetDir = (0,0,1).
  // setFromUnitVectors(a, b) builds R where R*a = b, so R = setFromUnitVectors(targetDir, +Z).
  const targetDir = targetPos.clone().normalize();
  const towardCamera = new THREE.Vector3(0, 0, 1);
  const targetQ = new THREE.Quaternion().setFromUnitVectors(targetDir, towardCamera);

  const slerpObj = { t: 0 };
  const scratchQ = new THREE.Quaternion();
  tweenManager.add(
    'explode',
    new TWEEN.Tween(slerpObj)
      .to({ t: 1 }, durationMs)
      .easing(TWEEN.Easing.Cubic.Out)
      .onUpdate(() => {
        scratchQ.slerpQuaternions(startQ, targetQ, slerpObj.t);
        useAtlasStore.getState().updateCameraOrientation(scratchQ.clone());
      }),
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Called by Scene.tsx when settling is complete (sim alpha < threshold). */
export function onSettleComplete(): void {
  useAtlasStore.getState().setPhase('idle');
  _running = false;
}
