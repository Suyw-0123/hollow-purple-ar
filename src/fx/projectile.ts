import * as THREE from 'three';
import { SOFT_POINT_FRAGMENT, type Orb } from './orb';
import { ADDITIVE } from './scene';

/** How far the projectile flies, in camera distances. It ends at 1 / (1 + FLIGHT_DEPTH) of its size. */
export const FLIGHT_DEPTH = 7;

const TRAIL_CAPACITY = 240;
const TRAIL_LIFE_S = 0.35;
const TRAIL_PER_FRAME = 6;

const TRAIL_VERTEX = /* glsl */ `
  attribute float aBirth;
  attribute float aSize;
  uniform float uTime;
  uniform float uDepth;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float age = (uTime - aBirth) / ${TRAIL_LIFE_S.toFixed(3)};
    bool alive = age >= 0.0 && age <= 1.0;
    vAlpha = alive ? (1.0 - age) * (1.0 - age) : 0.0;
    vHeat = alive ? 1.0 - age : 0.0;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = alive ? aSize * (1.0 - 0.5 * age) * (uDepth / max(-mv.z, 1.0)) : 0.0;
  }
`;

/** Purple flying into the scene, leaving a fading purple trail. */
export class Projectile {
  readonly trail: THREE.Points;
  private readonly positions: Float32Array;
  private readonly births: Float32Array;
  private readonly sizes: Float32Array;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private cursor = 0;

  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly current = new THREE.Vector3();
  private readonly previous = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private startedAt = 0;

  constructor() {
    this.positions = new Float32Array(TRAIL_CAPACITY * 3);
    this.births = new Float32Array(TRAIL_CAPACITY).fill(-1e6);
    this.sizes = new Float32Array(TRAIL_CAPACITY);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aBirth', new THREE.BufferAttribute(this.births, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color('#b25bff') },
        uTime: { value: 0 },
        uDepth: { value: 1 },
      },
      vertexShader: TRAIL_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    this.trail = new THREE.Points(this.geometry, this.material);
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 5;
  }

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
   */
  fly(now: number, durationMs: number, orb: Orb, time: number, pixelRatio: number, quality: number): void {
    const progress = Math.min(1, (now - this.startedAt) / durationMs);
    this.current.lerpVectors(this.from, this.to, progress);
    const radius = orb.group.scale.x;
    orb.place(this.current, radius);

    const count = Math.max(1, Math.round(TRAIL_PER_FRAME * quality));
    for (let i = 1; i <= count; i++) {
      this.point.lerpVectors(this.previous, this.current, i / count);
      this.point.x += (Math.random() - 0.5) * radius * 0.7;
      this.point.y += (Math.random() - 0.5) * radius * 0.7;
      this.emit(this.point, radius * pixelRatio * (1.2 + Math.random() * 1.2), time);
    }
    this.previous.copy(this.current);
  }

  /** Keeps the trail fading, also after the flight has ended. */
  updateTrail(time: number, depth: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uDepth.value = depth;
  }

  private emit(p: THREE.Vector3, size: number, time: number): void {
    const i = this.cursor;
    this.cursor = (i + 1) % TRAIL_CAPACITY;
    this.positions[i * 3] = p.x;
    this.positions[i * 3 + 1] = p.y;
    this.positions[i * 3 + 2] = p.z;
    this.births[i] = time;
    this.sizes[i] = size;
    for (const name of ['position', 'aBirth', 'aSize']) this.geometry.getAttribute(name).needsUpdate = true;
  }
}
