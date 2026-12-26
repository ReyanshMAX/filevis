/**
 * Fits the grip to the user's hand and the reach to where they hold it. Takes about five
 * seconds: an open hand, then a fist.
 */
import type { Pose } from './pose';

export interface Calibration {
  /** A hand closes above this curl and opens below the other one, so it cannot flicker. */
  closeAbove: number;
  openBelow: number;
  /** Height in the image that means the middle of the screen. */
  centreY: number;
}

const DEFAULT: Calibration = { closeAbove: 0.6, openBelow: 0.4, centreY: 0.6 };
const SAVED_KEY = 'atlas:hand-calibration';
const HOLD_MS = 1500;

export type CalibrationStep = 'open' | 'fist';

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

function load(): Calibration | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '') as Partial<Calibration>;
    const values = [saved.closeAbove, saved.openBelow, saved.centreY];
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
  private curls: number[] = [];
  private heights: number[] = [];
  private openCurl = 0;

  add(pose: Pose, at: number): void {
    const dt = Math.min(100, at - this.lastAt);
    this.lastAt = at;
    const holding = this.step === 'open' ? pose.curl < 0.35 : pose.curl > this.openCurl + 0.4;
    if (!holding) {
      // Forgive a bad frame, but not a hand that has moved on.
      this.heldMs = Math.max(0, this.heldMs - 2 * dt);
    } else {
      this.heldMs += dt;
      this.curls.push(pose.curl);
      this.heights.push(pose.y);
    }
    this.progress = this.heldMs / HOLD_MS;
    if (this.heldMs < HOLD_MS) return;

    const curl = median(this.curls);
    if (this.step === 'open') {
      this.openCurl = curl;
      this.step = 'fist';
    } else {
      const range = curl - this.openCurl;
      saved = {
        closeAbove: this.openCurl + 0.6 * range,
        openBelow: this.openCurl + 0.38 * range,
        centreY: clamp(median(this.heights), 0.4, 0.7),
      };
      localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
      this.done = true;
    }
    this.heldMs = this.progress = 0;
    this.curls = [];
  }
}
