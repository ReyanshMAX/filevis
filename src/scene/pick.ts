/** Finds nodes by where they are on screen, for input that has no DOM events of its own. */
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { cameraRig } from './camera-rig';
import { nodeScales } from './instance-overrides';
import { crowdScale, nodeSize } from './node-visuals';
import { positionsMap } from './positions-map';

export const FOV = 62;
const _v = new THREE.Vector3();

/**
 * The node nearest to a point in viewport pixels, within `slack` pixels of its edge. Nodes
 * in front win over ones behind them.
 */
export function pickNode(
  x: number,
  y: number,
  slack: number,
  accept: (node: Node) => boolean = () => true
): Node | null {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  const crowd = crowdScale(currentNodes.length);
  const half = window.innerHeight / 2;
  const focal = half / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  let best: Node | null = null;
  let bestScore = Infinity;

  const consider = (node: Node, scale: number) => {
    const pos = positionsMap.get(node.id);
    if (!pos || (nodeScales.get(node.id) ?? 1) < 0.5 || !accept(node)) return;
    _v.copy(pos).applyQuaternion(cameraRig.orientation);
    const perUnit = focal / (cameraRig.distance - _v.z);
    if (perUnit <= 0) return;
    const away = Math.hypot(window.innerWidth / 2 + _v.x * perUnit - x, half - _v.y * perUnit - y);
    const outside = away - nodeSize(node) * scale * perUnit;
    if (outside > slack) return;
    const score = Math.max(0, outside) + 0.2 * away - 6 * _v.z;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  };
  if (currentRoot) consider(currentRoot, 1.35);
  for (const node of currentNodes) consider(node, crowd);
  return best;
}
