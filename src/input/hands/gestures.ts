/**
 * Turns hands into scene commands, the same ones the mouse sends.
 *
 * - Pinch and drag: turn the scene. Letting go keeps the momentum.
 * - Quick pinch on a node: select it.
 * - Point at a node and hold still: select it, after it has charged up.
 * - Pinch with both hands, then spread: open the folder between them. Bring them together:
 *   go up. On empty space, spreading zooms.
 *
 * `ingest` takes detections at camera rate, `step` runs every drawn frame and smooths
 * between them, so the scene does not move in 30 Hz steps.
 */
import { cameraRig } from '../../scene/camera-rig';
import { nodeEmissive, nodeScales } from '../../scene/instance-overrides';
import { pickNode } from '../../scene/pick';
import { useAtlasStore } from '../../state/store';
import { TRUNCATED_ID, isContainer } from '../../state/types';
import type { Node } from '../../state/types';
import { commandBus } from '../command-bus';
import { calibration } from './calibration';
import { OneEuroFilter } from './one-euro-filter';
import type { Pose } from './pose';

/** A hand unseen this long is gone. Bridges a few missed detections. */
const LOST_MS = 250;
/** Farther than this between two detections, in image heights, is another hand. */
const JUMP = 0.45;
/** Screen heights moved per image height. The hand never has to reach the image's edge. */
const REACH = 1.7;
const CURSOR_TAU_MS = 28;
/** Aim from this long before the pinch closed: closing it moves the fingers. */
const AIM_BACK_MS = 120;
const AIM_SLACK_PX = 34;
const DRAG_START_PX = 26;
const TAP_MAX_MS = 700;
const TURN_GAIN = 1.25;
const POINT_SETTLE_MS = 200;
const DWELL_MS = 900;
/** Hand sizes the hands must move apart to open a folder, and at most together to go up. */
const SPREAD = 1.8;
/** Hands this close, in hand sizes, are touching. */
const TOUCHING = 0.9;

export class Hand {
  /** Cursor in viewport pixels. */
  x = 0;
  y = 0;
  pinching = false;
  pose: Pose;
  private targetX = 0;
  private targetY = 0;
  private filterX = new OneEuroFilter(1.4, 5);
  private filterY = new OneEuroFilter(1.4, 5);
  private filterGap = new OneEuroFilter(5, 4);
  private pointingSince: number | null = null;
  private aims: { at: number; id: string | null }[] = [];

  constructor(
    pose: Pose,
    aspect: number,
    public seenAt: number
  ) {
    this.pose = pose;
    this.see(pose, aspect, seenAt);
    this.x = this.targetX;
    this.y = this.targetY;
    // A hand that arrives closed has not pinched anything yet.
    this.pinching = false;
  }

  see(pose: Pose, aspect: number, at: number): void {
    const { pinchBelow, releaseAbove, centreY } = calibration();
    const height = window.innerHeight;
    this.seenAt = at;
    this.pose = { ...pose, size: this.pose.size + 0.15 * (pose.size - this.pose.size) };
    const x = this.filterX.filter(pose.x, at) - aspect / 2;
    const y = this.filterY.filter(pose.y, at) - centreY;
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
    this.targetX = clamp(window.innerWidth / 2 + x * REACH * height, window.innerWidth);
    this.targetY = clamp((0.5 + y * REACH) * height, height);

    const gap = this.filterGap.filter(pose.gap, at);
    if (this.pinching) this.pinching = gap < releaseAbove;
    else this.pinching = gap < pinchBelow && !pose.fist;
    if (!pose.pointing || this.pinching) this.pointingSince = null;
    else this.pointingSince ??= at;
  }

  follow(dt: number): void {
    const k = 1 - Math.exp(-dt / CURSOR_TAU_MS);
    this.x += k * (this.targetX - this.x);
    this.y += k * (this.targetY - this.y);
  }

  isPointing(now: number): boolean {
    return this.pointingSince !== null && now - this.pointingSince > POINT_SETTLE_MS;
  }

  aimAt(id: string | null, now: number): void {
    this.aims.push({ at: now, id });
    while (this.aims.length > 1 && this.aims[1].at < now - AIM_BACK_MS) this.aims.shift();
  }

  /** What it was aimed at just before now. */
  aimedAt(): string | null {
    return this.aims[0]?.id ?? null;
  }
}

type Mode =
  | { name: 'idle' }
  | { name: 'press'; hand: Hand; at: number; x: number; y: number; target: string | null }
  | { name: 'turn'; hand: Hand; x: number; y: number }
  | {
      name: 'two';
      hands: [Hand, Hand];
      startGap: number;
      size: number;
      target: Node | null;
      /** Zoom sent so far, so it can be taken back. */
      zoomed: number;
      progress: number;
    }
  /** Something was triggered. Nothing more until every pinch is let go. */
  | { name: 'spent' };

let hands: Hand[] = [];
let mode: Mode = { name: 'idle' };
let hovered: string | null = null;
let dwell: { id: string; since: number; spent: boolean } | null = null;
let charged: string | null = null;

/** For the on-screen display. Read once per frame, never kept. */
export const view = {
  hands: [] as readonly Hand[],
  label: 'No hands',
  /** 0 to 1 towards selecting by pointing. */
  dwell: 0,
  /** -1 (go up) to 1 (open) while both hands pinch, otherwise null. */
  spread: null as number | null,
};

export function ingest(poses: Pose[], aspect: number, at: number): void {
  hands = hands.filter((hand) => at - hand.seenAt < LOST_MS);
  // Match by position. The model's own left and right swap now and then.
  const pairs = poses.flatMap((pose) =>
    hands.map((hand) => ({
      pose,
      hand,
      away: Math.hypot(pose.x - hand.pose.x, pose.y - hand.pose.y),
    }))
  );
  pairs.sort((a, b) => a.away - b.away);
  const matched = new Set<Pose | Hand>();
  for (const { pose, hand, away } of pairs) {
    if (away > JUMP || matched.has(pose) || matched.has(hand)) continue;
    matched.add(pose).add(hand);
    hand.see(pose, aspect, at);
  }
  for (const pose of poses) {
    if (!matched.has(pose) && hands.length < 2) hands.push(new Hand(pose, aspect, at));
  }
}

function setHovered(id: string | null): void {
  // The mouse shares this state, so only speak up about a change of our own.
  if (id === hovered) return;
  hovered = id;
  commandBus.emit({ type: 'hover', nodeId: id });
}

/** Make a node swell and brighten as it is about to open. Transitions carry on from there. */
function charge(id: string | null, amount: number): void {
  if (useAtlasStore.getState().phase !== 'idle') {
    charged = null;
    return;
  }
  if (charged && charged !== id) {
    nodeScales.delete(charged);
    nodeEmissive.delete(charged);
  }
  charged = id;
  if (!id) return;
  nodeScales.set(id, 1 + 0.4 * amount);
  nodeEmissive.set(id, 1 + 1.6 * amount);
}

function select(id: string): void {
  commandBus.emit({ type: 'select', nodeId: id });
}

function gapBetween([a, b]: [Hand, Hand]): number {
  return Math.hypot(a.pose.x - b.pose.x, a.pose.y - b.pose.y);
}

function startTwoHands(pair: [Hand, Hand]): void {
  if (mode.name === 'press' || mode.name === 'turn') commandBus.emit({ type: 'release' });
  const [a, b] = pair;
  const canOpen = (n: Node) => isContainer(n) && n.id !== useAtlasStore.getState().currentRoot?.id;
  mode = {
    name: 'two',
    hands: pair,
    startGap: gapBetween(pair),
    size: (a.pose.size + b.pose.size) / 2,
    target: pickNode((a.x + b.x) / 2, (a.y + b.y) / 2, 0.22 * window.innerHeight, canOpen),
    zoomed: 0,
    progress: 0,
  };
  setHovered(mode.target?.id ?? null);
}

function stepTwoHands(two: Extract<Mode, { name: 'two' }>): void {
  const moved = (gapBetween(two.hands) - two.startGap) / two.size;
  const room = two.startGap / two.size - TOUCHING;
  const together = Math.min(SPREAD, Math.max(0.7, 0.75 * room));
  // Hands that start out touching cannot come any closer.
  const progress = moved > 0 ? moved / SPREAD : room > 0.7 ? moved / together : 0;
  // Follow the hands, but not in detection steps.
  two.progress += 0.35 * (progress - two.progress);

  const zoom = Math.max(-1, Math.min(two.target ? 1 : 3, two.progress)) * 1.6;
  commandBus.emit({ type: 'zoom', delta: zoom - two.zoomed });
  two.zoomed = zoom;
  charge(two.target?.id ?? null, Math.max(0, Math.min(1, two.progress)));

  if (progress >= 1 && two.target) {
    endTwoHands(two, true);
    select(two.target.id);
  } else if (progress <= -1) {
    endTwoHands(two, true);
    commandBus.emit({ type: 'back' });
  }
}

function endTwoHands(two: Extract<Mode, { name: 'two' }>, triggered: boolean): void {
  // Zooming on empty space is meant to stay. Anything else was only feedback.
  if (triggered || two.target || two.progress < 0) {
    commandBus.emit({ type: 'zoom', delta: -two.zoomed });
  }
  if (!triggered) charge(null, 0);
  mode = { name: 'spent' };
}

function stepPointing(now: number): void {
  for (const hand of hands) hand.aimAt(pickNode(hand.x, hand.y, AIM_SLACK_PX)?.id ?? null, now);
  const pointer = hands.find((hand) => hand.isPointing(now));
  const id = (pointer ?? hands[0])?.aimedAt() ?? null;
  setHovered(id);

  // Pointing at the centre is too easy to do by accident for it to go up a level.
  const target =
    pointer && id && id !== useAtlasStore.getState().currentRoot?.id && id !== TRUNCATED_ID
      ? id
      : null;
  if (!target) dwell = null;
  else if (dwell?.id !== target) dwell = { id: target, since: now, spent: false };
  const amount = dwell && !dwell.spent ? Math.min(1, (now - dwell.since) / DWELL_MS) : 0;
  view.dwell = amount;
  charge(amount > 0 && target ? target : null, amount);
  if (amount === 1 && dwell) {
    dwell.spent = true;
    view.dwell = 0;
    const node = useAtlasStore.getState().levelNodes.find((n) => n.id === target);
    if (node && !isContainer(node)) charge(null, 0);
    select(dwell.id);
  }
}

export function step(now: number, dt: number): void {
  hands = hands.filter((hand) => now - hand.seenAt < LOST_MS);
  for (const hand of hands) hand.follow(dt);
  const pinching = hands.filter((hand) => hand.pinching);
  view.dwell = 0;

  if (mode.name === 'spent' && pinching.length === 0) mode = { name: 'idle' };
  if (pinching.length === 2 && mode.name !== 'two' && mode.name !== 'spent') {
    dwell = null;
    startTwoHands([pinching[0], pinching[1]]);
  }

  switch (mode.name) {
    case 'two':
      if (mode.hands.every((hand) => pinching.includes(hand))) stepTwoHands(mode);
      else endTwoHands(mode, false);
      break;

    case 'idle':
      if (pinching.length === 1) {
        const [hand] = pinching;
        mode = { name: 'press', hand, at: now, x: hand.x, y: hand.y, target: hand.aimedAt() };
        dwell = null;
        charge(null, 0);
        commandBus.emit({ type: 'grab' });
      } else {
        stepPointing(now);
      }
      break;

    case 'press': {
      const { hand, target } = mode;
      if (!pinching.includes(hand)) {
        commandBus.emit({ type: 'release' });
        // A hand that left the picture has not let go of anything.
        const tapped = hands.includes(hand) && now - mode.at < TAP_MAX_MS;
        mode = { name: 'idle' };
        if (tapped && target) select(target);
      } else if (Math.hypot(hand.x - mode.x, hand.y - mode.y) > DRAG_START_PX) {
        mode = { name: 'turn', hand, x: hand.x, y: hand.y };
        setHovered(null);
      }
      break;
    }

    case 'turn': {
      const { hand } = mode;
      if (!pinching.includes(hand)) {
        commandBus.emit({ type: 'release' });
        mode = { name: 'idle' };
        break;
      }
      const dx = (hand.x - mode.x) * TURN_GAIN;
      const dy = (hand.y - mode.y) * TURN_GAIN;
      if (Math.hypot(dx, dy) > 0.2) {
        commandBus.emit({ type: 'rotate', dx, dy });
        mode.x = hand.x;
        mode.y = hand.y;
      }
      break;
    }
  }
  report(now);
}

function report(now: number): void {
  view.hands = hands;
  view.spread = mode.name === 'two' ? Math.max(-1, Math.min(1, mode.progress)) : null;
  if (mode.name === 'two') {
    if (mode.progress < -0.15) view.label = 'Closing';
    else view.label = mode.target ? `Spread to open ${mode.target.label}` : 'Zooming';
  } else if (mode.name === 'turn') view.label = 'Turning';
  else if (mode.name === 'press') view.label = 'Pinch';
  else if (hands.length === 0) view.label = 'No hands';
  else if (hands.some((hand) => hand.isPointing(now))) view.label = 'Pointing';
  else view.label = 'Ready';
}

/** Let go of everything, for when tracking stops or calibration takes over. */
export function reset(): void {
  if (mode.name === 'two') endTwoHands(mode, false);
  else if (mode.name === 'press' || mode.name === 'turn') commandBus.emit({ type: 'release' });
  charge(null, 0);
  if (cameraRig.held) commandBus.emit({ type: 'release' });
  setHovered(null);
  mode = { name: 'idle' };
  dwell = null;
  hands = [];
  view.hands = hands;
  view.spread = null;
  view.dwell = 0;
  view.label = 'No hands';
}
