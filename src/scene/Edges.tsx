import { useRef, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import { positionsMap } from './positions-map';

const EDGE_COLOR = new THREE.Color('#1A5F6F');

// Max edges / particles — keep in sync
const MAX_EDGES = 200;
// Up to 3 particles per edge
const MAX_PARTICLES = MAX_EDGES * 3;

// Stable per-edge random data (speed offset + 3 phase offsets)
// Indexed by edge index, pre-seeded once, never re-seeded.
const edgeRandoms = new Float32Array(MAX_EDGES * 4); // [speed, phase0, phase1, phase2]
(function seedEdgeRandoms() {
  for (let i = 0; i < MAX_EDGES; i++) {
    edgeRandoms[i * 4 + 0] = 0.3 + Math.random() * 0.2; // speed 0.3–0.5
    edgeRandoms[i * 4 + 1] = Math.random();              // phase 0
    edgeRandoms[i * 4 + 2] = Math.random();              // phase 1
    edgeRandoms[i * 4 + 3] = Math.random();              // phase 2
  }
})();

export default function Edges() {
  // ── Line segments ──────────────────────────────────────────────────────────
  const lineGeoRef = useRef<THREE.BufferGeometry>(null);
  const currentEdges = useAtlasStore((s) => s.currentEdges);

  const linePosArray = useMemo(
    () => new Float32Array(MAX_EDGES * 2 * 3),
    [],
  );

  const lineMaterial = useMemo(
    () =>
      new THREE.LineBasicMaterial({
        color: EDGE_COLOR,
        opacity: 0.6,
        transparent: true,
      }),
    [],
  );

  // ── Edge particles ─────────────────────────────────────────────────────────
  const pointsGeoRef = useRef<THREE.BufferGeometry>(null);

  const particlePosArray = useMemo(
    () => new Float32Array(MAX_PARTICLES * 3),
    [],
  );

  const particleMaterial = useMemo(
    () =>
      new THREE.PointsMaterial({
        color: '#4CDFE9',
        size: 0.05,
        transparent: true,
        opacity: 0.8,
      }),
    [],
  );

  useFrame(() => {
    const lineGeo = lineGeoRef.current;
    const pointsGeo = pointsGeoRef.current;
    if (!lineGeo && !pointsGeo) return;

    const t = performance.now() / 1000;

    let lineIdx = 0;
    let particleIdx = 0;

    for (let e = 0; e < currentEdges.length && e < MAX_EDGES; e++) {
      const edge = currentEdges[e];
      const src = positionsMap.get(edge.source);
      const tgt = positionsMap.get(edge.target);
      if (!src || !tgt) continue;

      // ── Line vertices ──
      if (lineGeo && lineIdx + 6 <= linePosArray.length) {
        linePosArray[lineIdx++] = src.x;
        linePosArray[lineIdx++] = src.y;
        linePosArray[lineIdx++] = src.z;
        linePosArray[lineIdx++] = tgt.x;
        linePosArray[lineIdx++] = tgt.y;
        linePosArray[lineIdx++] = tgt.z;
      }

      // ── Particles ──
      if (pointsGeo) {
        const speed = edgeRandoms[e * 4 + 0];
        for (let p = 0; p < 3; p++) {
          if (particleIdx + 3 > particlePosArray.length) break;
          const phase = edgeRandoms[e * 4 + 1 + p];
          // fract(t * speed + phase) gives a looping 0→1 value per particle
          const frac = ((t * speed + phase) % 1.0 + 1.0) % 1.0;
          particlePosArray[particleIdx++] = src.x + (tgt.x - src.x) * frac;
          particlePosArray[particleIdx++] = src.y + (tgt.y - src.y) * frac;
          particlePosArray[particleIdx++] = src.z + (tgt.z - src.z) * frac;
        }
      }
    }

    // ── Line geometry update ──
    if (lineGeo) {
      for (let i = lineIdx; i < linePosArray.length; i++) linePosArray[i] = 0;
      const lineAttr = lineGeo.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (lineAttr) {
        lineAttr.needsUpdate = true;
      } else {
        lineGeo.setAttribute('position', new THREE.BufferAttribute(linePosArray, 3));
      }
      lineGeo.setDrawRange(0, lineIdx / 3);
    }

    // ── Particle geometry update ──
    if (pointsGeo) {
      // Zero out unused particle slots so they don't render at origin
      for (let i = particleIdx; i < particlePosArray.length; i++) particlePosArray[i] = 0;
      const ptAttr = pointsGeo.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (ptAttr) {
        ptAttr.needsUpdate = true;
      } else {
        pointsGeo.setAttribute('position', new THREE.BufferAttribute(particlePosArray, 3));
      }
      // Only draw live particles — unused slots stay at draw range limit
      pointsGeo.setDrawRange(0, particleIdx / 3);
    }
  });

  if (currentEdges.length === 0) return null;

  return (
    <>
      <lineSegments material={lineMaterial} frustumCulled={false}>
        <bufferGeometry ref={lineGeoRef} />
      </lineSegments>
      <points material={particleMaterial} frustumCulled={false}>
        <bufferGeometry ref={pointsGeoRef} />
      </points>
    </>
  );
}
