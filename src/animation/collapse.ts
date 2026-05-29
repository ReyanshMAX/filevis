/**
 * Collapse animation — triggered by the back command in idle or charging phase.
 * Sequence: pull-in current nodes (400ms) → restore breadcrumb level (600ms) → idle.
 */

import * as TWEEN from '@tweenjs/tween.js';
import * as THREE from 'three';
import { tweenManager } from './tween-manager';
import { nodeScales, nodeEmissive, nodeAlphas } from '../scene/instance-overrides';
import { positionsMap } from '../scene/positions-map';
import { useAtlasStore } from '../state/store';
import { audioEngine } from '../audio/synth';

let _running = false;

export function resetCollapseState(): void {
  _running = false;
}

export function startCollapse(): void {
  const store = useAtlasStore.getState();

  // No breadcrumb → already at root, nothing to collapse to
  if (store.breadcrumbs.length === 0) {
    if (store.phase === 'charging') {
      // Cancel the in-progress charge
      tweenManager.cancel('explode');
      store.setSelected(null);
      store.setPhase('idle');
    }
    return;
  }

  const phase = store.phase;

  // During charging: just cancel the charge, no level swap needed
  if (phase === 'charging') {
    tweenManager.cancel('explode');
    store.setSelected(null);
    store.setPhase('idle');
    return;
  }

  // Only start collapse when idle (bursting/settling must complete first)
  if (phase !== 'idle') return;
  if (_running) return;
  _running = true;

  void _runCollapse();
}

async function _runCollapse(): Promise<void> {
  const store = useAtlasStore.getState();
  store.setPhase('collapsing');
  audioEngine.playCollapse();

  // Cancel any stale explode tweens
  tweenManager.cancel('explode');

  // Snapshot current nodes before swapping
  const currentNodes = [...store.currentNodes];

  // Pull-in: tween each node toward parent ring position (0, 0, -2) and fade out
  const pullTarget = new THREE.Vector3(0, 0, -2);

  for (const node of currentNodes) {
    const startPos = positionsMap.get(node.id)?.clone() ?? pullTarget.clone();

    // Animate position toward parent ring
    const posObj = { x: startPos.x, y: startPos.y, z: startPos.z };
    tweenManager.add(
      'collapse',
      new TWEEN.Tween(posObj)
        .to({ x: pullTarget.x, y: pullTarget.y, z: pullTarget.z }, 400)
        .easing(TWEEN.Easing.Cubic.In)
        .onUpdate(() => {
          const vec = positionsMap.get(node.id);
          if (vec) {
            vec.set(posObj.x, posObj.y, posObj.z);
          } else {
            positionsMap.set(node.id, new THREE.Vector3(posObj.x, posObj.y, posObj.z));
          }
        }),
    );

    // Scale 1→0 over 400ms
    const scaleObj = { val: nodeScales.get(node.id) ?? 1.0 };
    tweenManager.add(
      'collapse',
      new TWEEN.Tween(scaleObj)
        .to({ val: 0 }, 400)
        .easing(TWEEN.Easing.Cubic.In)
        .onUpdate(() => { nodeScales.set(node.id, scaleObj.val); })
        .onComplete(() => { nodeScales.set(node.id, 0); }),
    );

    // Alpha fade: after 300ms delay, fade 1→0 over 100ms
    const alphaObj = { val: nodeAlphas.get(node.id) ?? 1.0 };
    tweenManager.add(
      'collapse',
      new TWEEN.Tween(alphaObj)
        .delay(300)
        .to({ val: 0 }, 100)
        .easing(TWEEN.Easing.Linear.None)
        .onUpdate(() => { nodeAlphas.set(node.id, alphaObj.val); })
        .onComplete(() => { nodeAlphas.set(node.id, 0); }),
    );
  }

  await delay(400);

  if (useAtlasStore.getState().phase !== 'collapsing') {
    _running = false;
    return;
  }

  // ── RE-EXPAND SIBLINGS (600ms) ────────────────────────────────────────────
  const crumb = useAtlasStore.getState().popBreadcrumb();
  if (!crumb) {
    useAtlasStore.getState().setPhase('idle');
    _running = false;
    return;
  }

  // Clean up override maps for old nodes
  for (const node of currentNodes) {
    nodeScales.delete(node.id);
    nodeEmissive.delete(node.id);
    nodeAlphas.delete(node.id);
    // Leave positionsMap — setCurrentLevel re-seeds via sim
  }

  // Restore positions from breadcrumb and init alpha=0 for fade-in
  for (const node of crumb.nodes) {
    const savedPos = crumb.positions.get(node.id);
    if (savedPos) {
      const existing = positionsMap.get(node.id);
      if (existing) {
        existing.set(savedPos.x, savedPos.y, savedPos.z);
      } else {
        positionsMap.set(node.id, new THREE.Vector3(savedPos.x, savedPos.y, savedPos.z));
      }
    }
    nodeAlphas.set(node.id, 0);
    nodeScales.set(node.id, 1.0);
    nodeEmissive.set(node.id, 1.0);
  }

  // Restore level
  useAtlasStore.getState().setCurrentLevel(crumb.rootId, crumb.nodes, crumb.edges);

  // Fade-in restored nodes
  for (const node of crumb.nodes) {
    const alphaObj = { val: 0 };
    tweenManager.add(
      'collapse',
      new TWEEN.Tween(alphaObj)
        .to({ val: 1 }, 400)
        .easing(TWEEN.Easing.Quadratic.Out)
        .onUpdate(() => { nodeAlphas.set(node.id, alphaObj.val); })
        .onComplete(() => {
          nodeAlphas.set(node.id, 1);
          // Clean up override once fully visible so idle rendering uses defaults
          nodeAlphas.delete(node.id);
          nodeEmissive.delete(node.id);
          nodeScales.delete(node.id);
        }),
    );
  }

  // Slerp camera back to breadcrumb orientation
  _slerpCameraTo(crumb.cameraOrientation, 400);

  await delay(600);

  useAtlasStore.getState().setPhase('idle');
  _running = false;
}

function _slerpCameraTo(targetQ: THREE.Quaternion, durationMs: number): void {
  const startQ = useAtlasStore.getState().cameraOrientation.clone();
  const scratchQ = new THREE.Quaternion();
  const slerpObj = { t: 0 };
  tweenManager.add(
    'collapse',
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
