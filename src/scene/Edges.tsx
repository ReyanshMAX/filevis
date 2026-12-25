import { useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { MAX_NODES, useAtlasStore } from '../state/store';
import { positionsMap } from './positions-map';
import { nodeScales } from './instance-overrides';

const MAX_EDGES = MAX_NODES + 1;

function dynamicGeometry(vertices: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', attr);
  g.setDrawRange(0, 0);
  return g;
}

/**
 * Lines from the open node at the centre to each child, with a particle running outward
 * along each. Edges come from the level itself: every child is contained by its root.
 */
export default function Edges() {
  const lines = useMemo(() => dynamicGeometry(MAX_EDGES * 2), []);
  const points = useMemo(() => dynamicGeometry(MAX_EDGES), []);
  const seeds = useMemo(
    () =>
      Array.from({ length: MAX_EDGES }, () => ({
        speed: 0.15 + Math.random() * 0.2,
        phase: Math.random(),
      })),
    []
  );

  useFrame(({ clock }) => {
    const { currentRoot, currentNodes } = useAtlasStore.getState();
    const from = currentRoot && positionsMap.get(currentRoot.id);
    const line = lines.getAttribute('position') as THREE.BufferAttribute;
    const point = points.getAttribute('position') as THREE.BufferAttribute;
    const t = clock.elapsedTime;
    let n = 0;
    if (from) {
      for (const node of currentNodes) {
        const to = positionsMap.get(node.id);
        if (!to || n >= MAX_EDGES) continue;
        const reach = Math.min(1, nodeScales.get(node.id) ?? 1);
        const x = from.x + (to.x - from.x) * reach;
        const y = from.y + (to.y - from.y) * reach;
        const z = from.z + (to.z - from.z) * reach;
        line.setXYZ(n * 2, from.x, from.y, from.z);
        line.setXYZ(n * 2 + 1, x, y, z);
        const f = (t * seeds[n].speed + seeds[n].phase) % 1;
        point.setXYZ(
          n,
          from.x + (x - from.x) * f,
          from.y + (y - from.y) * f,
          from.z + (z - from.z) * f
        );
        n++;
      }
    }
    line.needsUpdate = true;
    point.needsUpdate = true;
    lines.setDrawRange(0, n * 2);
    points.setDrawRange(0, n);
  });

  return (
    <>
      <lineSegments geometry={lines} frustumCulled={false}>
        <lineBasicMaterial color="#1A5F6F" transparent opacity={0.45} depthWrite={false} />
      </lineSegments>
      <points geometry={points} frustumCulled={false}>
        <pointsMaterial color="#4CDFE9" size={0.07} transparent opacity={0.9} depthWrite={false} />
      </points>
    </>
  );
}
