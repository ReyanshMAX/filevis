import * as THREE from 'three';
import type { NodeType } from '../state/types';

const geometries = new Map<NodeType, THREE.BufferGeometry>();

export function getGeometry(type: NodeType): THREE.BufferGeometry {
  if (!geometries.has(type)) {
    switch (type) {
      case 'folder':
      case 'project':
        geometries.set(type, new THREE.IcosahedronGeometry(1, 1));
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
  folder: 0.3,
  project: 0.3,
  file: 0.4,
  task: 0.4,
  identifier: 0.15,
  commit: 0.3,
  function: 0.5,
  class: 0.5,
  branch: 0.5,
};
