import * as THREE from 'three';

/**
 * Shared module-level map from node id -> THREE.Vector3 position.
 * Written by the layout sim each tick; read by Nodes.tsx and Edges.tsx in useFrame.
 */
export const positionsMap = new Map<string, THREE.Vector3>();

/** Where nodes will come to rest, while a level spreads out. Empty the rest of the time. */
export const homes = new Map<string, THREE.Vector3>();

/** Where a node is, or will be once its level has spread out. */
export function placeOf(id: string): THREE.Vector3 | undefined {
  return homes.get(id) ?? positionsMap.get(id);
}
