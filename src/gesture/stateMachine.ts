import type { Config } from '../config';
import { Finger, type HandFeatures, type Vec2 } from './features';

/** Gesture states, in the order one full cast goes through them. */
export const GestureState = {
  /** Waiting for a fist. */
  IDLE: 'IDLE',
  /** Fist seen; waiting for the index finger. */
  ARMED: 'ARMED',
  /** Index finger up: Blue. */
  BLUE: 'BLUE',
  /** Index and middle fingers up: Blue and Red. */
  RED: 'RED',
  /** Fingers pressed together: the two orbs spiral into one. */
  MERGING: 'MERGING',
  /** Purple is formed; a flick fires it. */
  PURPLE: 'PURPLE',
  /** Purple flies into the scene. */
  FLYING: 'FLYING',
  /** Explosion. Afterwards a new fist is needed to start again. */
  EXPLODING: 'EXPLODING',
} as const;
export type GestureState = (typeof GestureState)[keyof typeof GestureState];

const { IDLE, ARMED, BLUE, RED, MERGING, PURPLE, FLYING, EXPLODING } = GestureState;

/** The charging states, from the fist up to Purple. An open palm or losing the hand cancels them. */
const CANCELLABLE: ReadonlySet<GestureState> = new Set([ARMED, BLUE, RED, MERGING, PURPLE]);

export type FireTrigger = 'speed' | 'push' | 'lost';
export type CancelReason = 'open-palm' | 'hand-lost';

export type GestureEvent =
  | { type: 'transition'; t: number; from: GestureState; to: GestureState }
  | { type: 'fire'; t: number; trigger: FireTrigger; direction: Vec2 }
  | { type: 'cancel'; t: number; reason: CancelReason };

export type GestureConfig = Pick<
  Config,
  | 'relaxedFist'
  | 'extendedDeg'
  | 'confirmFrames'
  | 'pinchRatio'
  | 'pinchHoldMs'
  | 'openPalmHoldMs'
  | 'handLostMs'
  | 'flickSpeed'
  | 'flickFrames'
  | 'pushShrink'
  | 'pushWindowMs'
  | 'lostSpeedRatio'
  | 'mergeMs'
  | 'flightMs'
  | 'explosionMs'
>;

// --- Hand poses (the thumb is ignored except for the open palm) ---------------

const FOUR_FINGERS = [Finger.INDEX, Finger.MIDDLE, Finger.RING, Finger.PINKY];

export function isFist(f: HandFeatures, cfg: Pick<GestureConfig, 'relaxedFist' | 'extendedDeg'>): boolean {
  return cfg.relaxedFist
    ? FOUR_FINGERS.every((i) => f.angles[i] < cfg.extendedDeg)
    : FOUR_FINGERS.every((i) => !f.extended[i]);
}

export function isIndexOnly(f: HandFeatures): boolean {
  const e = f.extended;
  return e[Finger.INDEX] && !e[Finger.MIDDLE] && !e[Finger.RING] && !e[Finger.PINKY];
}

export function isIndexAndMiddle(f: HandFeatures): boolean {
  const e = f.extended;
  return e[Finger.INDEX] && e[Finger.MIDDLE] && !e[Finger.RING] && !e[Finger.PINKY];
}

export function isOpenPalm(f: HandFeatures): boolean {
  return f.extended.every(Boolean);
}

/** Counts how long a condition has held without interruption. */
class Streak {
  frames = 0;
  since = 0;

  update(ok: boolean, t: number): void {
    if (!ok) {
      this.frames = 0;
      return;
    }
    if (this.frames === 0) this.since = t;
    this.frames++;
  }

  reset(): void {
    this.frames = 0;
  }

  /** True once the condition has held for at least `frames` frames and `ms` milliseconds. */
  held(frames: number, ms: number, t: number): boolean {
    return this.frames >= frames && t - this.since >= ms;
  }
}

/**
 * The gesture flow. Pure logic: it only sees features and time, never the screen,
 * so it can be tested with made-up feature sequences.
 */
export class GestureStateMachine {
  state: GestureState = IDLE;
  /** When the current state was entered (ms). */
  enteredAt = 0;

  private handVisible = false;
  private lastSeenAt = 0;
  private lastSpeed = 0;
  private lastVelocity: Vec2 = { x: 0, y: 0 };

  private readonly fist = new Streak();
  private readonly indexOnly = new Streak();
  private readonly indexAndMiddle = new Streak();
  private readonly pinched = new Streak();
  private readonly openPalm = new Streak();
  private readonly fast = new Streak();
  private readonly streaks = [this.fist, this.indexOnly, this.indexAndMiddle, this.pinched, this.openPalm, this.fast];
  private palmHistory: { t: number; palm: number }[] = [];

  constructor(private readonly cfg: GestureConfig) {}

  /**
   * Feeds one tracking result. Call once per processed camera frame.
   * @param t     Frame time in ms.
   * @param hand  Features of the tracked hand, or null when no hand was found.
   */
  update(t: number, hand: HandFeatures | null): GestureEvent[] {
    const events: GestureEvent[] = [];
    if (!hand) {
      this.handMissing(t, events);
      return events;
    }
    this.handVisible = true;
    this.lastSeenAt = t;

    const c = this.cfg;
    this.fist.update(isFist(hand, c), t);
    this.indexOnly.update(isIndexOnly(hand), t);
    this.indexAndMiddle.update(isIndexAndMiddle(hand), t);
    this.pinched.update(
      hand.extended[Finger.INDEX] && hand.extended[Finger.MIDDLE] && hand.pinch < c.pinchRatio,
      t,
    );
    this.openPalm.update(isOpenPalm(hand), t);

    if (CANCELLABLE.has(this.state) && this.openPalm.held(c.confirmFrames, c.openPalmHoldMs, t)) {
      this.cancel(t, 'open-palm', events);
    } else {
      switch (this.state) {
        case IDLE:
          if (this.fist.held(c.confirmFrames, 0, t)) this.enter(ARMED, t, events);
          break;
        case ARMED:
          if (this.indexOnly.held(c.confirmFrames, 0, t)) this.enter(BLUE, t, events);
          break;
        case BLUE:
          if (this.indexAndMiddle.held(c.confirmFrames, 0, t)) this.enter(RED, t, events);
          break;
        case RED:
          if (this.indexOnly.held(c.confirmFrames, 0, t)) this.enter(BLUE, t, events);
          else if (this.pinched.held(c.confirmFrames, c.pinchHoldMs, t)) this.enter(MERGING, t, events);
          break;
        case PURPLE:
          this.detectFlick(t, hand, events);
          break;
        default:
          // MERGING, FLYING and EXPLODING only advance with time, in tick().
          break;
      }
    }

    this.lastSpeed = hand.tipSpeed;
    this.lastVelocity = hand.tipVelocity;
    return events;
  }

  /** Advances the timed transitions and the hand-lost timeout. Call every animation frame. */
  tick(t: number): GestureEvent[] {
    const events: GestureEvent[] = [];
    const c = this.cfg;
    const elapsed = t - this.enteredAt;
    if (this.state === MERGING && elapsed >= c.mergeMs) this.enter(PURPLE, t, events);
    else if (this.state === FLYING && elapsed >= c.flightMs) this.enter(EXPLODING, t, events);
    else if (this.state === EXPLODING && elapsed >= c.explosionMs) this.enter(IDLE, t, events);

    if (CANCELLABLE.has(this.state) && !this.handVisible && t - this.lastSeenAt >= c.handLostMs) {
      this.cancel(t, 'hand-lost', events);
    }
    return events;
  }

  private detectFlick(t: number, hand: HandFeatures, events: GestureEvent[]): void {
    const c = this.cfg;

    // 1. The index tip moves fast for several frames in a row.
    this.fast.update(hand.tipSpeed > c.flickSpeed, t);
    if (this.fast.held(c.flickFrames, 0, t)) {
      this.fire(t, 'speed', hand.tipVelocity, events);
      return;
    }

    // 2. The palm shrinks quickly: the hand is pushed away from the camera.
    this.palmHistory.push({ t, palm: hand.palm });
    while (t - this.palmHistory[0].t > c.pushWindowMs) this.palmHistory.shift();
    const largest = Math.max(...this.palmHistory.map((sample) => sample.palm));
    if (hand.palm < largest * (1 - c.pushShrink)) {
      this.fire(t, 'push', hand.tipVelocity, events);
    }
  }

  private handMissing(t: number, events: GestureEvent[]): void {
    const wasVisible = this.handVisible;
    this.handVisible = false;
    for (const streak of this.streaks) streak.reset();

    // 3. A flick so fast that motion blur breaks tracking also counts.
    const c = this.cfg;
    if (this.state === PURPLE && wasVisible && this.lastSpeed > c.flickSpeed * c.lostSpeedRatio) {
      this.fire(t, 'lost', this.lastVelocity, events);
    }
    this.lastSpeed = 0;
  }

  private fire(t: number, trigger: FireTrigger, velocity: Vec2, events: GestureEvent[]): void {
    const length = Math.hypot(velocity.x, velocity.y);
    const direction = length > 0 ? { x: velocity.x / length, y: velocity.y / length } : { x: 0, y: 0 };
    events.push({ type: 'fire', t, trigger, direction });
    this.enter(FLYING, t, events);
  }

  private cancel(t: number, reason: CancelReason, events: GestureEvent[]): void {
    events.push({ type: 'cancel', t, reason });
    this.enter(IDLE, t, events);
  }

  /** Every transition starts the next state with fresh counters, so each one needs its own run of frames. */
  private enter(to: GestureState, t: number, events: GestureEvent[]): void {
    events.push({ type: 'transition', t, from: this.state, to });
    this.state = to;
    this.enteredAt = t;
    for (const streak of this.streaks) streak.reset();
    this.palmHistory = [];
  }
}
