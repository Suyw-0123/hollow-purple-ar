import type { Config } from '../config';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 extends Vec2 {
  z: number;
}

/** MediaPipe hand landmark indices used by the gesture logic and the effects. */
export const Landmark = {
  WRIST: 0,
  INDEX_MCP: 5,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_TIP: 12,
} as const;

export const Finger = { THUMB: 0, INDEX: 1, MIDDLE: 2, RING: 3, PINKY: 4 } as const;
export const FINGER_NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;

/**
 * Per finger: root, second joint and tip. The angle at the second joint tells how
 * straight the finger is; a straight finger is close to 180°.
 */
const FINGER_JOINTS: readonly (readonly [number, number, number])[] = [
  [1, 2, 4], // thumb
  [5, 6, 8], // index
  [9, 10, 12], // middle
  [13, 14, 16], // ring
  [17, 18, 20], // pinky
];

export interface HandFeatures {
  /** Wrist to middle-finger root, in video pixels. The unit for every other distance. */
  palm: number;
  /** Joint angle per finger in degrees, in Finger order. */
  angles: number[];
  /** Extended (true) or curled (false) per finger, with hysteresis. */
  extended: boolean[];
  /** Index tip to middle tip distance, in palms. */
  pinch: number;
  /** Index tip speed on screen, in palms per second. */
  tipSpeed: number;
  /** Index tip velocity in video pixels per second (x right, y down). */
  tipVelocity: Vec2;
}

/** Frames further apart than this are not one continuous motion, so no speed is measured across them. */
const MAX_SPEED_GAP_MS = 250;

export function distance2d(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distance3d(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Angle at `b` between the directions to `a` and to `c`, in degrees. */
export function jointAngle(a: Vec3, b: Vec3, c: Vec3): number {
  const ux = a.x - b.x;
  const uy = a.y - b.y;
  const uz = a.z - b.z;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const vz = c.z - b.z;
  const lengths = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
  if (lengths === 0) return 180;
  const cos = (ux * vx + uy * vy + uz * vz) / lengths;
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/** Turns smoothed landmarks into the numbers the state machine works with. */
export class FeatureExtractor {
  private extended: boolean[] | null = null;
  private prevTip: Vec2 | null = null;
  private prevTime = 0;

  constructor(private readonly cfg: Pick<Config, 'extendedDeg' | 'curledDeg'>) {}

  /** Call when the hand is lost, so the next detection starts without history. */
  reset(): void {
    this.extended = null;
    this.prevTip = null;
  }

  /**
   * @param t      Frame time in ms.
   * @param image  Landmarks in video pixels.
   * @param world  World landmarks in meters (used for angles, which should not depend on the view).
   */
  update(t: number, image: readonly Vec3[], world: readonly Vec3[]): HandFeatures {
    const { extendedDeg, curledDeg } = this.cfg;
    const palm = Math.max(distance2d(image[Landmark.WRIST], image[Landmark.MIDDLE_MCP]), 1e-6);

    const angles = FINGER_JOINTS.map(([a, b, c]) => jointAngle(world[a], world[b], world[c]));
    const previous = this.extended;
    const extended = angles.map((angle, i) => {
      if (angle > extendedDeg) return true;
      if (angle < curledDeg) return false;
      // Between the thresholds keep the last judgment; a newly found hand splits the band.
      return previous ? previous[i] : angle >= (extendedDeg + curledDeg) / 2;
    });
    this.extended = extended;

    const tip = image[Landmark.INDEX_TIP];
    let tipVelocity: Vec2 = { x: 0, y: 0 };
    const dt = t - this.prevTime;
    if (this.prevTip && dt > 0 && dt <= MAX_SPEED_GAP_MS) {
      tipVelocity = {
        x: ((tip.x - this.prevTip.x) * 1000) / dt,
        y: ((tip.y - this.prevTip.y) * 1000) / dt,
      };
    }
    this.prevTip = { x: tip.x, y: tip.y };
    this.prevTime = t;

    return {
      palm,
      angles,
      extended,
      pinch: distance2d(image[Landmark.INDEX_TIP], image[Landmark.MIDDLE_TIP]) / palm,
      tipSpeed: Math.hypot(tipVelocity.x, tipVelocity.y) / palm,
      tipVelocity,
    };
  }
}
