import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { reducedMotion } from '../animation/reduced-motion';
import { useActivity } from '../state/activity';
import { useAtlasStore } from '../state/store';
import { cameraRig, eyeDistance } from './camera-rig';
import { EDITED, nodeFor, updateGlow } from './edit-glow';
import { ROOT_SCALE, nodeSize } from './node-visuals';
import { positionsMap } from './positions-map';

/** Edits waiting for a visit. Beyond this the oldest are skipped: their glow still shows. */
const MAX_QUEUE = 4;
const FLIGHT_MS = 720;
/** Time at a node before leaving for the next one. */
const VISIT_MS = 380;
const RING_MS = 900;
const ORBIT_SPEED = 2.4; // rad/s
/** Nearly the camera's closest distance, so a flight never passes behind the viewer. */
const ARC_RADIUS = 6.6;

const TRAIL_MAX = 200;
const TRAIL_MS = 520;
const TRAIL_GAP = 0.055;

/** Where the marker is, in world-group coordinates. Exported for the runtime checks. */
export const marker = {
  position: new THREE.Vector3(),
  /** Node it is at or flying to. Null while there is nothing to show. */
  nodeId: null as string | null,
  arrived: false,
};

const _target = new THREE.Vector3();
const _control = new THREE.Vector3();
const _last = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _inverse = new THREE.Quaternion();
const _matrix = new THREE.Matrix4();
const _color = new THREE.Color();
const _scale = new THREE.Vector3();
const _identity = new THREE.Quaternion();

interface Flight {
  from: THREE.Vector3;
  startedAt: number;
  ms: number;
  arrivedAt: number;
}

/** How far out to circle a node. */
function orbitRadius(nodeId: string | null): number {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  if (currentRoot && nodeId === currentRoot.id) return 0.38 + ROOT_SCALE * nodeSize(currentRoot);
  const node = currentNodes.find((n) => n.id === nodeId);
  return 0.38 + 0.8 * (node ? nodeSize(node) : 0.5);
}

function flyTo(nodeId: string | null, flight: Flight, ms: number): void {
  // The first edit has nowhere to fly from: come out of the centre.
  if (marker.nodeId === null) marker.position.set(0, 0, 0);
  marker.nodeId = nodeId;
  marker.arrived = false;
  flight.from.copy(marker.position);
  flight.startedAt = performance.now();
  flight.ms = ms;
}

/**
 * A small bright diamond that goes to each edited file in turn, circles it, and leaves a
 * fading trail. Everything here is a function of time read once per frame rather than a
 * tween: transitions cancel all tweens, and the marker has to fly on through them.
 */
export function EditMarker() {
  const body = useRef<THREE.Group>(null);
  const trail = useRef<THREE.InstancedMesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const ringMaterial = useRef<THREE.MeshBasicMaterial>(null);

  const state = useMemo(
    () => ({
      seenSeq: 0,
      queue: [] as string[],
      /** The edited file being shown, which may be deeper than the node on screen. */
      editId: null as string | null,
      level: null as unknown,
      flight: { from: new THREE.Vector3(), startedAt: 0, ms: 0, arrivedAt: 0 } as Flight,
      radius: 1,
      orbit: 0.5,
      ringAt: -Infinity,
      trail: Array.from({ length: TRAIL_MAX }, () => ({ p: new THREE.Vector3(), at: -Infinity })),
      trailNext: 0,
    }),
    []
  );

  useFrame((_, dt) => {
    updateGlow();
    if (!body.current || !trail.current || !ring.current || !ringMaterial.current) return;
    const now = performance.now();
    const calm = reducedMotion();
    const { edits, watching } = useActivity.getState();
    const { currentNodes } = useAtlasStore.getState();
    const s = state;
    const { flight } = s;

    // Line up edits not seen yet, oldest first, and skip ahead when there are too many.
    if (edits.length === 0 || !watching) {
      s.queue.length = 0;
      s.editId = marker.nodeId = null;
    } else if (edits[0].seq > s.seenSeq) {
      let fresh = edits.findIndex((e) => e.seq <= s.seenSeq);
      if (fresh < 0) fresh = edits.length;
      for (let i = Math.min(fresh, MAX_QUEUE) - 1; i >= 0; i--) s.queue.push(edits[i].id);
      while (s.queue.length > MAX_QUEUE) s.queue.shift();
      s.seenSeq = edits[0].seq;
    }

    const flightMs = calm ? 0 : FLIGHT_MS / (1 + 0.45 * s.queue.length);
    const visited = marker.arrived && now - flight.arrivedAt > VISIT_MS / (1 + s.queue.length);
    if (s.queue.length > 0 && (s.editId === null || visited)) {
      s.editId = s.queue.shift() as string;
      flyTo(nodeFor(s.editId), flight, flightMs);
      s.radius = orbitRadius(marker.nodeId);
    } else if (s.editId !== null && s.level !== currentNodes) {
      // The level changed underneath: the same file may now have a node of its own.
      const nodeId = nodeFor(s.editId);
      if (nodeId !== marker.nodeId) flyTo(nodeId, flight, flightMs);
      s.radius = orbitRadius(nodeId);
    }
    s.level = currentNodes;

    const at = marker.nodeId === null ? undefined : positionsMap.get(marker.nodeId);
    body.current.visible = trail.current.visible = marker.nodeId !== null;
    if (at) {
      // Circle the node in the screen plane, so the circle never turns edge-on.
      _inverse.copy(cameraRig.orientation).invert();
      _right.set(1, 0, 0).applyQuaternion(_inverse);
      _up.set(0, 1, 0).applyQuaternion(_inverse);
      s.orbit = calm ? Math.PI / 2 : s.orbit + dt * ORBIT_SPEED;
      _target
        .copy(at)
        .addScaledVector(_right, Math.cos(s.orbit) * s.radius)
        .addScaledVector(_up, Math.sin(s.orbit) * s.radius);

      _last.copy(marker.position);
      const t = flight.ms === 0 ? 1 : Math.min(1, (now - flight.startedAt) / flight.ms);
      if (t < 1) {
        // Ease in and out along a curve that bulges outward, around the sphere.
        const e = t * t * (3 - 2 * t);
        _control.addVectors(flight.from, _target);
        if (_control.lengthSq() < 0.5) _control.copy(_up);
        _control.setLength(ARC_RADIUS);
        marker.position
          .copy(flight.from)
          .multiplyScalar((1 - e) * (1 - e))
          .addScaledVector(_control, 2 * e * (1 - e))
          .addScaledVector(_target, e * e);
      } else {
        marker.position.copy(_target);
        if (!marker.arrived) {
          marker.arrived = true;
          flight.arrivedAt = now;
          if (!calm) s.ringAt = now;
        }
      }

      // Fill in points along the way, so a fast flight still leaves an unbroken trail.
      const moved = _last.distanceTo(marker.position);
      const steps = calm ? 0 : Math.min(30, Math.ceil(moved / TRAIL_GAP));
      for (let i = 1; i <= steps; i++) {
        const point = s.trail[s.trailNext];
        point.p.lerpVectors(_last, marker.position, i / steps);
        point.at = now - dt * 1000 * (1 - i / steps);
        s.trailNext = (s.trailNext + 1) % TRAIL_MAX;
      }
    }

    // Grow with distance, or the far side of the sphere hides it.
    const depth = marker.position.dot(_scale.set(0, 0, 1).applyQuaternion(_inverse));
    const size = 0.17 * THREE.MathUtils.clamp((eyeDistance() - depth) / 7.5, 1, 1.9);
    body.current.position.copy(marker.position);
    body.current.quaternion.copy(_inverse);
    body.current.scale.setScalar(size);

    let count = 0;
    for (const point of s.trail) {
      const left = 1 - (now - point.at) / TRAIL_MS;
      if (left <= 0) continue;
      _scale.setScalar(size * 0.55 * left);
      trail.current.setMatrixAt(count, _matrix.compose(point.p, _identity, _scale));
      trail.current.setColorAt(count++, _color.copy(EDITED).multiplyScalar(1.4 * left * left));
    }
    trail.current.count = count;
    trail.current.instanceMatrix.needsUpdate = true;
    if (trail.current.instanceColor) trail.current.instanceColor.needsUpdate = true;

    const wave = (now - s.ringAt) / RING_MS;
    ring.current.visible = at !== undefined && wave < 1;
    if (at && ring.current.visible) {
      const eased = 1 - (1 - wave) ** 3;
      ring.current.position.copy(at);
      ring.current.quaternion.copy(_inverse);
      ring.current.scale.setScalar(0.45 + 0.95 * eased);
      ringMaterial.current.opacity = (1 - wave) ** 1.5;
    }
  });

  return (
    <>
      <group ref={body} visible={false}>
        {/* A tall diamond: nodes are cubes and near-spheres. */}
        <mesh scale={[0.72, 1.25, 0.72]}>
          <octahedronGeometry args={[1, 0]} />
          <meshBasicMaterial color={EDITED} fog={false} toneMapped={false} />
        </mesh>
        <mesh scale={[0.34, 0.62, 0.34]} position={[0, 0, 0.8]}>
          <octahedronGeometry args={[1, 0]} />
          <meshBasicMaterial color="#FFE3EE" fog={false} toneMapped={false} />
        </mesh>
      </group>
      <instancedMesh ref={trail} args={[undefined, undefined, TRAIL_MAX]} frustumCulled={false}>
        <octahedronGeometry args={[1, 0]} />
        <meshBasicMaterial
          fog={false}
          toneMapped={false}
          transparent
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </instancedMesh>
      <mesh ref={ring} visible={false} frustumCulled={false}>
        <ringGeometry args={[0.955, 1, 64]} />
        <meshBasicMaterial
          ref={ringMaterial}
          color={EDITED}
          fog={false}
          toneMapped={false}
          transparent
          depthWrite={false}
        />
      </mesh>
    </>
  );
}
