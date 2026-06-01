import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import { commandBus } from '../input/command-bus';

interface CameraProps {
  worldRef: React.RefObject<THREE.Group | null>;
}

/**
 * Renders nothing. Drives camera position (dolly) and world rotation each frame.
 *
 * Camera sits at (0, 0, cameraDistance) and always looks at the origin.
 * Nodes are on a sphere of radius 5 centered at origin. With the camera
 * at z = 8 (default), the camera is outside the sphere looking inward.
 *
 * World group rotation is applied by mutating worldRef.current.quaternion,
 * which avoids creating Zustand-driven re-renders at 60fps.
 */
export default function Camera({ worldRef }: CameraProps) {
  const { camera } = useThree();

  // Accumulated angular velocity — not stored in state to avoid re-renders
  const angularVelocity = useRef({ x: 0, y: 0 });

  // Orientation quaternion we accumulate on (separate from store, mutated locally each frame)
  const orientationRef = useRef(new THREE.Quaternion());

  // Scratch quaternions to avoid per-frame allocation
  const deltaQ = useRef(new THREE.Quaternion());
  const axisX = new THREE.Vector3(1, 0, 0);
  const axisY = new THREE.Vector3(0, 1, 0);

  useEffect(() => {
    // Sync orientation ref from store on mount so a restored state is respected
    orientationRef.current.copy(useAtlasStore.getState().cameraOrientation);

    const unsubRotate = commandBus.subscribe((cmd) => {
      if (cmd.type === 'rotate') {
        angularVelocity.current.y += cmd.dx * 0.005;
        angularVelocity.current.x += cmd.dy * 0.005;
      }
    });

    const unsubZoom = commandBus.subscribe((cmd) => {
      if (cmd.type === 'zoom') {
        const store = useAtlasStore.getState();
        store.updateCameraDistance(store.cameraDistance - cmd.delta * 0.5);
      }
    });

    return () => {
      unsubRotate();
      unsubZoom();
    };
  }, []);

  useFrame(() => {
    const av = angularVelocity.current;

    // Sync from store each frame so tween-driven orientation changes (explode/collapse
    // camera slerp) are picked up and applied to the world group.  When the user is
    // actively rotating, the velocity branch below composites on top of this.
    orientationRef.current.copy(useAtlasStore.getState().cameraOrientation);

    // Compose delta rotation from angular velocity
    if (Math.abs(av.x) > 0.00001 || Math.abs(av.y) > 0.00001) {
      deltaQ.current
        .setFromAxisAngle(axisY, av.y)
        .multiply(new THREE.Quaternion().setFromAxisAngle(axisX, av.x));

      orientationRef.current.premultiply(deltaQ.current);
      orientationRef.current.normalize();

      // Write to store so state is durable (breadcrumbs, etc.)
      useAtlasStore.getState().updateCameraOrientation(orientationRef.current.clone());

      // Apply damping
      av.x *= 0.88;
      av.y *= 0.88;

      // Clamp to zero when negligible to stop accumulating drift
      if (Math.abs(av.x) < 0.0001) av.x = 0;
      if (Math.abs(av.y) < 0.0001) av.y = 0;
    }

    // Rotate world group
    if (worldRef.current) {
      worldRef.current.quaternion.copy(orientationRef.current);
    }

    // Position camera on Z axis (dolly) and look at origin
    const dist = useAtlasStore.getState().cameraDistance;
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);
  });

  return null;
}
