import * as THREE from 'three';
import { ADDITIVE } from './scene';

/** How particles move and how many are drawn this frame. */
export interface ParticleFrame {
  /** Speed multiplier. */
  speed: number;
  /** Seconds of past motion each tail covers, so faster particles get longer tails. */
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
  varying float vAcross;
  varying float vCap;
  varying float vFade;
  varying float vAlpha;
  varying float vHeat;
`;

/**
 * Draws a round head, and a thinner tail laid along the path the particle took. A slow
 * particle's tail stays inside its head, so it simply looks like a dot. `position` holds
 * x: 0 at the head to 1 at the end of the tail, y: side (-1 or 1), z: front or back of
 * the head (1 or -1), or 0 for the tail.
 */
const VERTEX_MAIN = /* glsl */ `
  const float STEP = 0.004;
  void main() {
    float alpha;
    float heat;
    float size;
    look(alpha, heat, size);
    // The tail never reaches back past the particle's birth.
    float back = min(position.x * uTail, age());
    vec3 at = motion(back);
    vec4 here = modelViewMatrix * vec4(at, 1.0);
    vec2 heading = (motion(back - STEP) - at).xy;
    heading = dot(heading, heading) > 1e-9 ? normalize(heading) : vec2(0.0, 1.0);
    bool isTail = position.z == 0.0;
    float halfWidth = uWidth * size;
    float across = position.y * halfWidth * (isTail ? 0.6 * mix(1.0, 0.25, position.x) : 1.0);
    here.xy += heading * position.z * halfWidth + vec2(-heading.y, heading.x) * across;
    gl_Position = projectionMatrix * here;
    vAcross = position.y;
    vCap = position.z;
    // The tail starts invisible under the head, so its flat front edge never shows.
    vFade = !isTail ? 1.0 : position.x == 0.0 ? 0.0 : pow(1.0 - position.x, 1.5);
    vAlpha = alpha;
    vHeat = heat;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAcross;
  varying float vCap;
  varying float vFade;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float d = vAcross * vAcross + vCap * vCap;
    if (d > 1.0) discard;
    vec3 color = mix(uColor, vec3(1.0), exp(-d * 12.0) * vFade * (0.35 + vHeat * 0.55));
    gl_FragColor = vec4(color, exp(-d * 3.5) * vFade * vAlpha * uOpacity);
  }
`;

function cometGeometry(count: number, segments: number): THREE.InstancedBufferGeometry {
  // Two rows of vertices for the head, then one per tail segment boundary.
  const rows = [[0, 1], [0, -1], ...Array.from({ length: segments + 1 }, (_, i) => [i / segments, 0])];
  const vertices = rows.flatMap(([along, cap]) => [along, -1, cap, along, 1, cap]);
  const index: number[] = [];
  for (let row = 0; row < rows.length - 1; row++) {
    if (row === 1) continue; // The head and the tail are separate pieces.
    const a = row * 2;
    index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  const seeds = Float32Array.from({ length: count * 3 }, () => Math.random());

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(index);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 3));
  return geometry;
}

/**
 * Glowing particles with comet tails, animated entirely on the GPU. Each tail runs
 * through the particle's own recent positions, so it curves with the motion.
 *
 * `motion` is GLSL that can use `aSeed` (three random numbers per particle), `uTime`
 * (seconds) and `uSpeed`, and must define:
 * - `float age()`: seconds since the particle appeared
 * - `vec3 motion(float back)`: where it was `back` seconds ago
 * - `void look(out float alpha, out float heat, out float size)`: heat whitens the head
 *
 * `segments` is how many straight pieces make up a tail.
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
    this.geometry = cometGeometry(count, segments);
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

  /** @param width  Half the width of an average particle, in world units (CSS pixels). */
  update(time: number, width: number, frame: ParticleFrame): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uSpeed.value = frame.speed;
    this.uniforms.uTail.value = frame.tail;
    this.uniforms.uWidth.value = width;
    this.geometry.instanceCount = Math.max(1, Math.round(this.count * frame.quality));
  }
}
