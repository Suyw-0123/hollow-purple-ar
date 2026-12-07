import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { Vec3 } from '../gesture/features';

// Pinned to the installed package version (see vite.config.ts); never @latest.
const WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${__TASKS_VISION_VERSION__}/wasm`;
const MODEL_URL = `${import.meta.env.BASE_URL}models/hand_landmarker.task`;

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
export type Delegate = 'GPU' | 'CPU';

export interface TrackedHand {
  /** 21 landmarks in video pixels: x right, y down, z relative depth on the same scale as x. */
  image: Vec3[];
  /** 21 landmarks in meters, origin near the center of the hand. */
  world: Vec3[];
}

function createLandmarker(fileset: WasmFileset, delegate: Delegate): Promise<HandLandmarker> {
  return HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    // Only one hand is tracked, and handedness is ignored: without mirroring,
    // MediaPipe's left/right labels can be swapped.
    numHands: 1,
  });
}

/** MediaPipe Hand Landmarker on the GPU, falling back to the CPU when the GPU fails. */
export class HandTracker {
  private constructor(
    private landmarker: HandLandmarker | null,
    private delegateInUse: Delegate,
    private readonly fileset: WasmFileset,
  ) {}

  static async create(): Promise<HandTracker> {
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    try {
      return new HandTracker(await createLandmarker(fileset, 'GPU'), 'GPU', fileset);
    } catch (err) {
      console.warn('GPU hand tracking is unavailable; using the CPU.', err);
      return new HandTracker(await createLandmarker(fileset, 'CPU'), 'CPU', fileset);
    }
  }

  get delegate(): Delegate {
    return this.delegateInUse;
  }

  /**
   * Detects the hand in the current video frame.
   * @param timestamp  Frame time in ms; must increase on every call.
   * @returns The hand, or null if none was found (or the tracker is restarting).
   */
  detect(video: HTMLVideoElement, timestamp: number): TrackedHand | null {
    if (!this.landmarker || video.videoWidth === 0) return null;

    let result: HandLandmarkerResult;
    try {
      result = this.landmarker.detectForVideo(video, timestamp);
    } catch (err) {
      if (this.delegateInUse !== 'GPU') throw err;
      this.switchToCpu(err);
      return null;
    }

    const image = result.landmarks[0];
    const world = result.worldLandmarks[0];
    if (!image || !world) return null;

    const w = video.videoWidth;
    const h = video.videoHeight;
    return {
      image: image.map((p) => ({ x: p.x * w, y: p.y * h, z: p.z * w })),
      world: world.map((p) => ({ x: p.x, y: p.y, z: p.z })),
    };
  }

  /** Some phones accept the GPU delegate but fail on the first frames (or lose the WebGL context later). */
  private switchToCpu(cause: unknown): void {
    console.error('GPU hand tracking failed; switching to the CPU.', cause);
    this.landmarker?.close();
    this.landmarker = null;
    this.delegateInUse = 'CPU';
    createLandmarker(this.fileset, 'CPU').then(
      (landmarker) => {
        this.landmarker = landmarker;
      },
      (err) => console.error('CPU hand tracking failed to start.', err),
    );
  }
}
