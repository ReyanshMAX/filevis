/** Where nodes are in the window. Everything that needs to know asks here. */
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { cameraRig, eyeDistance } from './camera-rig';
import { nodeScales } from './instance-overrides';
import { ROOT_SCALE, crowdScale, nodeSize } from './node-visuals';
import { positionsMap } from './positions-map';
import { focalLength, sceneShift } from './viewport';

/** The centre never gets smaller than this: it still has to be found and clicked. */
const CENTRE_LEAST = 0.25;
const CENTRE_GAP_PX = 6;

export interface Spot {
  x: number;
  y: number;
  radius: number;
  /** Towards the viewer, from -5 at the back of the sphere to 5 at the front. */
  depth: number;
  /** Pixels per scene unit at that depth. */
  perUnit: number;
}

const _v = new THREE.Vector3();

/** Where a point of the world is on screen. Null when it is behind the camera. */
function project(point: THREE.Vector3): Omit<Spot, 'radius'> | null {
  _v.copy(point).applyQuaternion(cameraRig.orientation);
  const away = eyeDistance() - _v.z;
  if (!(away > 0)) return null;
  const perUnit = focalLength() / away;
  return {
    x: window.innerWidth / 2 + sceneShift.x + _v.x * perUnit,
    y: window.innerHeight / 2 - _v.y * perUnit,
    depth: _v.z,
    perUnit,
  };
}

/** Where a node is in viewport pixels. Null while it is hidden or behind the camera. */
export function spotOf(node: Node): Spot | null {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  const pos = positionsMap.get(node.id);
  if (!pos || (nodeScales.get(node.id) ?? 1) < 0.5) return null;
  const at = project(pos);
  if (!at) return null;
  const scale = node.id === currentRoot?.id ? centreScale() : crowdScale(currentNodes.length);
  return { ...at, radius: nodeSize(node) * scale * at.perUnit };
}

/**
 * How large the centre is drawn. It makes way for a selected node right behind it, by just
 * as much as it takes to see the node.
 */
export function centreScale(): number {
  const { currentRoot, currentNodes, selectedId } = useAtlasStore.getState();
  if (!currentRoot || !selectedId || selectedId === currentRoot.id) return ROOT_SCALE;
  const node = currentNodes.find((n) => n.id === selectedId);
  const pos = node && positionsMap.get(node.id);
  const at = pos && project(pos);
  const centre = positionsMap.get(currentRoot.id);
  const from = centre && project(centre);
  if (!node || !at || !from || at.depth >= 0) return ROOT_SCALE;
  const radius = nodeSize(node) * crowdScale(currentNodes.length) * at.perUnit;
  const full = nodeSize(currentRoot) * ROOT_SCALE * from.perUnit;
  const free = Math.hypot(at.x - from.x, at.y - from.y) - radius - CENTRE_GAP_PX;
  return ROOT_SCALE * THREE.MathUtils.clamp(free / full, CENTRE_LEAST, 1);
}
