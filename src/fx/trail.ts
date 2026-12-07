import * as THREE from 'three';
import { ADDITIVE, SOFT_POINT_FRAGMENT } from './scene';

const TRAIL_VERTEX = /* glsl */ `
  attribute float aBirth;
  attribute float aSize;
  attribute float aAlpha;
  uniform float uTime;
  uniform float uLife;
  uniform float uDepth;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float age = (uTime - aBirth) / uLife;
    bool alive = age >= 0.0 && age < 1.0;
    float fade = 1.0 - age;
    vAlpha = alive ? pow(fade, 1.5) * aAlpha : 0.0;
    vHeat = alive ? fade : 0.0;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = alive ? aSize * (1.0 - 0.55 * age) * (uDepth / max(-mv.z, 1.0)) : 0.0;
  }
`;

/**
 * A fading streak of glowing points left in world space behind a moving source.
 * Points are recycled from a fixed pool; each one shrinks and fades over `life` seconds.
 */
export class Trail {
  readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly births: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private cursor = 0;
  private dirty = false;
  private following = false;
  private readonly last = new THREE.Vector3();
  private readonly point = new THREE.Vector3();

  /**
   * @param capacity  Most points alive at once.
   * @param life      Seconds each point lives.
   */
  constructor(color: string, private readonly capacity: number, life: number) {
    this.positions = new Float32Array(capacity * 3);
    this.births = new Float32Array(capacity).fill(-1e6);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);
    const dynamic = (array: Float32Array, size: number) =>
      new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', dynamic(this.positions, 3));
    this.geometry.setAttribute('aBirth', dynamic(this.births, 1));
    this.geometry.setAttribute('aSize', dynamic(this.sizes, 1));
    this.geometry.setAttribute('aAlpha', dynamic(this.alphas, 1));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uTime: { value: 0 },
        uLife: { value: life },
        uDepth: { value: 1 },
      },
      vertexShader: TRAIL_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  /**
   * Adds one point.
   * @param size  Sprite size in device pixels on the z = 0 plane.
   * @param time  Effect clock in seconds; update() must use the same clock.
   */
  emit(p: THREE.Vector3, size: number, alpha: number, time: number): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.positions[i * 3] = p.x;
    this.positions[i * 3 + 1] = p.y;
    this.positions[i * 3 + 2] = p.z;
    this.births[i] = time;
    this.sizes[i] = size;
    this.alphas[i] = alpha;
    this.dirty = true;
  }

  /**
   * Lays points along the way from the previous call's position to `p`, one every
   * `spacing` world units, so a moving source draws a continuous streak and a still
   * one draws nothing.
   */
  follow(p: THREE.Vector3, spacing: number, size: number, alpha: number, time: number): void {
    if (!this.following) {
      this.last.copy(p);
      this.following = true;
      return;
    }
    const distance = this.last.distanceTo(p);
    if (distance < spacing) return;
    const count = Math.min(16, Math.floor(distance / spacing));
    for (let i = 1; i <= count; i++) {
      this.point.lerpVectors(this.last, p, i / count);
      this.emit(this.point, size, alpha, time);
    }
    this.last.copy(p);
  }

  /** Ends the current streak, so the next follow() does not connect to an old position. */
  stop(): void {
    this.following = false;
  }

  /** Keeps existing points fading; call every frame. */
  update(time: number, depth: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uDepth.value = depth;
    if (!this.dirty) return;
    for (const name of ['position', 'aBirth', 'aSize', 'aAlpha']) this.geometry.getAttribute(name).needsUpdate = true;
    this.dirty = false;
  }
}
