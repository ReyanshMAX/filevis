/**
 * Turns hands into scene commands, the same ones the mouse sends. A closed fist holds on.
 *
 * - Close and drag: turn the scene. Letting go keeps the momentum.
 * - Close on a node and open again: select it. Moving away first cancels.
 * - The same on the file whose details are showing, or on its panel: open it in its app.
 * - Close both hands, then spread: open the folder between them. Bring them together:
 *   go up. On empty space, spreading zooms.
 *
 * `ingest` takes detections at camera rate, `step` runs every drawn frame and smooths
 * between them, so the scene does not move in 30 Hz steps.
 */
import { cameraRig } from '../../scene/camera-rig';
import { nodeEmissive, nodeScales } from '../../scene/instance-overrides';
import { pickNode } from '../../scene/pick';
import { isOpenable } from '../../state/open-externally';
import { useShell } from '../../state/shell';
import { useAtlasStore } from '../../state/store';
import { isContainer } from '../../state/types';
import type { Node } from '../../state/types';
import { commandBus } from '../command-bus';
import { calibration } from './calibration';
import { OneEuroFilter } from './one-euro-filter';
import type { Pose } from './pose';

/** A hand unseen this long is gone. Hands blur while they close, and are often missed then. */
const LOST_MS = 500;
/** Fists are missed more often than open hands, and losing one drops what it holds. */
const LOST_CLOSED_MS = 700;
/** Farther than this between two detections, in image heights, is another hand. */
const JUMP = 0.45;
/** Two detections closer than this, in hand sizes, are the same hand seen twice. */
const SAME_HAND = 0.4;
/** Detections in a row it takes to believe that a hand closed or opened. */
const AGREE = 2;
/** With detections this far apart, waiting for a second one is felt. A clear one is enough. */
const SLOW_MS = 80;
const CLEAR = 0.2;
/** Screen heights moved per image height. The hand never has to reach the image's edge. */
const REACH = 1.7;
const CURSOR_TAU_MS = 28;
/** Look back at most this far for what a hand aimed at before it began to close. */
const CLOSING_MS = 500;
const AIM_SLACK_PX = 55;
const DRAG_START_PX = 45;
const TAP_MAX_MS = 1500;
/** A fist this soon after a file was shown is the same one, badly seen, not a second one. */
const AGAIN_MS = 180;
/** Apps take a while to show up. Closing again meanwhile must not open a second one. */
const REOPEN_MS = 2500;
/** Closing a hand on a scene that turns faster than this, in rad/s, only stops it. */
const STILL = 0.25;
const TURN_GAIN = 1.25;
/** Hand sizes the hands must move apart to open a folder, and at most together to go up. */
const SPREAD = 1.8;
/** Hands this close, in hand sizes, are touching. */
const TOUCHING = 1.1;

interface Aim {
  at: number;
  id: string | null;
  x: number;
  y: number;
  curl: number;
}

/** The file whose details are showing, if it can be opened in an app. */
function shownFile(): Node | null {
  const { detailNode } = useAtlasStore.getState();
  return detailNode?.node_type === 'file' && isOpenable(detailNode) ? detailNode : null;
}

/** The details panel stands for its file, and covers whatever is behind it. */
function fileOfPanelAt(x: number, y: number): string | null {
  const file = shownFile();
  const box = file && document.querySelector('.detail')?.getBoundingClientRect();
  const inside = box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  return inside ? file.id : null;
}

/** Where a hand has just shown a file. */
let stayed: { hand: Hand; id: string; x: number; y: number } | null = null;

/**
 * The file a hand has just shown, for as long as the hand stays where it was. Its panel makes
 * the scene move over, and closing the hand again must not take whatever came by instead.
 */
function fileStayedOn(hand: Hand): string | null {
  if (stayed?.hand !== hand) return null;
  const { id, x, y } = stayed;
  const isShown = useAtlasStore.getState().detailNode?.id === id;
  if (isShown && Math.hypot(hand.x - x, hand.y - y) < DRAG_START_PX) return id;
  stayed = null;
  return null;
}

export class Hand {
  /** Cursor in viewport pixels. */
  x = 0;
  y = 0;
  closed = false;
  pose: Pose;
  /** What it is aimed at now. */
  aim: string | null = null;
  private targetX = 0;
  private targetY = 0;
  private filterX = new OneEuroFilter(1.4, 5);
  private filterY = new OneEuroFilter(1.4, 5);
  /** A hand that arrives as a fist holds nothing until it has been open. */
  private ready = false;
  private disagreed = 0;
  private aims: Aim[] = [];

  constructor(
    pose: Pose,
    aspect: number,
    public seenAt: number
  ) {
    this.pose = pose;
    this.see(pose, aspect, seenAt);
    this.x = this.targetX;
    this.y = this.targetY;
  }

  see(pose: Pose, aspect: number, at: number): void {
    const { closeAbove, openBelow, centreY } = calibration();
    const height = window.innerHeight;
    const slow = at - this.seenAt > SLOW_MS;
    this.seenAt = at;
    this.pose = { ...pose, size: this.pose.size + 0.15 * (pose.size - this.pose.size) };
    const x = this.filterX.filter(pose.x, at) - aspect / 2;
    const y = this.filterY.filter(pose.y, at) - centreY;
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
    this.targetX = clamp(window.innerWidth / 2 + x * REACH * height, window.innerWidth);
    this.targetY = clamp((0.5 + y * REACH) * height, height);

    this.ready ||= pose.curl < openBelow;
    const changed = this.closed ? pose.curl < openBelow : this.ready && pose.curl > closeAbove;
    const clear = this.closed ? pose.curl < openBelow - CLEAR : pose.curl > closeAbove + CLEAR;
    this.disagreed = changed ? this.disagreed + 1 : 0;
    if (this.disagreed < (slow && clear ? 1 : AGREE)) return;
    this.closed = !this.closed;
    this.disagreed = 0;
  }

  follow(dt: number): void {
    const k = 1 - Math.exp(-dt / CURSOR_TAU_MS);
    this.x += k * (this.targetX - this.x);
    this.y += k * (this.targetY - this.y);
  }

  isLost(now: number): boolean {
    return now - this.seenAt >= (this.closed ? LOST_CLOSED_MS : LOST_MS);
  }

  takeAim(now: number): void {
    this.aim =
      fileStayedOn(this) ??
      fileOfPanelAt(this.x, this.y) ??
      pickNode(this.x, this.y, AIM_SLACK_PX, { keep: this.aim })?.id ??
      null;
    this.aims.push({ at: now, id: this.aim, x: this.x, y: this.y, curl: this.pose.curl });
    while (this.aims[0].at < now - CLOSING_MS) this.aims.shift();
  }

  /** What it was aimed at when it began to close. Closing nudges the hand off small targets. */
  aimBeforeClosing(): string | null {
    const flattest = Math.min(...this.aims.map((aim) => aim.curl));
    const before = [...this.aims].reverse().find((aim) => aim.curl <= flattest + 0.12);
    // A hand that has travelled since then meant where it is now.
    const nudged = before && Math.hypot(before.x - this.x, before.y - this.y) < DRAG_START_PX;
    return nudged ? before.id : this.aim;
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
  /** Something was triggered. Nothing more until every hand has opened. */
  | { name: 'spent' }
  /** A window is open over the scene. */
  | { name: 'blocked' };

let hands: Hand[] = [];
let mode: Mode = { name: 'idle' };
let hovered: string | null = null;
/** The hand that aims. */
let lead: Hand | null = null;
let charged: string | null = null;
/** A hand that closed before this opens nothing in an app. */
let openFrom = 0;

/** For the on-screen display. Read once per frame, never kept. */
export const view = {
  hands: [] as readonly Hand[],
  label: 'No hands',
  /** The node a hand is aimed at or holding. */
  target: null as { node: Node; held: boolean } | null,
  /** -1 (go up) to 1 (open) while both hands are closed, otherwise null. */
  spread: null as number | null,
};

export function ingest(seen: Pose[], aspect: number, at: number): void {
  hands = hands.filter((hand) => !hand.isLost(at));
  const poses = seen.filter((pose, i) =>
    seen
      .slice(0, i)
      .every((other) => Math.hypot(pose.x - other.x, pose.y - other.y) > SAME_HAND * other.size)
  );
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
  // The mouse shares this state: only clear what a hand has set.
  const same = id === null ? hovered === null : id === useAtlasStore.getState().hoveredId;
  hovered = id;
  if (!same) commandBus.emit({ type: 'hover', nodeId: id });
}

function nodeById(id: string | null): Node | null {
  if (!id) return null;
  const { currentRoot, currentNodes, detailNode } = useAtlasStore.getState();
  return [currentRoot, detailNode, ...currentNodes].find((n) => n?.id === id) ?? null;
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

/** Opening a folder carries on from the charge. Everything else leaves the node as it was. */
function select(node: Node): void {
  if (!isContainer(node) || node.id === useAtlasStore.getState().currentRoot?.id) charge(null, 0);
  commandBus.emit({ type: 'select', nodeId: node.id });
}

/** A hand closed on a node at `closedAt` and has opened again. */
function letGoOn(node: Node, hand: Hand, closedAt: number, now: number): void {
  if (node.id !== shownFile()?.id) {
    select(node);
    stayed = { hand, id: node.id, x: hand.x, y: hand.y };
    openFrom = now + AGAIN_MS;
    return;
  }
  charge(null, 0);
  if (closedAt < openFrom) return;
  commandBus.emit({ type: 'open', nodeId: node.id });
  openFrom = now + REOPEN_MS;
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
    target: pickNode((a.x + b.x) / 2, (a.y + b.y) / 2, 0.22 * window.innerHeight, {
      accept: canOpen,
    }),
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
    select(two.target);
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

/** The raised hand aims, not one resting lower down. Close calls stay with the same hand. */
function chooseLead(): Hand | null {
  const height = (hand: Hand) => hand.pose.y - (hand === lead ? 0.15 : 0);
  return hands.reduce<Hand | null>((a, b) => (a && height(a) <= height(b) ? a : b), null);
}

export function step(now: number, dt: number): void {
  hands = hands.filter((hand) => !hand.isLost(now));
  for (const hand of hands) hand.follow(dt);
  const closed = hands.filter((hand) => hand.closed);

  // The scene is out of reach behind the start screen and the help.
  const { start, help } = useShell.getState();
  if (start || help) {
    if (mode.name !== 'blocked') {
      const turning = mode.name === 'turn';
      letGo();
      // Letting go keeps the momentum. A grab stops it.
      if (turning) for (const type of ['grab', 'release'] as const) commandBus.emit({ type });
      mode = { name: 'blocked' };
    }
    report();
    return;
  }
  if (mode.name === 'blocked') mode = { name: 'spent' };

  if (mode.name === 'spent' && closed.length === 0) mode = { name: 'idle' };
  if (closed.length === 2 && mode.name !== 'two' && mode.name !== 'spent') {
    charge(null, 0);
    startTwoHands([closed[0], closed[1]]);
  }

  switch (mode.name) {
    case 'two':
      if (mode.hands.every((hand) => closed.includes(hand))) stepTwoHands(mode);
      else endTwoHands(mode, false);
      break;

    case 'idle': {
      const [hand] = closed;
      if (hand) {
        const { velocity } = cameraRig;
        const still = Math.hypot(velocity.x, velocity.y) < STILL;
        const target = still ? hand.aimBeforeClosing() : null;
        mode = { name: 'press', hand, at: now, x: hand.x, y: hand.y, target };
        lead = hand;
        setHovered(target);
        commandBus.emit({ type: 'grab' });
      } else {
        for (const open of hands) open.takeAim(now);
        lead = chooseLead();
        setHovered(lead?.aim ?? null);
      }
      break;
    }

    case 'press': {
      const { hand, at } = mode;
      const held = now - at;
      const target = held < TAP_MAX_MS ? nodeById(mode.target) : null;
      if (!closed.includes(hand)) {
        commandBus.emit({ type: 'release' });
        mode = { name: 'idle' };
        // A hand that left the picture has not let go of anything.
        if (target && hands.includes(hand)) letGoOn(target, hand, at, now);
        else charge(null, 0);
      } else if (Math.hypot(hand.x - mode.x, hand.y - mode.y) > DRAG_START_PX) {
        mode = { name: 'turn', hand, x: hand.x, y: hand.y };
        charge(null, 0);
        setHovered(null);
      } else {
        setHovered(target?.id ?? null);
        charge(target?.id ?? null, 0.6 * Math.min(1, held / 150));
      }
      break;
    }

    case 'turn': {
      const { hand } = mode;
      if (!closed.includes(hand)) {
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
  report();
}

/** What closing and opening a hand on a node does. */
function effectOn(node: Node): string {
  if (node.id === useAtlasStore.getState().currentRoot?.id) return 'go up';
  if (node.id === shownFile()?.id) return `open ${node.label} in its app`;
  return `${isContainer(node) ? 'open' : 'show'} ${node.label}`;
}

function report(): void {
  view.hands = hands;
  view.spread = mode.name === 'two' ? Math.max(-1, Math.min(1, mode.progress)) : null;
  const node = mode.name === 'two' ? mode.target : nodeById(hovered);
  view.target = node && { node, held: mode.name !== 'idle' };
  if (mode.name === 'two') {
    if (mode.progress < -0.15) view.label = 'Closing';
    else view.label = node ? `Spread to open ${node.label}` : 'Zooming';
  } else if (mode.name === 'turn') view.label = 'Turning';
  else if (mode.name === 'press') {
    view.label = node ? `Let go to ${effectOn(node)}` : 'Holding';
  } else if (hands.length === 0) view.label = 'No hands';
  else if (mode.name === 'blocked') view.label = 'Close the window over the scene first';
  else if (!node) view.label = 'Ready';
  else view.label = `Close your hand to ${effectOn(node)}`;
}

/** End what the hands are doing without its effect. */
function letGo(): void {
  if (mode.name === 'two') endTwoHands(mode, false);
  else if (mode.name === 'press' || mode.name === 'turn') commandBus.emit({ type: 'release' });
  charge(null, 0);
  if (cameraRig.held) commandBus.emit({ type: 'release' });
  setHovered(null);
}

/** Let go of everything, for when tracking stops or calibration takes over. */
export function reset(): void {
  letGo();
  mode = { name: 'idle' };
  stayed = null;
  lead = null;
  hands = [];
  view.hands = hands;
  view.spread = null;
  view.target = null;
  view.label = 'No hands';
}
