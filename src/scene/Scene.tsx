import { useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { adapterRoot, adapterListChildren } from '../adapters/ipc';
import { useAtlasStore } from '../state/store';
import { createSimulation, initNodePositions } from '../layout/spherical-force';
import type { SimNode, SimLink } from '../layout/spherical-force';
import { positionsMap } from './positions-map';
import { commandBus } from '../input/command-bus';
import { tweenManager } from '../animation/tween-manager';
import { startExplode, onSettleComplete } from '../animation/explode';
import { startCollapse } from '../animation/collapse';
import Nodes from './Nodes';
import Edges from './Edges';
import Camera from './Camera';
import { PostFX } from './PostFX';
import { Labels } from './Labels';
import { setCamera } from '../input/gesture-classifier';

// SPEC-DEFER: d3-force-3d simulation type is 'any'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySimulation = any;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform vec3 uCenter;
uniform vec3 uEdge;
varying vec2 vUv;
void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  float r = clamp(length(ndc) / 0.7, 0.0, 1.0);
  gl_FragColor = vec4(mix(uCenter, uEdge, r), 1.0);
}
`;

function Background() {
  const uniforms = useMemo(
    () => ({
      uCenter: { value: new THREE.Color('#050810') },
      uEdge: { value: new THREE.Color('#000204') },
    }),
    [],
  );

  return (
    <mesh renderOrder={-1}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        vertexShader={VERT}
        fragmentShader={FRAG}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  );
}

// Module-level sim alpha ref so explode.ts and collapse.ts can gate settling → idle.
// Written by useLayoutSim's tick loop; read by TweenUpdater.
const _simAlphaRef = { current: 1 };

/** Drives the force simulation and writes positions to positionsMap each frame. */
function useLayoutSim() {
  const currentNodes = useAtlasStore((s) => s.currentNodes);
  const currentEdges = useAtlasStore((s) => s.currentEdges);
  const simRef = useRef<AnySimulation>(null);

  // Seed positionsMap synchronously before the first rAF tick so Nodes.tsx
  // useFrame never sees an empty map after currentNodes changes.
  useLayoutEffect(() => {
    if (currentNodes.length === 0) {
      positionsMap.clear();
      return;
    }

    const simNodes: SimNode[] = currentNodes.map((n) => {
      const existing = positionsMap.get(n.id);
      if (existing) {
        return { id: n.id, x: existing.x, y: existing.y, z: existing.z };
      }
      return { id: n.id };
    });

    const needsInit = simNodes.filter(
      (sn) => sn.x === undefined || sn.y === undefined || sn.z === undefined,
    );
    initNodePositions(needsInit);

    for (const sn of simNodes) {
      const vec = positionsMap.get(sn.id);
      if (vec) {
        vec.set(sn.x ?? 0, sn.y ?? 0, sn.z ?? 0);
      } else {
        positionsMap.set(sn.id, new THREE.Vector3(sn.x ?? 0, sn.y ?? 0, sn.z ?? 0));
      }
    }
    // DEBUG: log first 3 positions to verify sphere seeding
    const sample = [...positionsMap.entries()].slice(0, 3);
    console.log('[atlas] positionsMap seeded', positionsMap.size, 'entries. Sample:', sample.map(([id, v]) => `${id.slice(-15)}: (${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)})`));
  }, [currentNodes]);

  // Run the force simulation loop (async RAF — started after positions are already seeded).
  useEffect(() => {
    if (currentNodes.length === 0) return;

    // SPEC-DEFER: d3-force-3d sim re-initializes node objects; we seed x/y/z from map.
    const simNodes: SimNode[] = currentNodes.map((n) => {
      const existing = positionsMap.get(n.id);
      if (existing) {
        return { id: n.id, x: existing.x, y: existing.y, z: existing.z };
      }
      return { id: n.id };
    });

    const simLinks: SimLink[] = currentEdges.map((e) => ({
      source: e.source,
      target: e.target,
    }));

    const sim = createSimulation(simNodes, simLinks);
    simRef.current = sim;

    let rafId: number;
    let running = true;

    function tick() {
      if (!running) return;
      const start = performance.now();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = simRef.current as any;
      if (!s) return;

      while (performance.now() - start < 16 && s.alpha() > 0.0005) {
        s.tick();
      }

      for (const sn of simNodes) {
        const vec = positionsMap.get(sn.id);
        if (vec) {
          vec.set(sn.x ?? 0, sn.y ?? 0, sn.z ?? 0);
        } else {
          positionsMap.set(sn.id, new THREE.Vector3(sn.x ?? 0, sn.y ?? 0, sn.z ?? 0));
        }
      }

      _simAlphaRef.current = s.alpha();

      if (s.alpha() > 0.0005) {
        rafId = requestAnimationFrame(tick);
      } else {
        _simAlphaRef.current = 0;
      }
    }

    rafId = requestAnimationFrame(tick);

    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      simRef.current = null;
    };
  }, [currentNodes, currentEdges]);
}

/** Subscribes to command bus and syncs store state. Also wires explode/collapse. */
function useCommandBusSync() {
  useEffect(() => {
    return commandBus.subscribe((cmd) => {
      const store = useAtlasStore.getState();
      if (cmd.type === 'hover') {
        store.setHovered(cmd.nodeId);
      } else if (cmd.type === 'select') {
        // Phase lock: only explode from idle
        if (store.phase === 'idle') {
          console.log('[atlas] SELECT', cmd.nodeId);
          startExplode(cmd.nodeId);
        }
      } else if (cmd.type === 'back') {
        // Allow back during idle or charging (5.15: interrupt charge)
        if (store.phase === 'idle' || store.phase === 'charging') {
          console.log('[atlas] BACK');
          startCollapse();
        }
      }
    });
  }, []);
}

/** On mount: call adapterRoot then adapterListChildren and populate store. */
function useAdapterMount() {
  const setCurrentLevel = useAtlasStore((s) => s.setCurrentLevel);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const root = await adapterRoot();
        console.log('[atlas] root:', root.id, root.label);
        if (cancelled) return;
        const result = await adapterListChildren(root.id);
        console.log('[atlas] children:', result.nodes.length, result.nodes.map(n => n.label).slice(0, 5));
        if (cancelled) return;
        setCurrentLevel(root.id, result.nodes, result.edges);
      } catch (err) {
        console.error('[atlas] failed to load root level:', err);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [setCurrentLevel]);
}

/**
 * Invisible r3f component that injects the Three.js camera into the gesture
 * classifier so it can perform raycasting without touching React state.
 */
function CameraSync() {
  const { camera } = useThree();
  useEffect(() => {
    setCamera(camera);
  }, [camera]);
  return null;
}

/**
 * Invisible r3f component that calls tweenManager.update each frame and
 * transitions 'settling' → 'idle' when the force sim's energy is exhausted.
 */
function TweenUpdater() {
  useFrame(() => {
    tweenManager.update(performance.now());

    // Gate settling → idle: sim alpha must be near-zero
    const phase = useAtlasStore.getState().phase;
    if (phase === 'settling' && _simAlphaRef.current <= 0.0005) {
      onSettleComplete();
    }
  });
  return null;
}

export default function Scene() {
  useLayoutSim();
  useCommandBusSync();
  useAdapterMount();

  const worldRef = useRef<THREE.Group>(null);

  return (
    <>
      <PerspectiveCamera
        makeDefault
        position={[0, 0, -5]}
        fov={95}
        near={0.1}
        far={100}
      />

      {/* Drives TWEEN.update and settle→idle transition each frame */}
      <TweenUpdater />

      {/* Injects Three.js camera into gesture classifier for raycasting */}
      <CameraSync />

      {/* Camera controller: drives dolly + world rotation each frame */}
      <Camera worldRef={worldRef} />

      <ambientLight intensity={0.15} />
      <pointLight position={[0, 0, 0]} intensity={0.5} color="#4CDFE9" />

      <Background />

      {/* Depth fog: color matches background center, near=4 far=22 */}
      <fog attach="fog" args={['#050810', 4, 22]} />

      {/* World group: rotated by Camera.tsx to simulate camera rotation */}
      <group ref={worldRef}>
        <Nodes />
        <Edges />
        <Labels />
      </group>

      {/* Post-processing effects: Bloom + ChromaticAberration + Vignette */}
      <PostFX />
    </>
  );
}
