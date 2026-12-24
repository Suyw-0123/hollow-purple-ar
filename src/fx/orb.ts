import * as THREE from 'three';
import { Aura, type AuraKind } from './aura';
import { ADDITIVE, getGlowTexture, shaderQuad, type ShaderQuad } from './scene';
import { Streaks, type ParticleFrame } from './streaks';
import { Trail } from './trail';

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
  /** Ripples or bolts around the core. */
  aura: AuraKind;
  particleCount: number;
  /** Chance that a particle spirals outward: 0 is all inward, 1 all outward, between is random. */
  outward: number;
  /** How far a particle turns around the core in its life, in radians (each varies by up to 40%). */
  turn: number;
  /** Life of a particle, relative to Blue and Red. */
  life: number;
  /** How far the spirals may lean out of the screen plane, in radians. */
  tilt: number;
  /** How far particles reach, in core radii. */
  spread: number;
  /** Half the width of a particle's streak, in core radii. */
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

/** Blue: attraction. Every particle spirals inward. */
export const BLUE_STYLE: OrbStyle = {
  color: '#2f7dff',
  core: '#e3f1ff',
  particle: '#7cc8ff',
  aura: 'inward',
  particleCount: 150,
  outward: 0,
  turn: 2.6,
  life: 1,
  tilt: 0,
  spread: 2.7,
  particleSize: 0.1,
  halo: 4.2,
  intensity: 1,
  pulse: 0.02,
  trail: { color: '#3f8cff', life: 0.45 },
};

/** Red: repulsion. Every particle flies outward, turning only a little. */
export const RED_STYLE: OrbStyle = {
  color: '#ff2b3a',
  core: '#fff0e6',
  particle: '#ff7a55',
  aura: 'outward',
  particleCount: 150,
  outward: 1,
  turn: 0.8,
  life: 1,
  tilt: 0,
  spread: 2.7,
  particleSize: 0.1,
  halo: 4.2,
  intensity: 1,
  pulse: 0.02,
  trail: { color: '#ff3a4a', life: 0.45 },
};

/** Purple: bigger, brighter, slow pulse. Blue and Red combined: particles randomly gather or scatter. */
export const PURPLE_STYLE: OrbStyle = {
  color: '#9d3dff',
  core: '#f7ecff',
  particle: '#d39bff',
  aura: 'bolts',
  particleCount: 240,
  outward: 0.5,
  turn: 2.7,
  life: 1.6,
  tilt: 1.1,
  spread: 3,
  particleSize: 0.085,
  halo: 5,
  intensity: 1.3,
  pulse: 0.06,
};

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

/**
 * Particles spiral either out of the core or into it, in core radii (see Streaks). When
 * one dies it starts over, and `roll` gives it a new random path for that life.
 */
const SPIRAL_MOTION = /* glsl */ `
  uniform float uSpread;
  uniform float uOutward;
  uniform float uTurn;
  uniform float uLife;
  uniform float uTilt;

  float life() { return (0.9 + aSeed.z * 0.9) * uLife / uSpeed; }
  float lives() { return uTime / life() + aSeed.x; }
  /** How far through its life the particle was, 0-1. */
  float phase(float back) { return fract(lives()) - back / life(); }
  float age() { return phase(0.0) * life(); }

  /** A random number that stays the same for one life. Different ids are independent. */
  float roll(float id) {
    float number = mod(floor(lives()), 61.0);
    return fract(sin(dot(vec3(aSeed.xy * 41.0, number + id * 17.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  }
  bool scatters() { return roll(1.0) < uOutward; }

  vec3 motion(float back) {
    float p = clamp(phase(back), 0.0, 1.02);
    float outer = uSpread * (0.6 + 0.65 * roll(2.0));
    // Scattering slows down as it leaves; gathering speeds up as it falls.
    float r = scatters() ? mix(0.5, outer, pow(p, 0.7)) : mix(outer, 0.45, p * p);
    float a = roll(3.0) * 6.2831853 + p * uTurn * mix(0.6, 1.4, roll(4.0));
    vec2 flat2 = vec2(cos(a), sin(a)) * r;
    // Lean the spiral over around a random axis.
    float lean = (roll(5.0) * 2.0 - 1.0) * uTilt;
    float axis = roll(6.0) * 3.1415927;
    vec2 u = vec2(cos(axis), sin(axis));
    vec2 v = vec2(-u.y, u.x);
    float across = dot(flat2, v);
    return vec3(u * dot(flat2, u) + v * across * cos(lean), across * sin(lean));
  }

  void look(out float alpha, out float heat, out float size) {
    float p = phase(0.0);
    // Lives last well under half a second, so most of each one goes to fading in and out.
    alpha = smoothstep(0.0, 0.35, p) * (1.0 - smoothstep(0.55, 1.0, p));
    heat = aSeed.z;
    size = 0.45 + aSeed.z * 0.9;
  }
`;

/** Enough for a tight spiral to look curved. */
const TAIL_SEGMENTS = 12;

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

  private readonly core: ShaderQuad;
  private readonly halo: THREE.Mesh;
  private readonly aura: Aura;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly particles: Streaks;
  private readonly haloColor: THREE.Color;

  constructor(readonly style: OrbStyle) {
    this.haloColor = new THREE.Color(style.color);

    this.haloMaterial = new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: style.color, ...ADDITIVE });
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.haloMaterial);
    this.aura = new Aura(style.aura, style.particle);

    this.core = shaderQuad(CORE_FRAGMENT, {
      uColor: { value: new THREE.Color(style.color) },
      uCore: { value: new THREE.Color(style.core) },
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uIntensity: { value: style.intensity },
      uSeed: { value: Math.random() * 50 },
    });

    this.particles = new Streaks(style.particleCount, style.particle, SPIRAL_MOTION, TAIL_SEGMENTS, {
      uSpread: { value: style.spread },
      uOutward: { value: style.outward },
      uTurn: { value: style.turn },
      uLife: { value: style.life },
      uTilt: { value: style.tilt },
    });

    [this.halo, this.aura.mesh, this.core, this.particles.mesh].forEach((object, order) => {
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
   * @param pixelRatio  Renderer pixel ratio (trail point sizes are in device pixels).
   * @param depth       Camera distance to the z = 0 plane.
   * @param reach       Size of the field around the core, relative to the style.
   */
  update(time: number, pixelRatio: number, depth: number, frame: ParticleFrame, reach: number): void {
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

    const core = this.core.material.uniforms;
    core.uTime.value = time;
    core.uOpacity.value = this.opacity;
    core.uIntensity.value = intensity;

    this.haloMaterial.color.copy(this.haloColor).multiplyScalar(intensity * 1.25);
    this.haloMaterial.opacity = 0.9 * this.opacity;

    this.aura.update(time, this.opacity, reach);
    // The first thing to go on a phone that struggles.
    this.aura.mesh.visible = frame.quality >= 0.5;

    this.particles.uniforms.uSpread.value = s.spread * reach;
    this.particles.uniforms.uOpacity.value = this.opacity * Math.min(1.5, this.boost);
    this.particles.update(time, s.particleSize * this.group.scale.x, frame);
  }
}
