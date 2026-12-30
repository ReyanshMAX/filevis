import * as THREE from 'three';
import { reducedMotion } from '../animation/reduced-motion';
import { tweenManager } from '../animation/tween-manager';
import type { View } from '../layout/front-view';
import { positionsMap } from './positions-map';
import { DEFAULT_DISTANCE, pullBack } from './viewport';

/**
 * Single source of truth for the view: how the world is turned, momentum and dolly.
 *
 * The world turns around its own axis (yaw) and tilts towards the viewer (pitch), never
 * sideways, so up stays up.
 *
 * Deliberately outside zustand. It changes every frame, and keeping it in the
 * store re-rendered every subscriber at frame rate.
 */
const MIN_DISTANCE = 6.2; // just outside the node sphere (radius 5)
const MAX_DISTANCE = 24;
const RADIANS_PER_PIXEL = 0.005;
/** Momentum decay per second. Higher stops sooner. */
const FRICTION = 2.6;
const MAX_SPEED = 6; // rad/s
/** Short of straight up and down, where turning would only spin the picture. */
const MAX_PITCH = THREE.MathUtils.degToRad(80);

export const cameraRig = {
  yaw: 0,
  pitch: 0,
  /** Yaw and pitch as one rotation, for whoever needs positions on screen. Only written here. */
  orientation: new THREE.Quaternion(),
  distance: DEFAULT_DISTANCE,
  targetDistance: DEFAULT_DISTANCE,
  /** rad/s about the screen's x and y axes */
  velocity: { x: 0, y: 0 },
  held: false,
};

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
/** Where the open level is seen from when it opens, and after a reset. */
let front: View = { yaw: 0, pitch: 0 };
/** Where a flight is going, while there is one. */
let heading: View | null = null;
let lastMoveAt = 0;
/** The first move after a grab has no earlier sample to measure speed from. */
let freshGrab = false;

/** The same angle within half a turn of zero. */
function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** A view as one rotation. */
export function orientationOf({ yaw, pitch }: View, out = new THREE.Quaternion()) {
  return out.setFromAxisAngle(AXIS_X, pitch).multiply(_q.setFromAxisAngle(AXIS_Y, yaw));
}

/** The view a rotation from `orientationOf` stands for. */
export function viewOf(q: THREE.Quaternion): View {
  return { yaw: wrap(2 * Math.atan2(q.y, q.w)), pitch: wrap(2 * Math.atan2(q.x, q.w)) };
}

function look({ yaw, pitch }: View): void {
  cameraRig.yaw = wrap(yaw);
  cameraRig.pitch = THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH);
  orientationOf(cameraRig, cameraRig.orientation);
}

function spin(ax: number, ay: number): void {
  look({ yaw: cameraRig.yaw + ay, pitch: cameraRig.pitch + ax });
  // Nothing to coast on once it can't tilt any further.
  if (Math.abs(cameraRig.pitch) === MAX_PITCH) cameraRig.velocity.x = 0;
}

/** How far the camera is from the centre: what the user asked for, and room for the panels. */
export function eyeDistance(): number {
  return cameraRig.distance * pullBack.now;
}

/** Start of a drag, from mouse or hand. Stops momentum and any camera flight. */
export function grab(): void {
  cameraRig.held = true;
  cameraRig.velocity.x = 0;
  cameraRig.velocity.y = 0;
  freshGrab = true;
  heading = null;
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

/** Turn to a view by yaw and pitch, the short way round. */
export function turnTo(view: View, ms: number): void {
  cameraRig.velocity.x = cameraRig.velocity.y = 0;
  tweenManager.cancel('camera');
  const from = { yaw: cameraRig.yaw, pitch: cameraRig.pitch };
  const turn = wrap(view.yaw - from.yaw);
  const to = { ...view };
  heading = to;
  tweenManager.run('camera', {
    ms: reducedMotion() ? 1 : ms,
    onUpdate: (t) => {
      if (t < 1) {
        look({ yaw: from.yaw + turn * t, pitch: from.pitch + (to.pitch - from.pitch) * t });
        return;
      }
      look(to);
      heading = null;
    },
  });
}

/** The view a level opens with. It is turned to unless the user is turning the scene. */
export function openAt(view: View, ms: number): void {
  front = view;
  if (!cameraRig.held) turnTo(view, ms);
}

/** What `resetView` goes back to, for a level that opens with another view. */
export function setFront(view: View): void {
  front = view;
}

/** The view the scene is in, or will be in once it has finished turning. */
export function finalView(): View {
  return heading ?? { yaw: cameraRig.yaw, pitch: cameraRig.pitch };
}

/**
 * Turn the world so the node faces the camera, a little above the centre: both can be seen,
 * and their names read.
 */
export function flyToNode(id: string, ms = 700): void {
  const pos = positionsMap.get(id);
  if (!pos || pos.lengthSq() < 1e-4) return;
  const flat = Math.hypot(pos.x, pos.z);
  // At a pole every yaw is as good. Keep this one.
  const yaw = flat < 1e-3 ? cameraRig.yaw : -Math.atan2(pos.x, pos.z);
  // Closer up the same angle is farther on screen.
  const above = Math.min(0.22, 0.034 * Math.max(0, cameraRig.targetDistance * pullBack.now - 5));
  turnTo(
    { yaw, pitch: THREE.MathUtils.clamp(Math.atan2(pos.y, flat) - above, -MAX_PITCH, MAX_PITCH) },
    ms
  );
}

export function resetView(ms = 500): void {
  cameraRig.targetDistance = DEFAULT_DISTANCE;
  turnTo(front, ms);
}
