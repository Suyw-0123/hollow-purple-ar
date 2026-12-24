import * as THREE from 'three';
import type { Config } from '../config';
import { Landmark, distance2d, type Vec2, type Vec3 } from '../gesture/features';
import { GestureState, type GestureEvent } from '../gesture/stateMachine';
import { Glint, ShockRing } from './accents';
import { LightningArc } from './aura';
import { Explosion, ScreenFlash, ScreenShake } from './explosion';
import { MergeAnimation, MergeFlash } from './merge';
import { BLUE_STYLE, Orb, PURPLE_STYLE, RED_STYLE } from './orb';
import { FLIGHT_DEPTH, Projectile } from './projectile';
import { type CoverTransform, type FxScene, clamp01, smoothstep, videoToScreen } from './scene';

const { BLUE, RED, MERGING, PURPLE, FLYING, EXPLODING } = GestureState;

/** Easing time constant for orb positions: hides the 30 fps tracking steps at 60 fps. */
const FOLLOW_TAU_MS = 45;
/** Easing time constant for the palm size, so orbs do not throb when the hand tilts. */
const SIZE_TAU_MS = 150;

/** The parts of the hand the effects attach to, in screen pixels. */
export interface HandScreen {
  indexTip: Vec2;
  middleTip: Vec2;
  /** Unit vectors from each finger's root to its tip. */
  indexDir: Vec2;
  middleDir: Vec2;
  /** Palm size in screen pixels. */
  palm: number;
}

/** Converts landmarks in video pixels into the screen positions the effects need. */
export function toHandScreen(image: readonly Vec3[], cover: CoverTransform): HandScreen {
  const at = (i: number) => videoToScreen(image[i], cover);
  const middleRoot = at(Landmark.MIDDLE_MCP);
  const palm = distance2d(at(Landmark.WRIST), middleRoot);
  const indexTip = at(Landmark.INDEX_TIP);
  const middleTip = at(Landmark.MIDDLE_TIP);
  return {
    indexTip,
    middleTip,
    indexDir: fingerDirection(at(Landmark.INDEX_MCP), indexTip, palm),
    middleDir: fingerDirection(middleRoot, middleTip, palm),
    palm,
  };
}

/**
 * The direction a finger points on screen. A finger aimed at the camera looks short
 * and its direction is mostly noise, so the result blends toward "up" as it shortens.
 */
function fingerDirection(root: Vec2, tip: Vec2, palm: number): Vec2 {
  const dx = tip.x - root.x;
  const dy = tip.y - root.y;
  const length = Math.hypot(dx, dy);
  const weight = Math.min(1, length / (0.6 * Math.max(palm, 1)));
  const x = length > 0 ? (dx / length) * weight : 0;
  const y = (length > 0 ? (dy / length) * weight : 0) - (1 - weight);
  const norm = Math.hypot(x, y) || 1;
  return { x: x / norm, y: y / norm };
}

function along(p: Vec2, dir: Vec2, distance: number): Vec2 {
  return { x: p.x + dir.x * distance, y: p.y + dir.y * distance };
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function ease(current: number, target: number, dt: number, tau: number): number {
  return current + (target - current) * (1 - Math.exp(-dt / tau));
}

function follow(current: Vec2 | null, target: Vec2, dt: number): Vec2 {
  if (!current) return { ...target };
  return { x: ease(current.x, target.x, dt, FOLLOW_TAU_MS), y: ease(current.y, target.y, dt, FOLLOW_TAU_MS) };
}

/** Drives every effect from the gesture state, its events and the hand position. */
export class Effects {
  private readonly blue = new Orb(BLUE_STYLE);
  private readonly red = new Orb(RED_STYLE);
  private readonly purple = new Orb(PURPLE_STYLE);
  private readonly merge = new MergeAnimation();
  private readonly mergeFlash = new MergeFlash();
  private readonly projectile = new Projectile();
  private readonly arc = new LightningArc();
  private readonly ring = new ShockRing();
  private readonly glint = new Glint();
  private readonly flash: ScreenFlash;
  private readonly shake: ScreenShake;
  private readonly explosion: Explosion;

  /** Last known hand; orbs stay where the hand was while tracking is briefly lost. */
  private hand: HandScreen | null = null;
  private palm = 0;
  /** Eased on-screen positions of the orbs. */
  private bluePos: Vec2 | null = null;
  private redPos: Vec2 | null = null;
  private purplePos: Vec2 | null = null;
  private readonly flightEnd = new THREE.Vector3();
  private readonly clockStart = performance.now();

  constructor(
    private readonly fx: FxScene,
    private readonly cfg: Config,
    flashElement: HTMLElement,
    shakeElement: HTMLElement,
  ) {
    this.flash = new ScreenFlash(flashElement);
    this.shake = new ScreenShake(shakeElement);
    this.explosion = new Explosion(this.flash, this.shake);
    fx.scene.add(
      ...this.blue.objects,
      ...this.red.objects,
      ...this.purple.objects,
      this.mergeFlash.mesh,
      this.projectile.trail.points,
      this.arc.mesh,
      this.ring.mesh,
      this.glint.mesh,
      this.explosion.group,
    );
  }

  /**
   * @param enteredAt  When the current state began (ms), for timed animations.
   * @param hand       Hand position this frame, or null when not tracked.
   * @param quality    Fraction of particles to draw.
   */
  update(
    now: number,
    dt: number,
    state: GestureState,
    enteredAt: number,
    events: readonly GestureEvent[],
    hand: HandScreen | null,
    quality: number,
  ): void {
    if (hand) {
      this.hand = hand;
      this.palm = this.palm > 0 ? ease(this.palm, hand.palm, dt, SIZE_TAU_MS) : hand.palm;
    }
    for (const event of events) this.handle(event, now);

    // A float32-friendly clock for the shaders.
    const time = ((now - this.clockStart) / 1000) % 3600;
    this.layout(now, dt, state, enteredAt, time, quality);

    const { pixelRatio, depth } = this.fx;
    const particles = { speed: this.cfg.particleSpeed, tail: this.cfg.particleTailMs / 1000, quality };
    for (const orb of [this.blue, this.red, this.purple]) orb.update(time, pixelRatio, depth, particles, this.cfg.particleRadius);
    this.updateArc(time, state);
    this.updateOmen(now, state, enteredAt);
    this.ring.update(now);
    this.mergeFlash.update(now);
    this.projectile.updateTrail(time, depth);
    this.explosion.update(now, particles);
    this.flash.update(now);
    this.shake.update(now);
  }

  private handle(event: GestureEvent, now: number): void {
    if (event.type === 'fire') {
      this.launch(event.direction, now);
      return;
    }
    if (event.type !== 'transition') return;

    if (event.to === MERGING && this.bluePos && this.redPos) {
      this.merge.start(this.bluePos, this.redPos);
    } else if (event.from === MERGING && event.to === PURPLE && this.purplePos) {
      this.mergeFlash.trigger(this.fx.toWorld(this.purplePos), this.cfg.purpleRadius * this.palm * 4, now);
      this.flash.trigger(this.purplePos, 0.35, 380, now);
      this.ring.trigger(this.fx.toWorld(this.purplePos), this.cfg.purpleRadius * this.palm * 5, now);
      this.blue.opacity = 0;
      this.red.opacity = 0;
      this.purple.opacity = 1;
    } else if (event.to === EXPLODING) {
      this.purple.opacity = 0;
      const screen = this.fx.toScreen(this.flightEnd);
      const size = Math.hypot(this.fx.width, this.fx.height);
      this.explosion.trigger(screen, this.fx.toWorld(screen), size, this.cfg.explosionMs, now);
    }
  }

  /** Fires Purple into the scene, rising slightly and drifting a little toward the flick direction. */
  private launch(direction: Vec2, now: number): void {
    const start = this.purplePos ?? { x: this.fx.width / 2, y: this.fx.height / 2 };
    const from = this.fx.toWorld(start);
    const far = this.fx.depth * FLIGHT_DEPTH;
    // Offsets at the far end shrink with perspective, so scale them up to keep their on-screen size.
    const endScale = this.fx.depth / (this.fx.depth + far);
    const shortSide = Math.min(this.fx.width, this.fx.height);
    const drift = (this.cfg.flightDeflection * shortSide) / endScale;
    const lift = (this.cfg.flightLift * shortSide) / endScale;
    this.flightEnd.set(from.x + direction.x * drift, from.y - direction.y * drift + lift, -far);
    this.projectile.launch(from, this.flightEnd, now);
    // Recoil.
    this.ring.trigger(from, this.cfg.purpleRadius * this.palm * 6, now);
    this.shake.trigger(shortSide * 0.018, 220, now);
  }

  /** Lightning between Blue and Red: faint with the fingers spread, fierce as they close. */
  private updateArc(time: number, state: GestureState): void {
    let strength = 0;
    if (state === MERGING) strength = 1;
    else if (state === RED && this.hand) {
      const gap = distance2d(this.hand.indexTip, this.hand.middleTip) / Math.max(this.hand.palm, 1);
      strength = 1 - 0.85 * smoothstep(0.3, 0.75, gap);
    }
    strength *= Math.min(this.blue.opacity, this.red.opacity);
    this.arc.update(time, this.blue.group.position, this.red.group.position, this.blue.group.scale.x, strength);
  }

  /** The beat before the blast: the world goes dark and the distant orb gleams. */
  private updateOmen(now: number, state: GestureState, enteredAt: number): void {
    const progress = state === FLYING ? clamp01((now - enteredAt) / this.cfg.flightMs) : 0;
    this.flash.dim(0.6 * smoothstep(0.35, 0.9, progress));
    const at = this.fx.toWorld(this.fx.toScreen(this.purple.group.position));
    this.glint.update(at, 0.55 * Math.min(this.fx.width, this.fx.height), smoothstep(0.6, 1, progress));
  }

  /** Positions, sizes and fades of the three orbs for this frame. */
  private layout(now: number, dt: number, state: GestureState, enteredAt: number, time: number, quality: number): void {
    const c = this.cfg;
    const fadeIn = dt / c.orbFadeInMs;
    const fadeOut = dt / c.orbFadeOutMs;
    const fade = (orb: Orb, on: boolean) => {
      orb.opacity = on ? Math.min(1, orb.opacity + fadeIn) : Math.max(0, orb.opacity - fadeOut);
    };
    fade(this.blue, state === BLUE || state === RED || state === MERGING);
    fade(this.red, state === RED || state === MERGING);
    if (state !== FLYING && state !== MERGING) fade(this.purple, state === PURPLE);
    this.blue.boost = 1;
    this.red.boost = 1;
    this.purple.boost = 1;

    if (state === FLYING) {
      const progress = this.projectile.fly(now, c.flightMs, this.purple, time, this.fx.pixelRatio, quality);
      // Flares up just before it detonates.
      this.purple.boost = 1 + 2.5 * smoothstep(0.75, 1, progress);
      return;
    }

    const hand = this.hand;
    if (!hand) return;
    const palm = this.palm;
    const blueAnchor = along(hand.indexTip, hand.indexDir, c.orbOffset * palm);
    const redAnchor = along(hand.middleTip, hand.middleDir, c.orbOffset * palm);
    let purpleScale = 1;

    if (state === MERGING) {
      const center = midpoint(blueAnchor, redAnchor);
      const radius = Math.max(c.orbRadius * palm * 1.6, distance2d(blueAnchor, redAnchor) / 2);
      const frame = this.merge.frame((now - enteredAt) / c.mergeMs, center, radius);
      this.bluePos = frame.blue;
      this.redPos = frame.red;
      this.purplePos = center;
      this.blue.opacity = Math.min(this.blue.opacity, frame.twins);
      this.red.opacity = Math.min(this.red.opacity, frame.twins);
      this.blue.boost = frame.boost;
      this.red.boost = frame.boost;
      this.purple.opacity = frame.purple;
      purpleScale = 0.5 + 0.5 * frame.purple;
    } else {
      // Purple is bigger, so it sits further out to leave the fingertip visible.
      const purpleOffset = c.orbOffset + c.purpleRadius - c.orbRadius;
      this.bluePos = follow(this.bluePos, blueAnchor, dt);
      this.redPos = follow(this.redPos, redAnchor, dt);
      this.purplePos = follow(this.purplePos, along(hand.indexTip, hand.indexDir, purpleOffset * palm), dt);
    }

    this.blue.place(this.fx.toWorld(this.bluePos), c.orbRadius * palm);
    this.red.place(this.fx.toWorld(this.redPos), c.orbRadius * palm);
    this.purple.place(this.fx.toWorld(this.purplePos), c.purpleRadius * palm * purpleScale);
  }
}
