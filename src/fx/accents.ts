import * as THREE from 'three';
import { clamp01, shaderQuad } from './scene';

const RING_MS = 420;

/** A thin purple shockwave with a white crest, for the moments Purple forms and is fired. */
export class ShockRing {
  readonly mesh = shaderQuad(
    /* glsl */ `
      uniform float uRadius;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float r = length(vUv * 2.0 - 1.0);
        // A crisp front with a softer wake behind it.
        float d = (r - uRadius) / (r > uRadius ? 0.012 : 0.07);
        float strength = exp(-d * d);
        vec3 color = mix(vec3(0.62, 0.25, 1.0), vec3(1.0), pow(strength, 5.0));
        gl_FragColor = vec4(color, strength * uOpacity);
      }
    `,
    { uRadius: { value: 0 }, uOpacity: { value: 0 } },
  );
  private startedAt = -Infinity;

  constructor() {
    this.mesh.renderOrder = 11;
    this.mesh.visible = false;
  }

  /** @param size  Final radius in CSS pixels. */
  trigger(position: THREE.Vector3, size: number, now: number): void {
    this.mesh.position.copy(position);
    this.mesh.scale.setScalar(size);
    this.startedAt = now;
  }

  update(now: number): void {
    const t = (now - this.startedAt) / RING_MS;
    this.mesh.visible = t >= 0 && t < 1;
    if (!this.mesh.visible) return;
    this.mesh.material.uniforms.uRadius.value = 0.9 * (1 - (1 - t) ** 3);
    this.mesh.material.uniforms.uOpacity.value = (1 - t) ** 1.5;
  }
}

/** The four-pointed gleam on the distant orb just before it detonates. */
export class Glint {
  readonly mesh = shaderQuad(
    /* glsl */ `
      uniform float uStrength;
      varying vec2 vUv;
      float ray(vec2 p) { return exp(-abs(p.y) * 55.0 / (1.0 - 0.85 * min(abs(p.x), 1.0))) * pow(1.0 - min(abs(p.x), 1.0), 2.0); }
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        vec2 d = vec2(p.x + p.y, p.y - p.x);
        float light = ray(p) + 0.6 * ray(p.yx * 1.4) + 0.25 * (ray(d * 1.6) + ray(d.yx * 1.6));
        gl_FragColor = vec4(mix(vec3(0.8, 0.5, 1.0), vec3(1.0), clamp(light, 0.0, 1.0)), min(light, 1.0) * uStrength);
      }
    `,
    { uStrength: { value: 0 } },
  );

  constructor() {
    this.mesh.renderOrder = 12;
    this.mesh.visible = false;
  }

  /**
   * @param size      Length of the longest rays in CSS pixels at full strength.
   * @param strength  0-1; 0 hides it.
   */
  update(position: THREE.Vector3, size: number, strength: number): void {
    this.mesh.visible = strength > 0.01;
    if (!this.mesh.visible) return;
    this.mesh.position.copy(position);
    this.mesh.scale.setScalar(size * (0.3 + 0.7 * strength));
    this.mesh.material.uniforms.uStrength.value = clamp01(strength);
  }
}
