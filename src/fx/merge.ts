import * as THREE from 'three';
import type { Vec2 } from '../gesture/features';
import { ADDITIVE, getGlowTexture } from './scene';

/** One moment of the merge: where Blue and Red are and how bright things are. */
export interface MergeFrame {
  blue: Vec2;
  red: Vec2;
  /** Brightness multiplier for Blue and Red. */
  boost: number;
  /** Opacity cap for Blue and Red; they disappear into Purple at the end. */
  twins: number;
  /** Purple's opacity as it forms. */
  purple: number;
}

const TURNS = 2.25;
const FLASH_MS = 380;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Blue and Red circle each other, spiralling inward and getting brighter, then flash into Purple. */
export class MergeAnimation {
  private angle = 0;

  /** Starts the spiral from where the two orbs are now (screen pixels). */
  start(blue: Vec2, red: Vec2): void {
    this.angle = Math.atan2(blue.y - red.y, blue.x - red.x);
  }

  /**
   * @param progress  0 when MERGING starts, 1 when Purple forms.
   * @param center    Midpoint between the two fingertip anchors (screen pixels).
   * @param radius    Widest orbit radius (screen pixels).
   */
  frame(progress: number, center: Vec2, radius: number): MergeFrame {
    const p = Math.min(1, Math.max(0, progress));
    // Open up quickly so the orbit is visible although the fingers touch, then spiral in.
    const r = radius * Math.min(1, 0.4 + p * 5) * (1 - p * p);
    const a = this.angle + TURNS * 2 * Math.PI * (0.35 * p + 0.65 * p * p);
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    return {
      blue: { x: center.x + dx, y: center.y + dy },
      red: { x: center.x - dx, y: center.y - dy },
      boost: 1 + 1.8 * p * p,
      twins: 1 - smoothstep(0.8, 1, p),
      purple: smoothstep(0.65, 1, p),
    };
  }
}

/** The bright pop when Purple forms. */
export class MergeFlash {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.MeshBasicMaterial;
  private startedAt = -Infinity;
  private size = 100;

  constructor() {
    this.material = new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: '#f3e4ff', ...ADDITIVE });
    this.material.color.multiplyScalar(1.8);
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.visible = false;
  }

  /** @param size  Final radius in CSS pixels. */
  trigger(position: THREE.Vector3, size: number, now: number): void {
    this.mesh.position.copy(position);
    this.size = size;
    this.startedAt = now;
  }

  update(now: number): void {
    const t = (now - this.startedAt) / FLASH_MS;
    this.mesh.visible = t >= 0 && t < 1;
    if (!this.mesh.visible) return;
    this.mesh.scale.setScalar(this.size * (0.4 + 0.6 * Math.sqrt(t)));
    this.material.opacity = (1 - t) * (1 - t);
  }
}
