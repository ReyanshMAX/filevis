import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { commandBus } from '../input/command-bus';
import { cameraRig, grab, release, resetView, rotateBy, stepRig, zoomBy } from './camera-rig';

interface CameraProps {
  worldRef: React.RefObject<THREE.Group | null>;
}

/** Applies the camera rig to the scene. The camera stays on +Z; the world turns. */
export default function Camera({ worldRef }: CameraProps) {
  const { camera } = useThree();

  useEffect(
    () =>
      commandBus.subscribe((cmd) => {
        if (cmd.type === 'grab') grab();
        else if (cmd.type === 'release') release();
        else if (cmd.type === 'rotate') rotateBy(cmd.dx, cmd.dy);
        else if (cmd.type === 'zoom') zoomBy(cmd.delta);
        else if (cmd.type === 'reset_view') resetView();
      }),
    [],
  );

  useFrame((_, dt) => {
    stepRig(Math.min(dt, 0.1));
    worldRef.current?.quaternion.copy(cameraRig.orientation);
    camera.position.set(0, 0, cameraRig.distance);
    camera.lookAt(0, 0, 0);
  });

  return null;
}
