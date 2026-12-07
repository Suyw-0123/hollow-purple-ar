import * as THREE from 'three';
import { ADDITIVE, SOFT_POINT_FRAGMENT, getGlowTexture, seededPoints } from './scene';
import { Trail } from './trail';

export type ParticleMode = 'inward' | 'outward' | 'orbit';

/** Motion trail settings: a fading streak left wherever the orb moves. */
export interface OrbTrail {
  color: string;
  /** Seconds each part of the streak stays visible. */
  life: number;
}

export interface OrbStyle {
  /** Body, halo and particle color. */
  color: string;
  /** Color of the hot center. */
  core: string;
  /** Particle tint. */
  particle: string;
  particleMode: ParticleMode;
  particleCount: number;
  /** How far particles reach, in core radii. */
  spread: number;
  /** Particle diameter, in core radii. */
  particleSize: number;
  /** Halo size, in core radii. */
  halo: number;
  /** Brightness multiplier. */
  intensity: number;
  /** Size pulse amplitude (0.05 = ±5%). */
  pulse: number;
  /** Streak left behind while the orb moves; omit for none. */
  trail?: OrbTrail;
}

/** Blue: particles are pulled in. */
export const BLUE_STYLE: OrbStyle = {
  color: '#2f7dff',
  core: '#e3f1ff',
  particle: '#7cc8ff',
  particleMode: 'inward',
  particleCount: 220,
  spread: 2.7,
  particleSize: 0.15,
  halo: 4.2,
  intensity: 1,
  pulse: 0.02,
  trail: { color: '#3f8cff', life: 0.45 },
};

/** Red: particles are pushed out. */
export const RED_STYLE: OrbStyle = {
  color: '#ff2b3a',
  core: '#fff0e6',
  particle: '#ff7a55',
  particleMode: 'outward',
  particleCount: 220,
  spread: 2.7,
  particleSize: 0.15,
  halo: 4.2,
  intensity: 1,
  pulse: 0.02,
  trail: { color: '#ff3a4a', life: 0.45 },
};

/** Purple: bigger, brighter, particles circle it, slow pulse. */
export const PURPLE_STYLE: OrbStyle = {
  color: '#9d3dff',
  core: '#f7ecff',
  particle: '#d39bff',
  particleMode: 'orbit',
  particleCount: 360,
  spread: 3,
  particleSize: 0.13,
  halo: 5,
  intensity: 1.3,
  pulse: 0.06,
};

const MODE_INDEX: Record<ParticleMode, number> = { inward: 0, outward: 1, orbit: 2 };

const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/** A glowing ball: hot center, soft falloff and a swirl of value noise. */
const CORE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uCore;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uIntensity;
  uniform float uSeed;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r >= 1.0) discard;
    // Sample the noise in a frame that spins faster toward the center.
    float a = uTime * 2.4 + (1.0 - r) * 3.0;
    mat2 spin = mat2(cos(a), -sin(a), sin(a), cos(a));
    vec2 q = spin * p;
    float n = noise(q * 3.2 + uSeed) * 0.6 + noise(q * 7.0 - uTime * 1.3 + uSeed) * 0.4;
    float body = pow(1.0 - r, 1.2);
    float core = exp(-r * r * 14.0);
    float rim = smoothstep(0.4, 0.78, r) * (1.0 - smoothstep(0.78, 1.0, r));
    vec3 color = uColor * (body * (0.7 + 0.9 * n) + rim * 0.8 * n) + uCore * core * 1.6;
    float alpha = clamp(body * 1.4 + core, 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(color * uIntensity, alpha);
  }
`;

/** Particles in core-radius units; their motion depends on uMode (0 inward, 1 outward, 2 orbit). */
const PARTICLE_VERTEX = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uMode;
  uniform float uSpread;
  uniform float uSize;
  uniform float uDepth;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vHeat;

  void main() {
    float life = 0.9 + aSeed.z * 0.9;
    float phase = fract(uTime / life + aSeed.x);
    float angle = aSeed.y * 6.2831853;
    vec3 pos;
    float alpha;
    if (uMode < 0.5) {
      // Pulled from the edge of the field into the core, spinning faster as it falls.
      float r = mix(uSpread, 0.45, phase * phase);
      float a = angle + phase * 2.6;
      pos = vec3(cos(a) * r, sin(a) * r, 0.0);
      alpha = smoothstep(0.0, 0.3, phase) * (1.0 - smoothstep(0.85, 1.0, phase));
    } else if (uMode < 1.5) {
      // Sprayed out from the surface, fading as it leaves.
      float r = mix(0.6, uSpread * 1.25, sqrt(phase));
      float a = angle + phase * 0.8;
      pos = vec3(cos(a) * r, sin(a) * r, 0.0);
      alpha = (1.0 - phase) * smoothstep(0.0, 0.08, phase);
    } else {
      // Tilted rings circling the core in both directions.
      float speed = (1.4 + aSeed.z * 2.0) * (aSeed.x > 0.5 ? 1.0 : -1.0);
      float a = angle + uTime * speed;
      float r = 1.15 + fract(aSeed.x * 7.13) * (uSpread - 1.15);
      float tilt = (aSeed.z - 0.5) * 2.6;
      float roll = aSeed.y * 3.14159;
      vec3 ring = vec3(cos(a) * r, sin(a) * r * cos(tilt), sin(a) * r * sin(tilt));
      pos = vec3(ring.x * cos(roll) - ring.y * sin(roll), ring.x * sin(roll) + ring.y * cos(roll), ring.z);
      alpha = 0.55 + 0.45 * sin(uTime * 4.0 + aSeed.y * 40.0);
    }
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * (0.45 + aSeed.z * 0.9) * (uDepth / max(-mv.z, 1.0));
    vAlpha = alpha * uOpacity;
    vHeat = aSeed.z;
  }
`;

// Motion trail tuning, relative to the core radius.
const TRAIL_CAPACITY = 200;
/** Distance between trail points; much smaller than a point, so the streak looks continuous. */
const TRAIL_SPACING = 0.25;
/** Trail point sprite size; narrower than the halo so the streak stands out from it. */
const TRAIL_SIZE = 2.4;
const TRAIL_ALPHA = 0.5;

/**
 * One glowing orb. Blue, Red and Purple are all this component with a different style.
 * The group is scaled by the core radius, so everything inside is in core radii.
 */
export class Orb {
  readonly group = new THREE.Group();
  /** Streak in world space behind the orb, if the style has one. */
  readonly trail: Trail | null;
  /** 0–1, set by the effects controller every frame. */
  opacity = 0;
  /** Extra brightness, e.g. while merging. */
  boost = 1;

  private readonly core: THREE.Mesh;
  private readonly halo: THREE.Mesh;
  private readonly coreMaterial: THREE.ShaderMaterial;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly particleMaterial: THREE.ShaderMaterial;
  private readonly particleGeometry: THREE.BufferGeometry;
  private readonly haloColor: THREE.Color;

  constructor(readonly style: OrbStyle) {
    const quad = new THREE.PlaneGeometry(2, 2);
    this.haloColor = new THREE.Color(style.color);

    this.haloMaterial = new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: style.color, ...ADDITIVE });
    this.halo = new THREE.Mesh(quad, this.haloMaterial);

    this.coreMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(style.color) },
        uCore: { value: new THREE.Color(style.core) },
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uIntensity: { value: style.intensity },
        uSeed: { value: Math.random() * 50 },
      },
      vertexShader: QUAD_VERTEX,
      fragmentShader: CORE_FRAGMENT,
      ...ADDITIVE,
    });
    this.core = new THREE.Mesh(quad, this.coreMaterial);

    this.particleGeometry = seededPoints(style.particleCount);
    this.particleMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(style.particle) },
        uTime: { value: 0 },
        uMode: { value: MODE_INDEX[style.particleMode] },
        uSpread: { value: style.spread },
        uSize: { value: 1 },
        uDepth: { value: 1 },
        uOpacity: { value: 0 },
      },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: SOFT_POINT_FRAGMENT,
      ...ADDITIVE,
    });
    const particles = new THREE.Points(this.particleGeometry, this.particleMaterial);

    [this.halo, this.core, particles].forEach((object, order) => {
      object.frustumCulled = false;
      object.renderOrder = order;
      this.group.add(object);
    });
    this.group.visible = false;

    this.trail = style.trail ? new Trail(style.trail.color, TRAIL_CAPACITY, style.trail.life) : null;
  }

  /** Everything this orb draws; add all of it to the scene. */
  get objects(): THREE.Object3D[] {
    return this.trail ? [this.trail.points, this.group] : [this.group];
  }

  /** Places the orb at `position` (world units) with a core radius of `radius` CSS pixels. */
  place(position: THREE.Vector3, radius: number): void {
    this.group.position.copy(position);
    this.group.scale.setScalar(Math.max(radius, 0.01));
  }

  /**
   * @param time        Effect clock in seconds.
   * @param pixelRatio  Renderer pixel ratio (point sizes are in device pixels).
   * @param depth       Camera distance to the z = 0 plane.
   * @param quality     Fraction of particles to draw.
   */
  update(time: number, pixelRatio: number, depth: number, quality: number): void {
    const visible = this.opacity > 0.003;
    this.group.visible = visible;
    if (this.trail) {
      if (visible) {
        const radius = this.group.scale.x;
        this.trail.follow(
          this.group.position,
          radius * TRAIL_SPACING,
          radius * TRAIL_SIZE * pixelRatio,
          TRAIL_ALPHA * this.opacity * Math.min(this.boost, 2),
          time,
        );
      } else {
        this.trail.stop();
      }
      this.trail.update(time, depth);
    }
    if (!visible) return;

    const s = this.style;
    const pulse = 1 + s.pulse * Math.sin(time * 6.5);
    const intensity = s.intensity * this.boost;
    this.core.scale.setScalar(pulse);
    this.halo.scale.setScalar(s.halo * pulse);

    const core = this.coreMaterial.uniforms;
    core.uTime.value = time;
    core.uOpacity.value = this.opacity;
    core.uIntensity.value = intensity;

    this.haloMaterial.color.copy(this.haloColor).multiplyScalar(intensity * 1.25);
    this.haloMaterial.opacity = 0.9 * this.opacity;

    const particles = this.particleMaterial.uniforms;
    particles.uTime.value = time;
    particles.uOpacity.value = this.opacity * Math.min(1.5, this.boost);
    // The soft falloff only shows about half of each point sprite, so draw sprites at twice the size.
    particles.uSize.value = s.particleSize * this.group.scale.x * pixelRatio * 2;
    particles.uDepth.value = depth;
    this.particleGeometry.setDrawRange(0, Math.max(1, Math.round(s.particleCount * quality)));
  }
}
