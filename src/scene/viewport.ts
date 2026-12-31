/**
 * The part of the window the panels leave free. Panels reserve space at a side; the camera,
 * the labels and picking all read the shift from here, so they agree on where a node is.
 */
import { reducedMotion } from '../animation/reduced-motion';
import { SPHERE_RADIUS } from '../layout/spherical-force';

export type Side = 'left' | 'right';

/** Vertical field of view, in degrees. */
export const FOV = 62;
export const DEFAULT_DISTANCE = 11.5;
/** The scene moves back this much at most. The rest of a narrow area is for the user to turn. */
const MAX_BACK = 1.65;
/** Room for the names beside the outermost nodes, in pixels. */
const NAME_ROOM = 44;
/** How fast the scene follows a panel, per second. */
const GLIDE = 7;

const reservations = new Map<string, { side: Side; px: number }>();
const listeners = new Set<() => void>();

/** Keep `px` pixels at a side for a panel, measured from the window edge. Returns the undo. */
export function reserve(name: string, side: Side, px: number): () => void {
  const reservation = { side, px };
  const before = reservations.get(name);
  reservations.set(name, reservation);
  // Panels reserve again whenever they are measured. Mostly nothing has changed.
  if (before?.side !== side || before.px !== px) for (const listener of listeners) listener();
  return () => {
    // A panel may have reserved again under the same name before this runs.
    if (reservations.get(name) !== reservation) return;
    reservations.delete(name);
    for (const listener of listeners) listener();
  };
}

/** Pixels taken at a side by its widest panel. */
export function reserved(side: Side): number {
  let widest = 0;
  for (const r of reservations.values()) if (r.side === side) widest = Math.max(widest, r.px);
  return widest;
}

/** Called after the free area changed, before the scene has moved. */
export function onReserve(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How far the centre of the scene is from the centre of the window now, in pixels. */
export const sceneShift = { x: 0 };

/** The camera is this many times farther away than the user's zoom says. */
export const pullBack = { now: 1 };

/** Pixels per unit of size at one unit from the camera. */
export function focalLength(): number {
  return window.innerHeight / 2 / Math.tan((FOV * Math.PI) / 360);
}

export function freeWidth(): number {
  return Math.max(0, window.innerWidth - reserved('left') - reserved('right'));
}

/** How far back the camera goes to fit the sphere and its names into the free area. */
export function pullBackGoal(): number {
  if (reservations.size === 0) return 1;
  const slope = Math.max(0.01, (freeWidth() / 2 - NAME_ROOM) / focalLength());
  const distance = SPHERE_RADIUS / Math.sin(Math.atan(slope));
  return Math.min(MAX_BACK, Math.max(1, distance / DEFAULT_DISTANCE));
}

let started = false;

/** Move towards the middle of the free area. Call once per frame. */
export function stepViewport(dt: number): void {
  const x = (reserved('left') - reserved('right')) / 2;
  const back = pullBackGoal();
  // The panels that are there from the start are not worth a movement.
  const k = !started || reducedMotion() ? 1 : 1 - Math.exp(-GLIDE * dt);
  started = true;
  sceneShift.x += (x - sceneShift.x) * k;
  pullBack.now += (back - pullBack.now) * k;
  if (Math.abs(x - sceneShift.x) < 0.1) sceneShift.x = x;
  if (Math.abs(back - pullBack.now) < 0.0005) pullBack.now = back;
}
