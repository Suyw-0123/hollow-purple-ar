import * as THREE from 'three';
import type { Vec2 } from '../gesture/features';
import { ADDITIVE, SOFT_POINT_FRAGMENT, clamp01, getGlowTexture, seededPoints, smoothstep } from './scene';

/** When the flash's second, smaller pulse peaks (with the last secondary pop), and how wide it is (ms). */
const ECHO_AT_MS = 380;
const ECHO_WIDTH_MS = 90;

/**
 * The full-screen flash: a translucent DOM layer, far cheaper than post-processing.
 * It sits between the camera video and the effects canvas, so the shockwave and
 * particles stay visible on top of it.
 */
export class ScreenFlash {
  private startedAt = -Infinity;
  private duration = 1;
  private peak = 0;
  private echo = 0;
  private shown = false;

  constructor(private readonly element: HTMLElement) {}

  /**
   * @param origin  Brightest point, in screen pixels.
   * @param echo    Strength of a second pulse shortly after the first (0 for none).
   */
  trigger(origin: Vec2, peak: number, durationMs: number, now: number, echo = 0): void {
    const at = `${origin.x.toFixed(0)}px ${origin.y.toFixed(0)}px`;
    this.element.style.background =
      `radial-gradient(circle at ${at}, #ffffff 0%, #fbf3ff 10%, rgba(225, 175, 255, 0.95) 26%, ` +
      `rgba(170, 80, 255, 0.9) 48%, rgba(115, 30, 200, 0.86) 72%, rgba(40, 6, 80, 0.85) 100%)`;
    this.startedAt = now;
    this.duration = durationMs;
    this.peak = peak;
    this.echo = echo;
  }

  update(now: number): void {
    const t = now - this.startedAt;
    const rise = Math.min(50, this.duration * 0.2);
    const hold = Math.min(90, this.duration * 0.1);
    let level = 0;
    if (t >= 0 && t < this.duration) {
      if (t < rise) level = t / rise;
      else if (t < rise + hold) level = 1;
      else {
        // Drops fast so the shockwave shows, then leaves a faint tint until the end.
        const after = t - rise - hold;
        level = 0.85 * Math.exp(-after / 170) + 0.15 * (1 - after / (this.duration - rise - hold));
      }
      const e = (t - ECHO_AT_MS) / ECHO_WIDTH_MS;
      level = Math.min(1, level + this.echo * Math.exp(-e * e));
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

/**
 * Shakes the camera layer with a zoom punch on impact. The zoom always covers the
 * shake offset, so no edge of the layer shows.
 */
export class ScreenShake {
  private startedAt = -Infinity;
  private duration = 1;
  private amplitude = 0;
  private shortSide = 400;
  private shaking = false;

  constructor(private readonly element: HTMLElement) {}

  trigger(amplitudePx: number, durationMs: number, now: number): void {
    this.startedAt = now;
    this.duration = durationMs;
    this.amplitude = amplitudePx;
    this.shortSide = Math.min(this.element.clientWidth, this.element.clientHeight) || 400;
  }

  update(now: number): void {
    const elapsed = now - this.startedAt;
    const t = elapsed / this.duration;
    if (t < 0 || t >= 1) {
      if (this.shaking) this.element.style.transform = '';
      this.shaking = false;
      return;
    }
    const attack = Math.min(1, elapsed / 40);
    const k = (1 - t) * (1 - t) * attack;
    const offset = this.amplitude * k;
    const x = (Math.random() * 2 - 1) * offset;
    const y = (Math.random() * 2 - 1) * offset;
    const zoom = 1 + (2 * offset) / this.shortSide + 0.04 * k;
    this.element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${zoom.toFixed(4)})`;
    this.shaking = true;
  }
}

const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Everything radial in one full-screen pass: god rays, an energy sphere and three
 * shockwaves with a slight color split. The quad's radius equals the screen diagonal.
 */
const FIELD_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform vec3 uRings;
  uniform vec3 uRingAlpha;
  uniform float uSphere;
  uniform float uSphereAlpha;
  uniform float uRays;
  uniform float uRayReach;
  varying vec2 vUv;

  float hash(float n) { return fract(sin(n * 78.233 + uSeed) * 43758.5453); }

  // Value noise that repeats every period, so the rays have no seam where the angle wraps.
  float loopNoise(float x, float period) {
    float i = floor(x);
    float f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(hash(mod(i, period)), hash(mod(i + 1.0, period)), f);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float n = i.x + i.y * 57.0;
    return mix(mix(hash(n), hash(n + 1.0), u.x), mix(hash(n + 57.0), hash(n + 58.0), u.x), u.y);
  }

  float ring(float r, float radius, float width) {
    float d = (r - radius) / width;
    return exp(-d * d);
  }

  // A shockwave whose red edge runs slightly ahead of its blue edge.
  vec3 shockwave(float r, float radius, float alpha) {
    float width = mix(0.05, 0.012, clamp(radius / 0.75, 0.0, 1.0));
    return vec3(ring(r, radius * 1.015, width), ring(r, radius, width), ring(r, radius * 0.985, width)) * alpha;
  }

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float angle = atan(p.y, p.x + 1e-6) / 6.2831853 + 0.5;
    vec3 light = vec3(0.0);

    // God rays: sharpened angular noise, turning slowly and reaching outward.
    float rays = loopNoise(angle * 56.0 + uTime * 1.5, 56.0) * 0.55
               + loopNoise(angle * 128.0 - uTime * 2.5, 128.0) * 0.45;
    rays = pow(rays, 4.0) * (1.0 - smoothstep(uRayReach * 0.3, uRayReach, r));
    light += mix(vec3(0.7, 0.4, 1.0), vec3(1.0), rays) * rays * uRays * 2.2;

    // Energy sphere: a bright rim around a swirling, translucent body.
    float edge = r / max(uSphere, 1e-3);
    float rim = pow(min(edge, 1.0), 6.0) * (1.0 - smoothstep(0.98, 1.1, edge));
    float swirl = noise(p / max(uSphere, 0.15) * 2.5 + vec2(uTime * 2.0, -uTime * 1.4));
    float body = (1.0 - smoothstep(0.85, 1.02, edge)) * (0.15 + 0.35 * swirl);
    light += (vec3(0.6, 0.25, 1.0) * body + vec3(0.95, 0.85, 1.0) * rim * 1.6) * uSphereAlpha;

    light += shockwave(r, uRings.x, uRingAlpha.x);
    light += shockwave(r, uRings.y, uRingAlpha.y) * vec3(1.0, 0.4, 0.9);
    light += shockwave(r, uRings.z, uRingAlpha.z) * vec3(0.6, 0.35, 1.0);

    // Additive output: the color carries the hue, alpha the strength.
    float strength = clamp(max(light.r, max(light.g, light.b)), 0.0, 1.0);
    gl_FragColor = vec4(light / max(strength, 1e-4), strength);
  }
`;

/** Fast streaks shooting outward; each is a quad stretched along its direction of travel. */
const SPARK_VERTEX = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uDuration;
  uniform float uReach;
  uniform float uWidth;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vHue;
  void main() {
    float angle = aSeed.x * 6.2831853;
    vec2 dir = vec2(cos(angle), sin(angle));
    float speed = mix(0.35, 1.0, aSeed.y);
    float decay = exp(-uTime * 3.2);
    float dist = speed * uReach * (1.0 - decay);
    // Long while fast, short once it slows down.
    float len = max(speed * uReach * 3.2 * decay * 0.07, uWidth * 1.5);
    float along = dist - (0.5 - position.x) * len;
    vec2 across = vec2(-dir.y, dir.x) * position.y * uWidth * (0.6 + aSeed.z * 0.8);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(dir * along + across, 0.0, 1.0);
    vUv = uv;
    float life = clamp(uTime / (uDuration * mix(0.35, 0.75, aSeed.z)), 0.0, 1.0);
    vAlpha = (1.0 - life) * (1.0 - life);
    vHue = aSeed.z;
  }
`;

const SPARK_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uAccent;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vHue;
  void main() {
    float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
    float head = vUv.x;
    vec3 tint = mix(uColor, uAccent, step(0.7, vHue));
    vec3 color = mix(tint, vec3(1.0), head * head * across);
    gl_FragColor = vec4(color, pow(across, 1.6) * head * vAlpha);
  }
`;

/** Glitter: random directions on a flattened sphere, decelerating, fading. */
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

/** Embers: slow, twinkling sparks that drift out and float up until the very end. */
const EMBER_VERTEX = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uDuration;
  uniform float uReach;
  uniform float uSize;
  uniform float uDepth;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float angle = aSeed.x * 6.2831853;
    float dist = uReach * (0.1 + 0.6 * aSeed.y) * (1.0 - exp(-uTime * 1.8));
    float rise = uReach * 0.1 * uTime * (0.4 + aSeed.z);
    vec4 mv = modelViewMatrix * vec4(cos(angle) * dist, sin(angle) * dist + rise, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
    float life = clamp(uTime / uDuration, 0.0, 1.0);
    float twinkle = 0.5 + 0.5 * sin(uTime * (9.0 + aSeed.z * 12.0) + aSeed.x * 40.0);
    vAlpha = smoothstep(0.05, 0.2, life) * (1.0 - life) * twinkle;
    vHeat = aSeed.z;
    gl_PointSize = uSize * (0.5 + aSeed.z) * (uDepth / max(-mv.z, 1.0));
  }
`;

const SPARK_COUNT = 160;
const BURST_COUNT = 700;
const EMBER_COUNT = 220;
const RING_DELAYS_MS = [0, 120, 260];
const RING_MS = 1100;
/** Largest shockwave radius, as a fraction of the screen diagonal. */
const RING_REACH = 0.75;
const POP_DELAYS_MS = [130, 250, 380];
const POP_COLORS = ['#ff6be0', '#c9a2ff', '#ffffff'];
const POP_MS = 380;

function easeOut(t: number, power: number): number {
  return 1 - Math.pow(1 - clamp01(t), power);
}

/** Progress (0–1) of shockwave `i` at `ms` into the explosion. */
function ringProgress(i: number, ms: number): number {
  return clamp01((ms - RING_DELAYS_MS[i]) / RING_MS);
}

function ringAlpha(t: number): number {
  return t > 0 ? 1.3 * Math.pow(1 - t, 1.5) : 0;
}

function glowSprite(color: string, brightness: number): { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial } {
  const material = new THREE.MeshBasicMaterial({ map: getGlowTexture(), color, ...ADDITIVE });
  material.color.multiplyScalar(brightness);
  return { mesh: new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material), material };
}

/**
 * Purple's explosion, in layers: a full-screen flash with an echo, god rays, an energy
 * sphere, three shockwaves, a white-hot core inside a purple fireball, secondary pops,
 * spark streaks, glitter, lingering embers, and a shaking zoom punch.
 */
export class Explosion {
  readonly group = new THREE.Group();
  private readonly field: THREE.Mesh;
  private readonly fieldMaterial: THREE.ShaderMaterial;
  private readonly core = glowSprite('#ffffff', 2.2);
  private readonly fireball = glowSprite('#c58cff', 1.5);
  private readonly pops = POP_COLORS.map((color) => glowSprite(color, 1.6));
  private readonly sparkGeometry = new THREE.InstancedBufferGeometry();
  private readonly sparkMaterial: THREE.ShaderMaterial;
  private readonly burstGeometry = seededPoints(BURST_COUNT);
  private readonly burstMaterial: THREE.ShaderMaterial;
  private readonly emberGeometry = seededPoints(EMBER_COUNT);
  private readonly emberMaterial: THREE.ShaderMaterial;
  private startedAt = -Infinity;
  private duration = 1800;
  private size = 1000;

  constructor(
    private readonly flash: ScreenFlash,
    private readonly shake: ScreenShake,
  ) {
    this.fieldMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSeed: { value: 0 },
        uRings: { value: new THREE.Vector3() },
        uRingAlpha: { value: new THREE.Vector3() },
        uSphere: { value: 0 },
        uSphereAlpha: { value: 0 },
        uRays: { value: 0 },
        uRayReach: { value: 0 },
      },
      vertexShader: QUAD_VERTEX,
      fragmentShader: FIELD_FRAGMENT,
      ...ADDITIVE,
    });
    this.field = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fieldMaterial);

    const quad = new THREE.PlaneGeometry(1, 1);
    this.sparkGeometry.setIndex(quad.index);
    this.sparkGeometry.setAttribute('position', quad.getAttribute('position'));
    this.sparkGeometry.setAttribute('uv', quad.getAttribute('uv'));
    const seeds = new Float32Array(SPARK_COUNT * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    this.sparkGeometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 3));
    this.sparkMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color('#b46bff') },
        uAccent: { value: new THREE.Color('#ff6be0') },
        uTime: { value: 0 },
        uDuration: { value: 1 },
        uReach: { value: 1 },
        uWidth: { value: 4 },
      },
      vertexShader: SPARK_VERTEX,
      fragmentShader: SPARK_FRAGMENT,
      ...ADDITIVE,
    });
    const sparks = new THREE.Mesh(this.sparkGeometry, this.sparkMaterial);

    const pointUniforms = (color: string) => ({
      uColor: { value: new THREE.Color(color) },
      uTime: { value: 0 },
      uDuration: { value: 1 },
      uReach: { value: 1 },
      uSize: { value: 1 },
      uDepth: { value: 1 },
    });
    this.burstMaterial = new THREE.ShaderMaterial({
      uniforms: pointUniforms('#b964ff'),
      vertexShader: BURST_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    this.emberMaterial = new THREE.ShaderMaterial({
      uniforms: pointUniforms('#e4b3ff'),
      vertexShader: EMBER_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    const burst = new THREE.Points(this.burstGeometry, this.burstMaterial);
    const embers = new THREE.Points(this.emberGeometry, this.emberMaterial);

    const layers = [this.field, this.fireball.mesh, ...this.pops.map((p) => p.mesh), this.core.mesh, sparks, burst, embers];
    layers.forEach((object, i) => {
      object.frustumCulled = false;
      object.renderOrder = 20 + i;
      this.group.add(object);
    });
    this.group.visible = false;
  }

  /**
   * @param screen  Where the projectile vanished, in screen pixels.
   * @param world   The same point on the z = 0 plane.
   * @param size    Screen diagonal in pixels; the shockwaves grow past it.
   */
  trigger(screen: Vec2, world: THREE.Vector3, size: number, durationMs: number, now: number): void {
    this.group.position.copy(world);
    this.size = size;
    this.duration = durationMs;
    this.startedAt = now;
    this.fieldMaterial.uniforms.uSeed.value = Math.random() * 100;
    // Secondary pops land at random spots around the center.
    for (const pop of this.pops) {
      const angle = Math.random() * Math.PI * 2;
      const distance = size * (0.1 + Math.random() * 0.14);
      pop.mesh.position.set(Math.cos(angle) * distance, Math.sin(angle) * distance, 0);
    }
    this.flash.trigger(screen, 1, durationMs, now, 0.45);
    this.shake.trigger(Math.min(26, size * 0.022), 750, now);
  }

  update(now: number, pixelRatio: number, depth: number, quality: number): void {
    const ms = now - this.startedAt;
    this.group.visible = ms >= 0 && ms < this.duration;
    if (!this.group.visible) return;
    const size = this.size;
    const seconds = ms / 1000;

    const field = this.fieldMaterial.uniforms;
    const [a, b, c] = [ringProgress(0, ms), ringProgress(1, ms), ringProgress(2, ms)];
    field.uTime.value = seconds;
    field.uRings.value.set(RING_REACH * easeOut(a, 2), RING_REACH * easeOut(b, 2), RING_REACH * easeOut(c, 2));
    field.uRingAlpha.value.set(ringAlpha(a), ringAlpha(b), ringAlpha(c));
    field.uSphere.value = 0.3 * easeOut(ms / 650, 3);
    field.uSphereAlpha.value = 1 - smoothstep(350, 950, ms);
    field.uRays.value = clamp01(ms / 40) * (1 - smoothstep(150, 1100, ms));
    field.uRayReach.value = 0.25 + 0.75 * easeOut(ms / 350, 2);
    this.field.scale.setScalar(size);

    const f = clamp01(ms / 1100);
    this.fireball.mesh.scale.setScalar(size * (0.1 + 0.42 * Math.sqrt(f)));
    this.fireball.material.opacity = (1 - f) * (1 - f);

    this.core.mesh.scale.setScalar(size * (0.05 + 0.13 * easeOut(ms / 140, 3)) * (1 - 0.5 * smoothstep(140, 700, ms)));
    this.core.material.opacity = 1 - smoothstep(100, 700, ms);

    this.pops.forEach((pop, i) => {
      const k = (ms - POP_DELAYS_MS[i]) / POP_MS;
      pop.mesh.visible = k >= 0 && k < 1;
      pop.mesh.scale.setScalar(size * 0.14 * (0.3 + 0.7 * Math.sqrt(clamp01(k))));
      pop.material.opacity = (1 - clamp01(k)) ** 2;
    });

    const spark = this.sparkMaterial.uniforms;
    spark.uTime.value = seconds;
    spark.uDuration.value = this.duration / 1000;
    spark.uReach.value = size * 0.6;
    spark.uWidth.value = Math.max(3, size * 0.004);
    this.sparkGeometry.instanceCount = Math.max(1, Math.round(SPARK_COUNT * quality));

    const points = { seconds, pixelRatio, depth, quality };
    this.updatePoints(this.burstMaterial, this.burstGeometry, BURST_COUNT, 0.55, 0.012, points);
    this.updatePoints(this.emberMaterial, this.emberGeometry, EMBER_COUNT, 0.5, 0.009, points);
  }

  /**
   * @param reach  How far the points travel, as a fraction of the screen diagonal.
   * @param pointSize  Point size, as a fraction of the screen diagonal.
   */
  private updatePoints(
    material: THREE.ShaderMaterial,
    geometry: THREE.BufferGeometry,
    count: number,
    reach: number,
    pointSize: number,
    frame: { seconds: number; pixelRatio: number; depth: number; quality: number },
  ): void {
    const u = material.uniforms;
    u.uTime.value = frame.seconds;
    u.uDuration.value = this.duration / 1000;
    u.uReach.value = this.size * reach;
    // The soft falloff only shows about half of each sprite, so draw sprites at twice the size.
    u.uSize.value = Math.max(5, this.size * pointSize) * frame.pixelRatio * 2;
    u.uDepth.value = frame.depth;
    geometry.setDrawRange(0, Math.max(1, Math.round(count * frame.quality)));
  }
}
