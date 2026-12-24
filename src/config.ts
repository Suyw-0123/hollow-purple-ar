/**
 * Every gesture threshold and timing parameter.
 *
 * The numbers are starting points. Tune them on a real phone with the debug
 * panel (open the page with ?debug=1): its sliders edit this object live, and
 * "Copy" puts the current values on the clipboard so they can be pasted back here.
 */
export const config = {
  // --- Finger extension ------------------------------------------------------
  /** Root–second joint–tip angle (degrees, world landmarks) above which a finger is extended. */
  extendedDeg: 160,
  /** Angle below which a finger is curled. In between, the previous judgment is kept. */
  curledDeg: 120,
  /**
   * Fallback for an unstable fist: accept "no finger extended" instead of "all four
   * fingers curled". The rear camera only sees the back of the hand, so the fingertips
   * of a fist are hidden and the model has to guess where they are.
   */
  relaxedFist: false,

  // --- Gesture transitions ---------------------------------------------------
  /** Consecutive tracking frames a condition must hold before the state changes. */
  confirmFrames: 3,
  /** Index tip to middle tip distance, in palms, below which the fingers are pressed together. */
  pinchRatio: 0.25,
  /** How long the fingers must stay pressed together before merging starts. */
  pinchHoldMs: 600,
  /** How long an open palm must be held to cancel. */
  openPalmHoldMs: 300,
  /** How long the hand may be out of view before a charge is cancelled. */
  handLostMs: 1000,

  // --- Flick detection (PURPLE only) -----------------------------------------
  /** Index tip speed on screen, in palms per second, that counts as a flick. */
  flickSpeed: 4,
  /** Consecutive frames the speed must stay above flickSpeed. */
  flickFrames: 2,
  /** Palm size drop (0.15 = 15%) that counts as pushing the hand away from the camera. */
  pushShrink: 0.15,
  /** Time window for the palm size drop. */
  pushWindowMs: 150,
  /** Losing the hand right after moving faster than this fraction of flickSpeed also fires. */
  lostSpeedRatio: 0.5,

  // --- Landmark smoothing (One Euro Filter, speeds in palms per second) -------
  /** Cutoff frequency (Hz) while the hand is still. Lower is steadier but lags more. */
  filterMinCutoff: 1.5,
  /** How fast the cutoff rises with speed. Higher means less lag during fast moves. */
  filterBeta: 4,
  /** Cutoff frequency (Hz) of the speed estimate that drives the adaptive cutoff. */
  filterDCutoff: 1,

  // --- Effect timing -----------------------------------------------------------
  orbFadeInMs: 300,
  orbFadeOutMs: 300,
  /** Blue and Red spiralling into Purple. */
  mergeMs: 500,
  flightMs: 500,
  explosionMs: 1800,

  // --- Particles -----------------------------------------------------------------
  /** Speed multiplier for every orb and explosion particle. */
  particleSpeed: 4.5,
  /** How much of its recent path each particle's streak covers. Only the streak is drawn. */
  particleTailMs: 200,
  /** Size of the streaks, ripples and bolts around an orb (1 = the reach set in its style). */
  particleRadius: 0.7,

  // --- Effect layout (in palms, i.e. multiples of the on-screen palm size) -----
  /** Distance from a fingertip to its orb's center, measured along the finger. */
  orbOffset: 0.3,
  /** Core radius of Blue and Red. */
  orbRadius: 0.22,
  /** Core radius of Purple. */
  purpleRadius: 0.36,
  /** Sideways drift of the projectile toward the flick direction, as a fraction of the shorter screen side. */
  flightDeflection: 0.12,
  /** How far above a straight-ahead flight the projectile ends up, as a fraction of the shorter screen side. */
  flightLift: 0.15,
};

export type Config = typeof config;

type NumericKey = { [K in keyof Config]: Config[K] extends number ? K : never }[keyof Config];

/** A numeric parameter the debug panel shows as a slider. */
export interface Tunable {
  key: NumericKey;
  min: number;
  max: number;
  step: number;
}

export const tunables: readonly Tunable[] = [
  { key: 'extendedDeg', min: 120, max: 180, step: 1 },
  { key: 'curledDeg', min: 60, max: 170, step: 1 },
  { key: 'confirmFrames', min: 1, max: 10, step: 1 },
  { key: 'pinchRatio', min: 0.05, max: 0.8, step: 0.01 },
  { key: 'pinchHoldMs', min: 0, max: 2000, step: 50 },
  { key: 'openPalmHoldMs', min: 0, max: 1500, step: 50 },
  { key: 'handLostMs', min: 200, max: 3000, step: 100 },
  { key: 'flickSpeed', min: 1, max: 15, step: 0.1 },
  { key: 'flickFrames', min: 1, max: 6, step: 1 },
  { key: 'pushShrink', min: 0.05, max: 0.5, step: 0.01 },
  { key: 'pushWindowMs', min: 50, max: 500, step: 10 },
  { key: 'lostSpeedRatio', min: 0, max: 1, step: 0.05 },
  { key: 'filterMinCutoff', min: 0.05, max: 10, step: 0.05 },
  { key: 'filterBeta', min: 0, max: 30, step: 0.1 },
  { key: 'filterDCutoff', min: 0.1, max: 10, step: 0.1 },
  { key: 'orbOffset', min: 0, max: 1, step: 0.01 },
  { key: 'mergeMs', min: 200, max: 1500, step: 50 },
  { key: 'explosionMs', min: 800, max: 3000, step: 100 },
  { key: 'flightLift', min: 0, max: 0.6, step: 0.01 },
  { key: 'particleSpeed', min: 0.2, max: 10, step: 0.1 },
  { key: 'particleTailMs', min: 0, max: 500, step: 10 },
  { key: 'particleRadius', min: 0.3, max: 1.5, step: 0.05 },
];
