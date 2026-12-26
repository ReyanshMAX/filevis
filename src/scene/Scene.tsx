import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { tweenManager } from '../animation/tween-manager';
import { commandBus } from '../input/command-bus';
import { setCamera } from '../input/gesture-classifier';
import { stepLayout } from '../layout/layout-runner';
import { activate, goBack } from '../state/navigation';
import { useAtlasStore } from '../state/store';
import Camera from './Camera';
import { DEFAULT_DISTANCE } from './camera-rig';
import Edges from './Edges';
import { EditMarker } from './EditMarker';
import { Labels } from './Labels';
import Nodes from './Nodes';
import { PostFX } from './PostFX';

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
    []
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

/** Routes commands from every input source to navigation and the store. */
function useCommands() {
  useEffect(
    () =>
      commandBus.subscribe((cmd) => {
        if (cmd.type === 'hover') useAtlasStore.getState().setHovered(cmd.nodeId);
        else if (cmd.type === 'select') activate(cmd.nodeId);
        else if (cmd.type === 'back') goBack();
      }),
    []
  );
}

/** Lets the gesture classifier raycast without touching React state. */
function CameraSync() {
  const { camera } = useThree();
  useEffect(() => {
    setCamera(camera);
  }, [camera]);
  return null;
}

/** Advances layout, then tweens, before anything reads node positions this frame. */
function Ticker() {
  useFrame((_, dt) => {
    stepLayout(Math.min(dt, 0.1));
    tweenManager.update(performance.now());
  });
  return null;
}

export default function Scene() {
  useCommands();
  const worldRef = useRef<THREE.Group>(null);

  return (
    <>
      <PerspectiveCamera
        makeDefault
        position={[0, 0, DEFAULT_DISTANCE]}
        fov={62}
        near={0.1}
        far={100}
      />
      <Ticker />
      <CameraSync />
      <Camera worldRef={worldRef} />

      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 6, 10]} intensity={1.1} />

      <Background />
      {/* Fades the far side of the sphere so the near side reads first. */}
      <fog attach="fog" args={['#02040a', 7, 24]} />

      <group ref={worldRef}>
        <Nodes />
        <Edges />
        <EditMarker />
      </group>
      <Labels worldRef={worldRef} />
      <PostFX />
    </>
  );
}
