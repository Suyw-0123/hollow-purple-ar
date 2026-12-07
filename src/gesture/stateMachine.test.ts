import { describe, expect, it } from 'vitest';
import { config } from '../config';
import type { HandFeatures } from './features';
import { GestureState, GestureStateMachine, type GestureEvent } from './stateMachine';

const { IDLE, ARMED, BLUE, RED, MERGING, PURPLE, FLYING, EXPLODING } = GestureState;

/** Camera frame interval (~30 fps). */
const FRAME_MS = 33;

type Pose = 'fist' | 'index' | 'two' | 'open';

const EXTENDED: Record<Pose, boolean[]> = {
  fist: [false, false, false, false, false],
  index: [false, true, false, false, false],
  two: [false, true, true, false, false],
  open: [true, true, true, true, true],
};

function hand(pose: Pose, overrides: Partial<HandFeatures> = {}): HandFeatures {
  const extended = EXTENDED[pose];
  return {
    palm: 150,
    angles: extended.map((e) => (e ? 175 : 60)),
    extended,
    pinch: 0.5,
    tipSpeed: 0,
    tipVelocity: { x: 0, y: 0 },
    ...overrides,
  };
}

/** Feeds frames to a state machine on a simulated clock and records every event. */
class Driver {
  t = 10_000;
  readonly machine: GestureStateMachine;
  readonly events: GestureEvent[] = [];

  constructor(overrides: Partial<typeof config> = {}) {
    this.machine = new GestureStateMachine({ ...config, ...overrides });
  }

  get state(): GestureState {
    return this.machine.state;
  }

  /** `frames` camera frames showing the same hand (null = no hand). */
  feed(features: HandFeatures | null, frames = 1): this {
    for (let i = 0; i < frames; i++) {
      this.t += FRAME_MS;
      this.events.push(...this.machine.update(this.t, features), ...this.machine.tick(this.t));
    }
    return this;
  }

  /** Feeds frames for at least `ms` milliseconds. */
  feedFor(features: HandFeatures | null, ms: number): this {
    return this.feed(features, Math.ceil(ms / FRAME_MS));
  }

  /** Lets time pass with animation frames only. */
  wait(ms: number): this {
    const end = this.t + ms;
    while (this.t < end) {
      this.t = Math.min(end, this.t + 16);
      this.events.push(...this.machine.tick(this.t));
    }
    return this;
  }

  /** Drives a fresh machine from IDLE into `target` along the normal path. */
  reach(target: GestureState): this {
    const path: GestureState[] = [IDLE, ARMED, BLUE, RED, MERGING, PURPLE];
    const steps: (() => void)[] = [
      () => this.feed(hand('fist'), 3),
      () => this.feed(hand('index'), 3),
      () => this.feed(hand('two'), 3),
      () => this.feedFor(hand('two', { pinch: 0.1 }), config.pinchHoldMs + FRAME_MS),
      () => this.wait(config.mergeMs),
    ];
    for (let i = 0; i < path.indexOf(target); i++) steps[i]();
    expect(this.state).toBe(target);
    return this;
  }

  ofType<T extends GestureEvent['type']>(type: T): Extract<GestureEvent, { type: T }>[] {
    return this.events.filter((e): e is Extract<GestureEvent, { type: T }> => e.type === type);
  }
}

describe('GestureStateMachine', () => {
  it('starts idle and arms after three fist frames', () => {
    const d = new Driver();
    expect(d.state).toBe(IDLE);
    d.feed(hand('fist'), 2);
    expect(d.state).toBe(IDLE);
    d.feed(hand('fist'));
    expect(d.state).toBe(ARMED);
  });

  it('ignores a pose that does not hold for three consecutive frames', () => {
    const d = new Driver();
    d.feed(hand('fist'), 2).feed(hand('open')).feed(hand('fist'), 2);
    expect(d.state).toBe(IDLE);
    d.feed(null).feed(hand('fist'), 2);
    expect(d.state).toBe(IDLE);
  });

  it('goes through a full cast in order and returns to idle', () => {
    const d = new Driver();
    d.feed(hand('fist'), 3);
    expect(d.state).toBe(ARMED);
    d.feed(hand('index'), 3);
    expect(d.state).toBe(BLUE);
    d.feed(hand('two'), 3);
    expect(d.state).toBe(RED);
    d.feedFor(hand('two', { pinch: 0.1 }), config.pinchHoldMs + FRAME_MS);
    expect(d.state).toBe(MERGING);
    d.wait(config.mergeMs);
    expect(d.state).toBe(PURPLE);
    d.feed(hand('two', { pinch: 0.1, tipSpeed: 6, tipVelocity: { x: 0, y: 900 } }), 2);
    expect(d.state).toBe(FLYING);
    d.wait(config.flightMs);
    expect(d.state).toBe(EXPLODING);
    d.wait(config.explosionMs);
    expect(d.state).toBe(IDLE);

    expect(d.ofType('transition').map((e) => e.to)).toEqual([
      ARMED, BLUE, RED, MERGING, PURPLE, FLYING, EXPLODING, IDLE,
    ]);
    expect(d.ofType('fire')).toEqual([
      expect.objectContaining({ trigger: 'speed', direction: { x: 0, y: 1 } }),
    ]);
  });

  it('does not skip steps: a fist followed by two fingers stays armed', () => {
    const d = new Driver().reach(ARMED);
    d.feed(hand('two'), 10);
    expect(d.state).toBe(ARMED);
  });

  it('returns from RED to BLUE when the middle finger is pulled back', () => {
    const d = new Driver().reach(RED);
    d.feed(hand('index'), 3);
    expect(d.state).toBe(BLUE);
    d.feed(hand('two'), 3);
    expect(d.state).toBe(RED);
  });

  it('needs the fingers pressed together for pinchHoldMs before merging', () => {
    const d = new Driver().reach(RED);
    d.feedFor(hand('two', { pinch: 0.1 }), config.pinchHoldMs - 100);
    expect(d.state).toBe(RED);
    // Letting go restarts the hold.
    d.feed(hand('two', { pinch: 0.4 }));
    d.feedFor(hand('two', { pinch: 0.1 }), config.pinchHoldMs - 100);
    expect(d.state).toBe(RED);
    d.feedFor(hand('two', { pinch: 0.1 }), 150);
    expect(d.state).toBe(MERGING);
  });

  it('cancels any charging state with an open palm held for openPalmHoldMs', () => {
    for (const state of [ARMED, BLUE, RED, MERGING, PURPLE]) {
      const d = new Driver().reach(state);
      d.feedFor(hand('open'), config.openPalmHoldMs - 100);
      expect(d.state).toBe(state);
      d.feedFor(hand('open'), 150);
      expect(d.state, `from ${state}`).toBe(IDLE);
      expect(d.ofType('cancel')).toEqual([expect.objectContaining({ reason: 'open-palm' })]);
    }
  });

  it('cancels when the hand is out of view for longer than handLostMs', () => {
    const d = new Driver().reach(RED);
    d.feedFor(null, config.handLostMs - 200);
    expect(d.state).toBe(RED);
    d.feed(hand('two'));
    d.feedFor(null, config.handLostMs + 50);
    expect(d.state).toBe(IDLE);
    expect(d.ofType('cancel')).toEqual([expect.objectContaining({ reason: 'hand-lost' })]);
  });

  it('only fires from PURPLE', () => {
    const fast = hand('two', { tipSpeed: 8, tipVelocity: { x: 1200, y: 0 } });
    const d = new Driver().reach(RED);
    d.feed(fast, 5);
    expect(d.state).toBe(RED);
    expect(d.ofType('fire')).toEqual([]);
  });

  it('needs flickFrames fast frames in a row', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { tipSpeed: 6 })).feed(hand('two', { tipSpeed: 1 }));
    expect(d.state).toBe(PURPLE);
    d.feed(hand('two', { tipSpeed: 6, tipVelocity: { x: -300, y: -400 } }), 2);
    expect(d.state).toBe(FLYING);
    expect(d.ofType('fire')[0].direction).toEqual({ x: -0.6, y: -0.8 });
  });

  it('fires when the palm shrinks quickly (pushed away from the camera)', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { palm: 150 }), 3).feed(hand('two', { palm: 135 })).feed(hand('two', { palm: 120 }));
    expect(d.state).toBe(FLYING);
    expect(d.ofType('fire')[0].trigger).toBe('push');
  });

  it('does not fire when the palm shrinks slowly', () => {
    const d = new Driver().reach(PURPLE);
    let palm = 150;
    for (let i = 0; i < 30; i++) {
      palm *= 0.98;
      d.feed(hand('two', { palm }));
    }
    expect(d.state).toBe(PURPLE);
  });

  it('fires when tracking is lost right after a fast move', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { tipSpeed: config.flickSpeed * 0.7, tipVelocity: { x: 0, y: 500 } }));
    d.feed(null);
    expect(d.state).toBe(FLYING);
    expect(d.ofType('fire')).toEqual([
      expect.objectContaining({ trigger: 'lost', direction: { x: 0, y: 1 } }),
    ]);
  });

  it('does not fire when a still hand is lost', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { tipSpeed: 0.5 })).feed(null);
    expect(d.state).toBe(PURPLE);
    d.feedFor(null, config.handLostMs + 50);
    expect(d.state).toBe(IDLE);
  });

  it('ignores gestures while flying and exploding', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { tipSpeed: 6 }), 2);
    expect(d.state).toBe(FLYING);
    d.feedFor(hand('open'), config.flightMs + 50);
    expect(d.state).toBe(EXPLODING);
    d.feedFor(hand('open'), 500);
    expect(d.state).toBe(EXPLODING);
    expect(d.ofType('cancel')).toEqual([]);
  });

  it('needs a new fist after the explosion', () => {
    const d = new Driver().reach(PURPLE);
    d.feed(hand('two', { tipSpeed: 6 }), 2).wait(config.flightMs).wait(config.explosionMs);
    expect(d.state).toBe(IDLE);
    d.feed(hand('two'), 10).feed(hand('index'), 10);
    expect(d.state).toBe(IDLE);
    d.feed(hand('fist'), 3);
    expect(d.state).toBe(ARMED);
  });

  it('accepts half-bent fingers as a fist only in relaxed mode', () => {
    // Fingertips hidden behind the knuckles: angles in the dead band, previous state "extended".
    const blurry = hand('open', { angles: [170, 140, 145, 138, 142] });
    blurry.extended = [true, true, true, true, true];

    const strict = new Driver();
    strict.feed(blurry, 5);
    expect(strict.state).toBe(IDLE);

    const relaxed = new Driver({ relaxedFist: true });
    relaxed.feed(blurry, 3);
    expect(relaxed.state).toBe(ARMED);
  });
});
