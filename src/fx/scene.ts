import * as THREE from 'three';
import type { Vec2 } from '../gesture/features';

// Colors are authored as display (sRGB) values and written straight to the canvas,
// so three.js must not convert them.
THREE.ColorManagement.enabled = false;

/** How a <video> with `object-fit: cover` is scaled and cropped inside the view. */
export interface CoverTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * `object-fit: cover` scales the video to fill the view and crops the overflow
 * evenly on both sides. Landmarks are relative to the full video frame, so they
 * must go through the same scale and crop offset to line up with the fingers.
 */
export function coverTransform(videoW: number, videoH: number, viewW: number, viewH: number): CoverTransform {
  if (videoW <= 0 || videoH <= 0) return { scale: 1, offsetX: 0, offsetY: 0 };
  const scale = Math.max(viewW / videoW, viewH / videoH);
  return {
    scale,
    offsetX: (viewW - videoW * scale) / 2,
    offsetY: (viewH - videoH * scale) / 2,
  };
}

/** Video pixels to view (CSS) pixels. */
export function videoToScreen(p: Vec2, cover: CoverTransform): Vec2 {
  return { x: cover.offsetX + p.x * cover.scale, y: cover.offsetY + p.y * cover.scale };
}

const FOV_DEG = 45;

/**
 * The transparent Three.js layer over the camera feed.
 *
 * World units are CSS pixels on the z = 0 plane: screen point (x, y) is world point
 * (x - width / 2, height / 2 - y, 0). Negative z goes into the scene with perspective,
 * which is how the projectile shrinks as it flies away.
 */
export class FxScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 1, 1e5);
  width = 1;
  height = 1;
  pixelRatio = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  }

  /** Distance from the camera to the z = 0 plane, in world units. */
  get depth(): number {
    return this.camera.position.z;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.position.set(0, 0, this.height / 2 / Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2)));
    this.camera.far = this.camera.position.z * 50;
    this.camera.updateProjectionMatrix();
  }

  /** Screen point to the world point on the z = 0 plane. */
  toWorld(p: Vec2, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(p.x - this.width / 2, this.height / 2 - p.y, 0);
  }

  /** World point to screen point. */
  toScreen(v: THREE.Vector3): Vec2 {
    const p = v.clone().project(this.camera);
    return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

/**
 * Lowers the particle count when the frame rate drops, and raises it again once
 * there has been headroom for a while. Measured over 2-second windows so a short
 * dip (e.g. the explosion) does not count.
 */
export class QualityController {
  /** Fraction of the particles to draw, 0.25–1. */
  level = 1;
  private frames = 0;
  private elapsed = 0;
  private goodWindows = 0;

  sample(dtMs: number): void {
    this.frames++;
    this.elapsed += dtMs;
    if (this.elapsed < 2000) return;
    const fps = (this.frames * 1000) / this.elapsed;
    this.frames = 0;
    this.elapsed = 0;
    if (fps < 28) {
      this.level = Math.max(0.25, this.level - 0.25);
      this.goodWindows = 0;
    } else if (fps > 50 && this.level < 1) {
      if (++this.goodWindows >= 3) {
        this.level = Math.min(1, this.level + 0.25);
        this.goodWindows = 0;
      }
    } else {
      this.goodWindows = 0;
    }
  }
}

let glowTexture: THREE.Texture | null = null;

/** A soft white radial gradient used for halos; materials tint it. */
export function getGlowTexture(): THREE.Texture {
  if (glowTexture) return glowTexture;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.18, 'rgba(255,255,255,0.6)');
    gradient.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  glowTexture = new THREE.CanvasTexture(canvas);
  return glowTexture;
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Shared settings for additive, always-on-top effect materials. */
export const ADDITIVE = {
  transparent: true,
  depthWrite: false,
  depthTest: false,
  blending: THREE.AdditiveBlending,
} as const;

/** Soft round point sprite with a white-hot center. Vertex shaders provide vAlpha and vHeat (0–1). */
export const SOFT_POINT_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float d = dot(c, c);
    if (d > 1.0) discard;
    vec3 color = mix(uColor, vec3(1.0), exp(-d * 12.0) * (0.35 + vHeat * 0.55));
    gl_FragColor = vec4(color, exp(-d * 3.5) * vAlpha);
  }
`;

const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export type ShaderQuad = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

/** An additive square of radius 1 facing the camera; the fragment shader gets `vUv` (0-1). */
export function shaderQuad(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): ShaderQuad {
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VERTEX, fragmentShader, ...ADDITIVE });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  return mesh;
}
