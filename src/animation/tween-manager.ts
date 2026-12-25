import * as TWEEN from '@tweenjs/tween.js';

export type TweenTag = 'explode' | 'camera';

export interface TweenSpec {
  ms: number;
  delay?: number;
  easing?: (t: number) => number;
  /** Receives eased progress, 0 to 1. Always called with exactly 1 at the end. */
  onUpdate: (t: number) => void;
}

/**
 * Owns every tween. tween.js v25 only advances tweens that belong to a Group:
 * the global TWEEN.update() does nothing for ungrouped ones.
 */
class TweenManager {
  private groups = new Map<TweenTag, TWEEN.Group>();

  run(
    tag: TweenTag,
    { ms, delay = 0, easing = TWEEN.Easing.Cubic.Out, onUpdate }: TweenSpec
  ): void {
    let group = this.groups.get(tag);
    if (!group) {
      group = new TWEEN.Group();
      this.groups.set(tag, group);
    }
    const g = group;
    const state = { t: 0 };
    const tween = new TWEEN.Tween(state)
      .to({ t: 1 }, ms)
      .delay(delay)
      .easing(easing)
      .onUpdate(() => onUpdate(state.t))
      .onComplete(() => g.remove(tween));
    g.add(tween);
    tween.start(performance.now());
  }

  cancel(tag: TweenTag): void {
    this.groups.get(tag)?.removeAll();
  }

  cancelAll(): void {
    for (const g of this.groups.values()) g.removeAll();
  }

  update(time: number): void {
    for (const g of this.groups.values()) g.update(time);
  }
}

export const tweenManager = new TweenManager();

/** Resolves after `ms`. Timer based, so it completes even when frames are throttled. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
