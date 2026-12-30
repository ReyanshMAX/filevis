import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import { cameraRig, finalView, turnTo } from './camera-rig';
import { nameWidth } from './names';
import { crowdScale, nodeSize } from './node-visuals';
import { positionsMap } from './positions-map';
import { focalLength, freeWidth, pullBackGoal } from './viewport';

const STEP = THREE.MathUtils.degToRad(2);
const EDGE_PX = 8;
const MS = 450;
const _v = new THREE.Vector3();

/**
 * Turn the world just enough to bring the selected node out from under a panel. Does nothing
 * when it is already in the free area, so selecting normally moves nothing.
 */
export function keepSelectedInView(): void {
  const { currentNodes, phase, selectedId } = useAtlasStore.getState();
  const node = currentNodes.find((n) => n.id === selectedId);
  const pos = node && positionsMap.get(node.id);
  if (!node || !pos || phase !== 'idle' || cameraRig.held) return;

  const { yaw, pitch } = finalView();
  const eye = cameraRig.targetDistance * pullBackGoal();
  const radius = nodeSize(node) * crowdScale(currentNodes.length);
  const flat = Math.hypot(pos.x, pos.z);
  const isFree = (azimuth: number) => {
    _v.set(flat * Math.sin(azimuth), pos.y, flat * Math.cos(azimuth));
    const depth = _v.y * Math.sin(pitch) + _v.z * Math.cos(pitch);
    const perUnit = focalLength() / (eye - depth);
    const half = Math.max(radius * perUnit, nameWidth(node.label) / 2);
    return Math.abs(_v.x) * perUnit + half <= freeWidth() / 2 - EDGE_PX;
  };

  // Its angle around the axis, 0 when it faces the viewer.
  const start = Math.atan2(pos.x, pos.z) + yaw;
  const azimuth = Math.atan2(Math.sin(start), Math.cos(start));
  if (isFree(azimuth)) return;
  let next = azimuth;
  while (Math.abs(next) > STEP && !isFree(next)) next -= Math.sign(next) * STEP;
  turnTo({ yaw: yaw + next - azimuth, pitch }, MS);
}
