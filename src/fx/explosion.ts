import * as THREE from 'three';
import type { Vec2 } from '../gesture/features';
import { SOFT_POINT_FRAGMENT } from './orb';
import { ADDITIVE, getGlowTexture, seededPoints } from './scene';

/**
 * The full-screen flash: a translucent DOM layer, far cheaper than post-processing.
 * It sits between the camera video and the effects canvas, so the shockwave and
 * particles stay visible on top of it.
 */
export class ScreenFlash {
  private startedAt = -Infinity;
  private duration = 1;
  private peak = 0;
  private shown = false;

  constructor(private readonly element: HTMLElement) {}

  /** @param origin  Brightest point, in screen pixels. */
  trigger(origin: Vec2, peak: number, durationMs: number, now: number): void {
    const at = `${origin.x.toFixed(0)}px ${origin.y.toFixed(0)}px`;
    this.element.style.background =
      `radial-gradient(circle at ${at}, #ffffff 0%, #f6ecff 12%, rgba(205, 155, 255, 0.95) 32%, ` +
      `rgba(130, 50, 220, 0.88) 62%, rgba(55, 10, 105, 0.82) 100%)`;
    this.startedAt = now;
    this.duration = durationMs;
    this.peak = peak;
  }

  update(now: number): void {
    const t = now - this.startedAt;
    const rise = Math.min(60, this.duration * 0.2);
    const hold = Math.min(100, this.duration * 0.1);
    let level = 0;
    if (t >= 0 && t < this.duration) {
      if (t < rise) level = t / rise;
      else if (t < rise + hold) level = 1;
      else {
        // Drops fast so the shockwave shows, then leaves a faint tint until the end.
        const k = (t - rise - hold) / (this.duration - rise - hold);
        level = (1 - k) * Math.exp(-3.5 * k);
      }
    }
    level *= this.peak;
    if (level > 0.002) {
      this.element.style.opacity = level.toFixed(3);
      this.shown = true;
    } else if (this.shown) {
      this.element.style.opacity = '0';
      this.shown = false;
    }
  }
}

/** Shakes the camera layer. It zooms in slightly while shaking so no edge shows. */
export class ScreenShake {
  private startedAt = -Infinity;
  private duration = 1;
  private amplitude = 0;
  private shaking = false;

  constructor(private readonly element: HTMLElement) {}

  trigger(amplitudePx: number, durationMs: number, now: number): void {
    this.startedAt = now;
    this.duration = durationMs;
    this.amplitude = amplitudePx;
  }

  update(now: number): void {
    const t = (now - this.startedAt) / this.duration;
    if (t < 0 || t >= 1) {
      if (this.shaking) this.element.style.transform = '';
      this.shaking = false;
      return;
    }
    const k = (1 - t) * (1 - t);
    const x = (Math.random() * 2 - 1) * this.amplitude * k;
    const y = (Math.random() * 2 - 1) * this.amplitude * k;
    this.element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${(1 + 0.05 * k).toFixed(4)})`;
    this.shaking = true;
  }
}

const RING_FRAGMENT = /* glsl */ `
  uniform float uProgress;
  uniform float uOpacity;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float width = mix(0.05, 0.015, uProgress);
    float ring = exp(-pow((r - uProgress) / width, 2.0));
    float fill = (1.0 - smoothstep(0.0, max(uProgress, 0.001), r)) * 0.3 * (1.0 - uProgress);
    vec3 color = mix(uColor, vec3(1.0), ring * 0.6);
    gl_FragColor = vec4(color, (ring + fill) * uOpacity);
  }
`;

const RING_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/** Burst particles: random directions on a flattened sphere, decelerating, fading. */
const BURST_VERTEX = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uDuration;
  uniform float uReach;
  uniform float uSize;
  uniform float uDepth;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float theta = aSeed.x * 6.2831853;
    float cz = aSeed.y * 2.0 - 1.0;
    float sz = sqrt(1.0 - cz * cz);
    vec3 dir = vec3(cos(theta) * sz, sin(theta) * sz, cz * 0.35);
    float speed = mix(0.15, 1.0, pow(aSeed.z, 0.6));
    vec3 pos = dir * speed * uReach * (1.0 - exp(-uTime * 3.5));
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    float life = clamp(uTime / (uDuration * mix(0.45, 1.0, fract(aSeed.x * 13.7))), 0.0, 1.0);
    vAlpha = (1.0 - life) * (1.0 - life);
    vHeat = 1.0 - speed;
    gl_PointSize = uSize * mix(0.5, 1.5, fract(aSeed.y * 9.1)) * (1.0 - 0.4 * life) * (uDepth / max(-mv.z, 1.0));
  }
`;

const BURST_COUNT = 700;
const RING_MS = 1200;
/** Largest shockwave radius, as a fraction of the screen diagonal. */
const RING_REACH = 0.75;
const FIREBALL_MS = 900;

/** Shockwave rings, a fireball, scattering particles, a full-screen flash and screen shake. */
export class Explosion {
  readonly group = new THREE.Group();
  private readonly rings: { mesh: THREE.Mesh; material: THREE.ShaderMaterial; delay: number }[] = [];
  private readonly fireball: THREE.Mesh;
  private readonly fireballMaterial: THREE.MeshBasicMaterial;
  private readonly burst: THREE.Points;
  private readonly burstMaterial: THREE.ShaderMaterial;
  private readonly burstGeometry = seededPoints(BURST_COUNT);
  private startedAt = -Infinity;
  private duration = 1500;
  private size = 1000;

  constructor(
    private readonly flash: ScreenFlash,
    private readonly shake: ScreenShake,
  ) {
    const quad = new THREE.PlaneGeometry(2, 2);

    for (const [color, delay] of [['#f0dcff', 0], ['#c77dff', 160]] as const) {
      const material = new THREE.ShaderMaterial({
        uniforms: { uProgress: { value: 0 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(color) } },
        vertexShader: RING_VERTEX,
        fragmentShader: RING_FRAGMENT,
        ...ADDITIVE,
      });
      const mesh = new THREE.Mesh(quad, material);
      this.rings.push({ mesh, material, delay });
    }

    this.fireballMaterial = new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: '#e7c8ff', ...ADDITIVE });
    this.fireball = new THREE.Mesh(quad, this.fireballMaterial);

    this.burstMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color('#b964ff') },
        uTime: { value: 0 },
        uDuration: { value: 1.5 },
        uReach: { value: 600 },
        uSize: { value: 10 },
        uDepth: { value: 1 },
      },
      vertexShader: BURST_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    this.burst = new THREE.Points(this.burstGeometry, this.burstMaterial);

    for (const object of [this.fireball, ...this.rings.map((r) => r.mesh), this.burst]) {
      object.frustumCulled = false;
      object.renderOrder = 20;
      this.group.add(object);
    }
    this.group.visible = false;
  }

  /**
   * @param screen  Where the projectile vanished, in screen pixels.
   * @param world   The same point on the z = 0 plane.
   * @param size    Screen diagonal in pixels; the shockwave grows past it.
   */
  trigger(screen: Vec2, world: THREE.Vector3, size: number, durationMs: number, now: number): void {
    this.group.position.copy(world);
    this.size = size;
    this.duration = durationMs;
    this.startedAt = now;
    this.flash.trigger(screen, 1, durationMs, now);
    this.shake.trigger(Math.min(24, size * 0.014), 650, now);
  }

  update(now: number, pixelRatio: number, depth: number, quality: number): void {
    const elapsed = now - this.startedAt;
    this.group.visible = elapsed >= 0 && elapsed < this.duration;
    if (!this.group.visible) return;

    for (const ring of this.rings) {
      const t = Math.min(1, Math.max(0, (elapsed - ring.delay) / RING_MS));
      ring.mesh.scale.setScalar(this.size * RING_REACH);
      ring.material.uniforms.uProgress.value = 1 - (1 - t) * (1 - t);
      ring.material.uniforms.uOpacity.value = t > 0 ? 1.4 * (1 - t) : 0;
    }

    const f = Math.min(1, elapsed / FIREBALL_MS);
    this.fireball.scale.setScalar(this.size * (0.08 + 0.3 * Math.sqrt(f)));
    this.fireballMaterial.opacity = (1 - f) * (1 - f);

    const u = this.burstMaterial.uniforms;
    u.uTime.value = elapsed / 1000;
    u.uDuration.value = this.duration / 1000;
    u.uReach.value = this.size * 0.55;
    u.uSize.value = Math.max(6, this.size * 0.012) * pixelRatio * 2;
    u.uDepth.value = depth;
    this.burstGeometry.setDrawRange(0, Math.max(1, Math.round(BURST_COUNT * quality)));
  }
}
