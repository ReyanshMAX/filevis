const alpha = (dt: number, cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

/**
 * One Euro filter: smooths hard while a value is nearly still, and barely while it moves
 * fast. `minCutoff` (Hz) sets how still "still" looks, `beta` how soon it lets go.
 */
export class OneEuroFilter {
  private value: number | null = null;
  private speed = 0;
  private at = 0;

  constructor(
    private minCutoff: number,
    private beta: number
  ) {}

  /** `at` in milliseconds. */
  filter(x: number, at: number): number {
    const dt = (at - this.at) / 1000;
    this.at = at;
    if (this.value === null || dt <= 0) return (this.value = x);
    const speed = (x - this.value) / dt;
    this.speed += alpha(dt, 1) * (speed - this.speed);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.speed);
    return (this.value += alpha(dt, cutoff) * (x - this.value));
  }

  reset(): void {
    this.value = null;
    this.speed = 0;
  }
}
