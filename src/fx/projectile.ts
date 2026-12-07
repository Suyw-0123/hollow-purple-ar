import * as THREE from 'three';
import type { Orb } from './orb';
import { Trail } from './trail';

/** How far the projectile flies, in camera distances. It ends at 1 / (1 + FLIGHT_DEPTH) of its size. */
export const FLIGHT_DEPTH = 7;

const TRAIL_PER_FRAME = 6;

/** Purple flying into the scene, leaving a fading purple trail. */
export class Projectile {
  readonly trail = new Trail('#b25bff', 240, 0.35);

  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly current = new THREE.Vector3();
  private readonly previous = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private startedAt = 0;

  /** Starts a flight between two world points. */
  launch(from: THREE.Vector3, to: THREE.Vector3, now: number): void {
    this.from.copy(from);
    this.to.copy(to);
    this.previous.copy(from);
    this.startedAt = now;
  }

  /**
   * Moves `orb` along the flight and drops trail particles behind it. Moving at a
   * constant speed away from the camera, it shrinks quickly at first and then slowly.
   * @param time  Effect clock in seconds (the trail ages on the same clock).
   * @returns Flight progress, 0–1.
   */
  fly(now: number, durationMs: number, orb: Orb, time: number, pixelRatio: number, quality: number): number {
    const progress = Math.min(1, (now - this.startedAt) / durationMs);
    this.current.lerpVectors(this.from, this.to, progress);
    const radius = orb.group.scale.x;
    orb.place(this.current, radius);

    const count = Math.max(1, Math.round(TRAIL_PER_FRAME * quality));
    for (let i = 1; i <= count; i++) {
      this.point.lerpVectors(this.previous, this.current, i / count);
      this.point.x += (Math.random() - 0.5) * radius * 0.7;
      this.point.y += (Math.random() - 0.5) * radius * 0.7;
      this.trail.emit(this.point, radius * pixelRatio * (1.2 + Math.random() * 1.2), 1, time);
    }
    this.previous.copy(this.current);
    return progress;
  }

  /** Keeps the trail fading, also after the flight has ended. */
  updateTrail(time: number, depth: number): void {
    this.trail.update(time, depth);
  }
}
