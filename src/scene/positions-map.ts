import * as THREE from 'three';

/**
 * Shared module-level map from node id -> THREE.Vector3 position.
 * Written by the layout sim each tick; read by Nodes.tsx and Edges.tsx in useFrame.
 */
export const positionsMap = new Map<string, THREE.Vector3>();
