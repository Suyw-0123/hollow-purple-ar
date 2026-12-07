import type { Vec3 } from '../gesture/features';

export interface OneEuroParams {
  /** Cutoff frequency (Hz) when the signal is still. */
  minCutoff: number;
  /** Cutoff increase per unit of speed. */
  beta: number;
  /** Cutoff frequency (Hz) for the speed estimate. */
  dCutoff: number;
}

function smoothingFactor(dt: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}

/**
 * One Euro Filter (Casiez et al., CHI 2012): a low-pass filter whose cutoff rises
 * with speed, so a still hand is steady while a fast hand barely lags.
 */
export class OneEuroFilter {
  private value: number | null = null;
  private raw = 0;
  private speed = 0;
  private time = 0;

  /**
   * @param x      New sample.
   * @param t      Sample time in seconds.
   * @param speedScale  Multiplies the speed before it adjusts the cutoff, so one set
   *    of parameters works at any scale (e.g. 1 / palm size gives palms per second).
   */
  filter(x: number, t: number, p: OneEuroParams, speedScale = 1): number {
    if (this.value === null) {
      this.value = x;
      this.raw = x;
      this.speed = 0;
      this.time = t;
      return x;
    }
    const dt = t - this.time;
    if (dt <= 0) return this.value;
    this.time = t;

    const rawSpeed = ((x - this.raw) / dt) * speedScale;
    this.raw = x;
    this.speed += smoothingFactor(dt, p.dCutoff) * (rawSpeed - this.speed);

    const cutoff = p.minCutoff + p.beta * Math.abs(this.speed);
    this.value += smoothingFactor(dt, cutoff) * (x - this.value);
    return this.value;
  }

  reset(): void {
    this.value = null;
  }
}

/** One Euro Filter on every coordinate of a landmark list. */
export class LandmarkSmoother {
  private filters: OneEuroFilter[] = [];

  /**
   * @param scale  Size of the hand in the same units as the points (e.g. palm size),
   *    so speeds are measured in hand sizes per second.
   */
  apply(points: readonly Vec3[], t: number, params: OneEuroParams, scale: number): Vec3[] {
    while (this.filters.length < points.length * 3) this.filters.push(new OneEuroFilter());
    const speedScale = scale > 0 ? 1 / scale : 1;
    const f = this.filters;
    return points.map((p, i) => ({
      x: f[i * 3].filter(p.x, t, params, speedScale),
      y: f[i * 3 + 1].filter(p.y, t, params, speedScale),
      z: f[i * 3 + 2].filter(p.z, t, params, speedScale),
    }));
  }

  /** Forget the history, e.g. after the hand was lost, so it does not glide in from its old position. */
  reset(): void {
    for (const filter of this.filters) filter.reset();
  }
}
