import * as THREE from 'three';
import { ADDITIVE } from './scene';

/** How particles move and how many are drawn this frame. */
export interface ParticleFrame {
  /** Speed multiplier. */
  speed: number;
  /** Seconds of past motion each streak covers, so faster particles leave longer streaks. */
  tail: number;
  /** Fraction of the particles to draw. */
  quality: number;
}

const VERTEX_INPUTS = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uSpeed;
  uniform float uTail;
  uniform float uWidth;
  varying float vAlong;
  varying float vAcross;
  varying float vAlpha;
  varying float vHeat;
`;

/**
 * Lays a ribbon along the path the particle took; the particle itself is not drawn.
 * `position` holds x: 0 at the front to 1 at the end, y: side (-1 or 1). The ribbon has
 * a constant width and the fragment shader tapers the light inside it, because a ribbon
 * that narrows to a point distorts whatever is interpolated across it.
 */
const VERTEX_MAIN = /* glsl */ `
  const float STEP = 0.004;
  void main() {
    float alpha;
    float heat;
    float size;
    look(alpha, heat, size);
    // The streak never reaches back past the particle's birth.
    float span = min(uTail, age());
    vec3 at = motion(position.x * span);
    vec4 here = modelViewMatrix * vec4(at, 1.0);
    vec2 heading = (motion(position.x * span - STEP) - at).xy;
    float moved = length(heading);
    heading = moved > 1e-5 ? heading / moved : vec2(0.0, 1.0);
    float halfWidth = uWidth * size;
    here.xy += vec2(-heading.y, heading.x) * position.y * halfWidth;
    gl_Position = projectionMatrix * here;
    vAlong = position.x;
    vAcross = position.y;
    // A particle that has almost stopped would leave a stub, not a streak, so it fades away.
    float streakLength = moved / STEP * span * modelViewMatrix[0][0];
    vAlpha = alpha * smoothstep(3.0, 10.0, streakLength / halfWidth);
    vHeat = heat;
  }
`;

/** A needle of light: a sharp front, widest just behind it, thinning and fading to the end. */
const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlong;
  varying float vAcross;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float front = smoothstep(0.0, 0.14, vAlong);
    float width = max(front * (1.0 - 0.7 * vAlong), 0.02);
    float d = vAcross * vAcross / (width * width);
    float fade = front * pow(max(1.0 - vAlong, 0.0), 1.4);
    vec3 color = mix(uColor, vec3(1.0), exp(-d * 8.0) * fade * (0.4 + vHeat * 0.5));
    gl_FragColor = vec4(color, exp(-d * 3.5) * fade * vAlpha * uOpacity);
  }
`;

function ribbonGeometry(count: number, segments: number): THREE.InstancedBufferGeometry {
  // One pair of vertices per row, from the front to the end.
  const rows = Array.from({ length: segments + 1 }, (_, i) => i / segments);
  const vertices = rows.flatMap((along) => [along, -1, 0, along, 1, 0]);
  const index = rows.slice(1).flatMap((_, row) => [0, 1, 2, 2, 1, 3].map((corner) => row * 2 + corner));
  const seeds = Float32Array.from({ length: count * 3 }, () => Math.random());

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(index);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 3));
  return geometry;
}

/**
 * Streaks of light left by moving particles, animated entirely on the GPU. Each one runs
 * through its particle's recent positions, so it curves with the motion.
 *
 * `motion` is GLSL that can use `aSeed` (three random numbers per particle), `uTime`
 * (seconds) and `uSpeed`, and must define:
 * - `float age()`: seconds since the particle appeared
 * - `vec3 motion(float back)`: where it was `back` seconds ago
 * - `void look(out float alpha, out float heat, out float size)`: heat whitens the front
 *
 * `segments` is how many straight pieces make up a streak.
 */
export class Streaks {
  readonly mesh: THREE.Mesh;
  readonly uniforms: Record<string, THREE.IUniform>;
  private readonly geometry: THREE.InstancedBufferGeometry;

  constructor(
    private readonly count: number,
    color: string,
    motion: string,
    segments: number,
    uniforms: Record<string, THREE.IUniform> = {},
  ) {
    this.uniforms = {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uSpeed: { value: 1 },
      uTail: { value: 0 },
      uWidth: { value: 1 },
      ...uniforms,
    };
    this.geometry = ribbonGeometry(count, segments);
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX_INPUTS + motion + VERTEX_MAIN,
      fragmentShader: FRAGMENT,
      // Ribbons turn over as they curve.
      side: THREE.DoubleSide,
      ...ADDITIVE,
    });
    this.mesh = new THREE.Mesh(this.geometry, material);
  }

  /** @param width  Half the width of an average streak, in world units (CSS pixels). */
  update(time: number, width: number, frame: ParticleFrame): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uSpeed.value = frame.speed;
    this.uniforms.uTail.value = frame.tail;
    this.uniforms.uWidth.value = width;
    this.geometry.instanceCount = Math.max(1, Math.round(this.count * frame.quality));
  }
}
