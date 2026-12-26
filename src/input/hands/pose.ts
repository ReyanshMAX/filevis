/** What one hand is doing, from its 21 points. */
import type { HandSample, Point } from './types';

const WRIST = 0;
const MIDDLE_KNUCKLE = 9;
/** Index, middle, ring and little finger. Each has its joint one point on and its tip three on. */
const KNUCKLES = [5, 9, 13, 17];

export interface Pose {
  /** Middle of the palm, which stays put while the fingers close. Mirrored; in image heights. */
  x: number;
  y: number;
  /** Size of the hand in the image, in image heights. */
  size: number;
  /** 0 for an open hand, 1 for a fist. The thumb does not count. */
  curl: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Degrees the finger turns at its first joint. */
function bend(knuckle: Point, joint: Point, tip: Point): number {
  const [ax, ay, az] = [joint.x - knuckle.x, joint.y - knuckle.y, joint.z - knuckle.z];
  const [bx, by, bz] = [tip.x - joint.x, tip.y - joint.y, tip.z - joint.z];
  const cos = (ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz));
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/**
 * Measured on photos: a loosely open finger bends about 35 degrees and reaches 1.6 times as far
 * from the wrist as its knuckle. A curled one bends about 107 and reaches 0.9 times as far.
 */
function fingerCurl(p: Point[], knuckle: number): number {
  const reach = distance(p[WRIST], p[knuckle + 3]) / distance(p[WRIST], p[knuckle]);
  const turned = bend(p[knuckle], p[knuckle + 1], p[knuckle + 3]);
  return (clamp01((1.6 - reach) / 0.65) + clamp01((turned - 35) / 65)) / 2;
}

export function readPose({ landmarks, world }: HandSample, aspect: number): Pose {
  const flat = (a: number, b: number) =>
    Math.hypot((landmarks[a].x - landmarks[b].x) * aspect, landmarks[a].y - landmarks[b].y);
  const palm = [WRIST, ...KNUCKLES].map((i) => landmarks[i]);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const curls = KNUCKLES.map((knuckle) => fingerCurl(world, knuckle));
  const [index] = curls;
  curls.sort((a, b) => a - b);
  return {
    x: (1 - mean(palm.map((p) => p.x))) * aspect,
    y: mean(palm.map((p) => p.y)),
    // Whichever is seen less edge-on.
    size: Math.max(flat(WRIST, MIDDLE_KNUCKLE), 1.15 * flat(KNUCKLES[0], KNUCKLES[3])),
    // The middle two of four, so one finger seen wrongly changes little. But a straight index
    // finger is pointing, not a fist.
    curl: Math.min((curls[1] + curls[2]) / 2, index + 0.25),
  };
}
