/** Finds nodes by where they are on screen, for input that has no DOM events of its own. */
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { cameraRig } from './camera-rig';
import { nodeScales } from './instance-overrides';
import { labelAt } from './Labels';
import { crowdScale, nodeSize } from './node-visuals';
import { positionsMap } from './positions-map';

export const FOV = 62;
/** The centre has to be hit, not just approached: hands rest there, and it goes up a level. */
const CENTRE_SLACK = 4;
/** Lead another node needs to take over from the one already aimed at, in pixels. */
const KEEP = 26;
const _v = new THREE.Vector3();

interface Spot {
  x: number;
  y: number;
  radius: number;
  /** Towards the viewer, from -5 at the back of the sphere to 5 at the front. */
  depth: number;
}

/** Where a node is in viewport pixels. Null while it is hidden or behind the camera. */
export function spotOf(node: Node): Spot | null {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  const pos = positionsMap.get(node.id);
  if (!pos || (nodeScales.get(node.id) ?? 1) < 0.5) return null;
  _v.copy(pos).applyQuaternion(cameraRig.orientation);
  const half = window.innerHeight / 2;
  const focal = half / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  const perUnit = focal / (cameraRig.distance - _v.z);
  if (perUnit <= 0) return null;
  const scale = node.id === currentRoot?.id ? 1.35 : crowdScale(currentNodes.length);
  return {
    x: window.innerWidth / 2 + _v.x * perUnit,
    y: half - _v.y * perUnit,
    radius: nodeSize(node) * scale * perUnit,
    depth: _v.z,
  };
}

/**
 * The node nearest to a point in viewport pixels, within `slack` pixels of its edge. Names
 * count as part of their node, and nodes in front win ties. The node `keep` holds on a
 * little longer, so the choice does not flicker between neighbours.
 */
export function pickNode(
  x: number,
  y: number,
  slack: number,
  { accept = () => true, keep }: { accept?: (node: Node) => boolean; keep?: string | null } = {}
): Node | null {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  const named = labelAt(x, y);
  let best: Node | null = null;
  let bestScore = Infinity;

  for (const node of currentRoot ? [currentRoot, ...currentNodes] : currentNodes) {
    const spot = accept(node) ? spotOf(node) : null;
    if (!spot) continue;
    const isCentre = node === currentRoot;
    const away = Math.hypot(spot.x - x, spot.y - y);
    const outside = named === node.id && !isCentre ? 0 : Math.max(0, away - spot.radius);
    const kept = node.id === keep && !isCentre ? KEEP : 0;
    if (outside > (isCentre ? CENTRE_SLACK : slack + kept)) continue;
    const score = outside + 0.2 * away - 2 * spot.depth - kept;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return best;
}
