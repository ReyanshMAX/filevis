/**
 * Fits the pinch to the user's hand and the reach to where they hold it. Takes about five
 * seconds: an open hand, then a pinch.
 */
import type { Pose } from './pose';

export interface Calibration {
  /** A pinch starts below this gap and ends above the other one, so it cannot flicker. */
  pinchBelow: number;
  releaseAbove: number;
  /** Height in the image that means the middle of the screen. */
  centreY: number;
}

const DEFAULT: Calibration = { pinchBelow: 0.38, releaseAbove: 0.62, centreY: 0.55 };
const SAVED_KEY = 'atlas:hand-calibration';
const HOLD_MS = 1500;

export type CalibrationStep = 'open' | 'pinch';

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

function load(): Calibration | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '') as Partial<Calibration>;
    const values = [saved.pinchBelow, saved.releaseAbove, saved.centreY];
    return values.every((v) => typeof v === 'number' && Number.isFinite(v))
      ? (saved as Calibration)
      : null;
  } catch {
    return null;
  }
}

let saved = load();

export function calibration(): Calibration {
  return saved ?? DEFAULT;
}

export function isCalibrated(): boolean {
  return saved !== null;
}

/** Feed it every pose of one hand. `done` is set once both steps have been held long enough. */
export class Calibrator {
  step: CalibrationStep = 'open';
  /** 0 to 1 through the current step. */
  progress = 0;
  done = false;
  private heldMs = 0;
  private lastAt = 0;
  private gaps: number[] = [];
  private heights: number[] = [];
  private openGap = 0;

  add(pose: Pose, at: number): void {
    const dt = Math.min(100, at - this.lastAt);
    this.lastAt = at;
    const holding = this.step === 'open' ? pose.open : !pose.fist && pose.gap < 0.6 * this.openGap;
    if (!holding) {
      // Forgive a bad frame, but not a hand that has moved on.
      this.heldMs = Math.max(0, this.heldMs - 2 * dt);
    } else {
      this.heldMs += dt;
      this.gaps.push(pose.gap);
      this.heights.push(pose.y);
    }
    this.progress = this.heldMs / HOLD_MS;
    if (this.heldMs < HOLD_MS) return;

    const gap = median(this.gaps);
    if (this.step === 'open') {
      this.openGap = gap;
      this.step = 'pinch';
    } else {
      saved = {
        pinchBelow: clamp(gap + 0.2 * (this.openGap - gap), 0.25, 0.55),
        releaseAbove: clamp(gap + 0.4 * (this.openGap - gap), 0.42, 0.85),
        centreY: clamp(median(this.heights), 0.4, 0.65),
      };
      localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
      this.done = true;
    }
    this.heldMs = this.progress = 0;
    this.gaps = [];
  }
}
