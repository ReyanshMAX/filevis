/** What one hand is doing, from its 21 points. */
import type { HandSample, Point } from './types';

const WRIST = 0;
const THUMB_TIP = 4;
const INDEX = { knuckle: 5, tip: 8 };
const MIDDLE = { knuckle: 9, tip: 12 };
const RING = { knuckle: 13, tip: 16 };
const PINKY = { knuckle: 17, tip: 20 };

export interface Pose {
  /** Between thumb and index tips, where a pinch takes hold. Mirrored; both axes in image heights. */
  x: number;
  y: number;
  /** Size of the hand in the image, in image heights. */
  size: number;
  /** Gap between thumb and index tips, in palm widths. Does not depend on the distance to the camera. */
  gap: number;
  /** Curled into a fist, where the fingertips meet without a pinch. */
  fist: boolean;
  /** Index finger out, the others curled. */
  pointing: boolean;
  /** All fingers out. */
  open: boolean;
  confidence: number;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** How far a finger reaches from the wrist: about 1.8 when straight, 1 when curled. */
function reach(p: Point[], finger: { knuckle: number; tip: number }): number {
  return distance(p[WRIST], p[finger.tip]) / distance(p[WRIST], p[finger.knuckle]);
}

export function readPose({ landmarks, world, confidence }: HandSample, aspect: number): Pose {
  const flat = (a: number, b: number) =>
    Math.hypot((landmarks[a].x - landmarks[b].x) * aspect, landmarks[a].y - landmarks[b].y);
  const index = reach(world, INDEX);
  const others = [MIDDLE, RING, PINKY].map((finger) => reach(world, finger));
  return {
    x: (1 - (landmarks[THUMB_TIP].x + landmarks[INDEX.tip].x) / 2) * aspect,
    y: (landmarks[THUMB_TIP].y + landmarks[INDEX.tip].y) / 2,
    // Whichever is seen less edge-on.
    size: Math.max(flat(WRIST, MIDDLE.knuckle), 1.15 * flat(INDEX.knuckle, PINKY.knuckle)),
    gap:
      distance(world[THUMB_TIP], world[INDEX.tip]) /
      distance(world[INDEX.knuckle], world[PINKY.knuckle]),
    fist: index < 1.1,
    pointing: index > 1.5 && others[0] < 1.35 && others[1] < 1.35,
    open: index > 1.5 && others.every((r) => r > 1.45),
    confidence,
  };
}
