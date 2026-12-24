import * as THREE from 'three';
import type { Vec2 } from '../gesture/features';
import { shaderQuad, type ShaderQuad } from './scene';

const LIGHTNING = /* glsl */ `
  float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }

  // Straight lines between random heights: the sharp kinks of a bolt.
  float kinks(float x, float seed) {
    float i = floor(x);
    return mix(hash(i + seed), hash(i + 1.0 + seed), fract(x)) - 0.5;
  }
  float jag(float x, float seed) {
    return kinks(x * 3.0, seed) + 0.5 * kinks(x * 7.0, seed + 37.0) + 0.25 * kinks(x * 15.0, seed + 71.0);
  }

  // A thin bright line with a soft glow, at distance d from its center.
  float bolt(float d, float width) {
    return exp(-d * d / (width * width)) + 0.3 * exp(-d / (width * 4.0));
  }

  // A new random shape on every beat; kept small so the hash stays precise.
  float beat(float clock, float id) { return mod(floor(clock), 89.0) * 7.0 + id * 31.0; }
`;

/** How far an aura reaches at full size, in core radii. */
const AURA_REACH = 3.2;

const RIPPLES = /* glsl */ `
  float ring(float r, float radius, float width) {
    float d = (r - radius) / width;
    return exp(-d * d);
  }
`;

/** Each aura defines `float aura(vec2 p, float r)`: brightness at p, in core radii. */
const AURA_LIGHT = {
  // Attraction: rings collapse into the core, tightening and speeding up as they fall.
  inward: /* glsl */ `
    ${RIPPLES}
    float aura(vec2 p, float r) {
      float light = 0.0;
      for (int i = 0; i < 3; i++) {
        float k = fract(uTime * 0.85 + float(i) / 3.0);
        float seen = smoothstep(0.1, 0.65, k) * (1.0 - smoothstep(0.85, 1.0, k));
        light += ring(r, mix(2.9, 0.6, pow(k, 1.4)), mix(0.14, 0.05, k)) * seen;
      }
      return light * 0.5;
    }
  `,
  // Repulsion: sharp pulses burst off the surface and thin out.
  outward: /* glsl */ `
    ${RIPPLES}
    float aura(vec2 p, float r) {
      float light = 0.0;
      for (int i = 0; i < 2; i++) {
        float k = fract(uTime * 1.3 + float(i) / 2.0);
        light += ring(r, mix(0.6, 3.0, 1.0 - (1.0 - k) * (1.0 - k)), mix(0.05, 0.14, k)) * (1.0 - k) * (1.0 - k);
      }
      return light * 0.75;
    }
  `,
  // Unstable power: short bolts strike out of the core in random directions.
  bolts: /* glsl */ `
    ${LIGHTNING}
    float aura(vec2 p, float r) {
      float light = 0.0;
      for (int i = 0; i < 4; i++) {
        float id = float(i);
        float clock = uTime * (4.0 + id * 0.7) + id * 0.37;
        float seed = beat(clock, id);
        float angle = hash(seed) * 6.2831853;
        // Turn the plane so this bolt runs along +x.
        vec2 q = vec2(cos(angle) * p.x + sin(angle) * p.y, cos(angle) * p.y - sin(angle) * p.x);
        float reach = 1.7 + 1.4 * hash(seed + 5.0);
        float along = smoothstep(0.4, 0.8, q.x) * (1.0 - smoothstep(reach * 0.6, reach, q.x));
        light += bolt(abs(q.y - jag(q.x, seed) * 0.6), 0.05) * along * (1.0 - fract(clock)) * 1.5;
      }
      return light;
    }
  `,
};
export type AuraKind = keyof typeof AURA_LIGHT;

/** What makes each orb's nature visible around its core: see AURA_LIGHT. */
export class Aura {
  readonly mesh: ShaderQuad;

  constructor(kind: AuraKind, color: string) {
    this.mesh = shaderQuad(
      /* glsl */ `
        uniform vec3 uColor;
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        ${AURA_LIGHT[kind]}
        void main() {
          vec2 p = (vUv * 2.0 - 1.0) * ${AURA_REACH.toFixed(1)};
          float r = length(p);
          if (r > ${AURA_REACH.toFixed(1)}) discard;
          float light = aura(p, r);
          gl_FragColor = vec4(mix(uColor, vec3(1.0), clamp(light * 0.7, 0.0, 1.0)), min(light, 1.0) * uOpacity);
        }
      `,
      { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uOpacity: { value: 0 } },
    );
  }

  /** @param reach  Size relative to AURA_REACH. */
  update(time: number, opacity: number, reach: number): void {
    this.mesh.scale.setScalar(AURA_REACH * reach);
    this.mesh.material.uniforms.uTime.value = time;
    this.mesh.material.uniforms.uOpacity.value = opacity;
  }
}

/**
 * Lightning between Blue and Red. It strengthens as the fingers close, hinting that
 * pressing them together is the next step.
 */
export class LightningArc {
  readonly mesh = shaderQuad(
    /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      varying vec2 vUv;
      ${LIGHTNING}
      void main() {
        float x = vUv.x;
        float y = vUv.y * 2.0 - 1.0;
        // Pinned to both orbs, free in the middle.
        float slack = sin(x * 3.1415927);
        float light = 0.0;
        for (int i = 0; i < 3; i++) {
          float id = float(i);
          float clock = uTime * (6.0 + id * 1.3) + id * 0.4;
          float seed = beat(clock, id);
          float path = (jag(x, seed) * 0.8 + (hash(seed + 3.0) - 0.5) * 0.9) * slack;
          light += bolt(abs(y - path), 0.045) * (1.0 - 0.7 * fract(clock));
        }
        light *= smoothstep(0.0, 0.08, x) * (1.0 - smoothstep(0.92, 1.0, x)) * (1.0 - smoothstep(0.7, 1.0, abs(y)));
        vec3 color = mix(vec3(0.3, 0.55, 1.0), vec3(1.0, 0.25, 0.4), x);
        gl_FragColor = vec4(mix(color, vec3(1.0), clamp(light * 0.6, 0.0, 1.0)), min(light, 1.0) * uStrength);
      }
    `,
    { uTime: { value: 0 }, uStrength: { value: 0 } },
  );

  constructor() {
    this.mesh.renderOrder = 5;
  }

  /**
   * @param from      Blue's position in world units; `to` is Red's.
   * @param radius    Core radius of the orbs, which sets how far the bolts may stray.
   * @param strength  0-1; 0 hides it.
   */
  update(time: number, from: THREE.Vector3, to: THREE.Vector3, radius: number, strength: number): void {
    this.mesh.visible = strength > 0.01;
    if (!this.mesh.visible) return;
    const along: Vec2 = { x: to.x - from.x, y: to.y - from.y };
    const length = Math.max(1, Math.hypot(along.x, along.y));
    this.mesh.position.lerpVectors(from, to, 0.5);
    this.mesh.rotation.z = Math.atan2(along.y, along.x);
    this.mesh.scale.set(length / 2, Math.max(radius * 1.8, length * 0.35), 1);
    this.mesh.material.uniforms.uTime.value = time;
    this.mesh.material.uniforms.uStrength.value = strength;
  }
}
