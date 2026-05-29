import * as TWEEN from '@tweenjs/tween.js';

export type TweenTag = 'explode' | 'collapse' | 'rotate' | 'zoom' | 'hover';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTween = TWEEN.Tween<any>;

class TweenManager {
  private tweens = new Map<TweenTag, Set<AnyTween>>();

  private byTag(tag: TweenTag): Set<AnyTween> {
    if (!this.tweens.has(tag)) this.tweens.set(tag, new Set());
    return this.tweens.get(tag)!;
  }

  add(tag: TweenTag, tween: AnyTween): AnyTween {
    this.byTag(tag).add(tween);
    tween.onComplete(() => this.byTag(tag).delete(tween));
    tween.onStop(() => this.byTag(tag).delete(tween));
    tween.start();
    return tween;
  }

  cancel(tag: TweenTag) {
    for (const t of this.byTag(tag)) t.stop();
    this.byTag(tag).clear();
  }

  cancelAll() {
    for (const tag of this.tweens.keys()) this.cancel(tag as TweenTag);
  }

  update(time: number) {
    TWEEN.update(time);
  }
}

export const tweenManager = new TweenManager();
