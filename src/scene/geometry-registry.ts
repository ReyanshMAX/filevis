import * as THREE from 'three';
import type { NodeType } from '../state/types';

const geometries = new Map<NodeType, THREE.BufferGeometry>();

export function getGeometry(type: NodeType): THREE.BufferGeometry {
  if (!geometries.has(type)) {
    switch (type) {
      case 'folder':
      case 'project':
        // Turned a little: with an edge straight up, a click on the exact middle of the open
        // folder goes down the seam between two faces and misses both.
        geometries.set(type, new THREE.IcosahedronGeometry(1, 1).rotateZ(0.2));
        break;
      case 'file':
        geometries.set(type, new THREE.BoxGeometry(1, 1, 1));
        break;
      case 'task':
        geometries.set(type, new THREE.OctahedronGeometry(1, 0));
        break;
      case 'identifier':
        geometries.set(type, new THREE.SphereGeometry(1, 8, 8));
        break;
      case 'commit':
        geometries.set(type, new THREE.DodecahedronGeometry(1, 0));
        break;
      default:
        // function, class, branch — TetrahedronGeometry
        geometries.set(type, new THREE.TetrahedronGeometry(1, 0));
    }
  }
  return geometries.get(type)!;
}

/** Scale constants per RENDERING.md geometry table */
export const NODE_SCALE: Record<NodeType, number> = {
  folder: 0.5,
  project: 0.5,
  file: 0.55,
  task: 0.5,
  identifier: 0.25,
  commit: 0.45,
  function: 0.6,
  class: 0.6,
  branch: 0.6,
};
