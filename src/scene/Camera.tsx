import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { commandBus } from '../input/command-bus';
import { useAtlasStore } from '../state/store';
import {
  cameraRig,
  eyeDistance,
  grab,
  release,
  resetView,
  rotateBy,
  stepRig,
  zoomBy,
} from './camera-rig';
import { keepSelectedInView } from './keep-in-view';
import { onReserve, pullBack, sceneShift, stepViewport } from './viewport';

/** Distances from the camera at which the fog starts and ends. */
export const FOG = [7, 24] as const;

interface CameraProps {
  worldRef: React.RefObject<THREE.Group | null>;
}

/**
 * Applies the camera rig to the scene. The camera stays on +Z; the world turns. The picture is
 * shifted within the window rather than the camera moved, so the sphere stays round.
 */
export default function Camera({ worldRef }: CameraProps) {
  const { camera, scene, size } = useThree();

  useEffect(
    () =>
      commandBus.subscribe((cmd) => {
        if (cmd.type === 'grab') grab();
        else if (cmd.type === 'release') release();
        else if (cmd.type === 'rotate') rotateBy(cmd.dx, cmd.dy);
        else if (cmd.type === 'zoom') zoomBy(cmd.delta);
        else if (cmd.type === 'reset_view') resetView();
      }),
    []
  );

  // A panel that opens may cover the node it is about.
  useEffect(() => {
    const undo = onReserve(keepSelectedInView);
    const unsubscribe = useAtlasStore.subscribe((s, before) => {
      if (s.selectedId !== before.selectedId) keepSelectedInView();
    });
    return () => {
      undo();
      unsubscribe();
    };
  }, []);

  useFrame((_, frame) => {
    const dt = Math.min(frame, 0.1);
    stepRig(dt);
    stepViewport(dt);
    worldRef.current?.quaternion.copy(cameraRig.orientation);
    camera.position.set(0, 0, eyeDistance());
    camera.lookAt(0, 0, 0);
    if (camera instanceof THREE.PerspectiveCamera) {
      const { width, height } = size;
      const { view } = camera;
      if (view?.offsetX !== -sceneShift.x || view.width !== width || view.height !== height)
        camera.setViewOffset(width, height, -sceneShift.x, 0, width, height);
    }
    // Moving back for a panel must not make the scene darker.
    if (scene.fog instanceof THREE.Fog) {
      const extra = cameraRig.distance * (pullBack.now - 1);
      scene.fog.near = FOG[0] + extra;
      scene.fog.far = FOG[1] + extra;
    }
  });

  return null;
}
