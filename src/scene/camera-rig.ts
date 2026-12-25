import * as THREE from 'three';
import { tweenManager } from '../animation/tween-manager';
import { positionsMap } from './positions-map';

/**
 * Single source of truth for the view: world rotation, momentum and dolly.
 *
 * Deliberately outside zustand. It changes every frame, and keeping it in the
 * store re-rendered every subscriber at frame rate.
 */
export const DEFAULT_DISTANCE = 11.5;
const MIN_DISTANCE = 6.2; // just outside the node sphere (radius 5)
const MAX_DISTANCE = 24;
const RADIANS_PER_PIXEL = 0.005;
/** Momentum decay per second. Higher stops sooner. */
const FRICTION = 2.6;
const MAX_SPEED = 6; // rad/s

export const cameraRig = {
  orientation: new THREE.Quaternion(),
  distance: DEFAULT_DISTANCE,
  targetDistance: DEFAULT_DISTANCE,
  /** rad/s about the screen's x and y axes */
  velocity: { x: 0, y: 0 },
  held: false,
};

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const _dq = new THREE.Quaternion();
const _q = new THREE.Quaternion();
let lastMoveAt = 0;
/** The first move after a grab has no earlier sample to measure speed from. */
let freshGrab = false;

function spin(ax: number, ay: number): void {
  _dq.setFromAxisAngle(AXIS_Y, ay).multiply(_q.setFromAxisAngle(AXIS_X, ax));
  cameraRig.orientation.premultiply(_dq).normalize();
}

/** Start of a drag, from mouse or hand. Stops momentum and any camera flight. */
export function grab(): void {
  cameraRig.held = true;
  cameraRig.velocity.x = 0;
  cameraRig.velocity.y = 0;
  freshGrab = true;
  tweenManager.cancel('camera');
}

/** End of a drag. Keeps momentum only if the pointer was still moving. */
export function release(): void {
  cameraRig.held = false;
  if (performance.now() - lastMoveAt > 90) {
    cameraRig.velocity.x = 0;
    cameraRig.velocity.y = 0;
  }
}

/** Rotate by a screen-space delta in pixels. The surface follows the pointer. */
export function rotateBy(dx: number, dy: number): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  const ay = dx * RADIANS_PER_PIXEL;
  const ax = dy * RADIANS_PER_PIXEL;
  spin(ax, ay);
  const now = performance.now();
  const dt = Math.max((now - lastMoveAt) / 1000, 1 / 240);
  lastMoveAt = now;
  if (freshGrab) {
    freshGrab = false;
    return;
  }
  const clamp = (v: number) => Math.max(-MAX_SPEED, Math.min(MAX_SPEED, v));
  cameraRig.velocity.x = clamp(cameraRig.velocity.x * 0.6 + (ax / dt) * 0.4);
  cameraRig.velocity.y = clamp(cameraRig.velocity.y * 0.6 + (ay / dt) * 0.4);
}

export function zoomBy(delta: number): void {
  if (!Number.isFinite(delta)) return;
  cameraRig.targetDistance = Math.max(
    MIN_DISTANCE,
    Math.min(MAX_DISTANCE, cameraRig.targetDistance - delta)
  );
}

/** Advance momentum and dolly smoothing. Frame-rate independent. */
export function stepRig(dt: number): void {
  const v = cameraRig.velocity;
  if (!cameraRig.held && (v.x !== 0 || v.y !== 0)) {
    spin(v.x * dt, v.y * dt);
    const decay = Math.exp(-FRICTION * dt);
    v.x *= decay;
    v.y *= decay;
    if (Math.hypot(v.x, v.y) < 0.01) v.x = v.y = 0;
  }
  cameraRig.distance += (cameraRig.targetDistance - cameraRig.distance) * (1 - Math.exp(-10 * dt));
}

function flyToOrientation(target: THREE.Quaternion, ms: number): void {
  cameraRig.velocity.x = cameraRig.velocity.y = 0;
  tweenManager.cancel('camera');
  const from = cameraRig.orientation.clone();
  tweenManager.run('camera', {
    ms,
    onUpdate: (t) => cameraRig.orientation.slerpQuaternions(from, target, t),
  });
}

/** Turn the world so the node faces the camera. */
export function flyToNode(id: string, ms = 700): void {
  const pos = positionsMap.get(id);
  if (!pos || pos.lengthSq() < 1e-4) return;
  const facing = pos.clone().normalize().applyQuaternion(cameraRig.orientation);
  const turn = new THREE.Quaternion().setFromUnitVectors(facing, AXIS_Z);
  flyToOrientation(turn.multiply(cameraRig.orientation), ms);
}

export function resetView(ms = 500): void {
  cameraRig.targetDistance = DEFAULT_DISTANCE;
  flyToOrientation(new THREE.Quaternion(), ms);
}
