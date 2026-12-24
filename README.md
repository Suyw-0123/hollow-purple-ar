# Hollow Purple AR

A first-person AR hand-sign effect that runs in a mobile browser. Hold the phone in
your left hand, point the rear camera at your right hand (back of the hand toward the
camera, 30–60 cm away) and build the sign step by step:

1. **Make a fist**
2. **Raise your index finger**, straightened all the way: a blue orb appears
3. **Raise your middle finger**, straightened all the way and spread from the index
   finger in a V: a red orb appears
4. **Press the two fingers together and hold**: the orbs spiral into purple
5. **Flick forward**: purple flies up into the scene and explodes

Each step has its own sound, so turn the volume up.

Open your hand (or move it out of view for a second) to cancel at any point before firing.

**Live:** https://suyw-0123.github.io/hollow-purple-ar/ · with debug panel: [`?debug=1`](https://suyw-0123.github.io/hollow-purple-ar/?debug=1)

## Stack

- Vite + TypeScript, no framework
- [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) Hand Landmarker
  (GPU delegate, CPU fallback). The package is pinned to an exact version, and the WASM
  runtime is loaded from jsDelivr at that same version (see `vite.config.ts`). The model
  lives in `public/models/`.
- Three.js on a transparent canvas over the camera video. Glow comes from additive
  blending; there is no full-screen post-processing.
- Web Audio API for sound, synthesized in code with no audio files
- Vitest for the gesture logic
- GitHub Actions → GitHub Pages

## Development

Requires Node 22.12 or newer (`nvm use` picks it up from `.nvmrc`).

```sh
npm install
npm run dev     # http://localhost:5173/hollow-purple-ar/
npm test        # state machine and feature tests
npm run build   # type-check + production build into dist/
```

On a laptop the app falls back to any available camera, which is enough to check the
UI and the pipeline. Judge gestures and effects on a phone.

## Deploying and testing on a phone

The phone needs HTTPS to open the camera, so testing goes through GitHub Pages.

1. One-time setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main`. The *Deploy to GitHub Pages* workflow runs the tests, builds and deploys.
3. On the phone (Android Chrome is the main target), open
   `https://suyw-0123.github.io/hollow-purple-ar/?debug=1`.
4. Compare the hash in the bottom-left corner with the commit you pushed. If it is
   older, GitHub Pages or the browser is still caching; wait a moment and reload.
5. Errors: the debug panel lists the latest errors and warnings. For full DevTools,
   enable USB debugging on the phone, connect it, and open `chrome://inspect` in Chrome
   on Windows (not inside WSL). It also mirrors the phone screen.

## Debug panel (`?debug=1`)

- **Stats:** render and tracking FPS, GPU/CPU delegate, particle quality, camera,
  current state and how long it has lasted, last fire/cancel event, joint angle and
  extended flag per finger, pinch distance, index tip speed and palm size.
- **Skeleton:** white dots are raw landmarks, the green skeleton is the smoothed one,
  and yellow marks the index and middle fingertips.
- **Tune:** a slider for every threshold in `src/config.ts`, plus the merge and
  explosion durations, applied immediately. **Copy** puts the current values on the
  clipboard as JSON so they can be pasted back into `config.ts`; **Reset** restores
  the defaults.

## How it works

Each camera frame goes through the same pipeline (`src/main.ts`):

1. Hand Landmarker (`runningMode: VIDEO`, `numHands: 1`) returns 21 landmarks.
2. A One Euro Filter smooths them. Speeds are measured in palms per second, so one set
   of parameters works whether the hand is near or far.
3. `gesture/features.ts` computes the palm size (wrist to middle-finger root), finger
   joint angles from the 3D world landmarks with hysteresis (> 160° extended,
   < 120° curled), the index–middle tip distance and the index tip speed.
4. `gesture/stateMachine.ts` turns features and time into states and events. It is pure
   logic and fully unit-tested.
5. `fx/effects.ts` places and animates the orbs from the state, the events and the
   smoothed fingertips.

### States

| State | Shows | Leaves when |
| --- | --- | --- |
| `IDLE` | nothing | fist for 3 frames → `ARMED` |
| `ARMED` | nothing | only the index finger extended → `BLUE` |
| `BLUE` | blue orb above the index tip: ripples fall into it, streaks of light spiral inward, and it trails a streak when it moves | index + middle extended → `RED` |
| `RED` | blue + red orbs; red sends pulses outward and its streaks fly outward, and lightning between the two grows as the fingers close | middle pulled back → `BLUE`; tips within 0.25 palm for 600 ms → `MERGING` |
| `MERGING` | orbs spiral together, trails swirling, then flash | after 500 ms → `PURPLE` |
| `PURPLE` | purple orb on the index tip, with streaks randomly spiraling in or out, and striking out small bolts | flick → `FLYING` |
| `FLYING` | shock ring and recoil, purple flies into the scene, then the picture darkens and the orb gleams | after 500 ms → `EXPLODING` |
| `EXPLODING` | double flash, god rays, energy sphere, three shockwaves, sparks, embers, zoom punch and shake | after 1.8 s → `IDLE` (a new fist is needed) |

Every gesture transition needs its condition on 3 consecutive frames. From `ARMED` to
`PURPLE`, an open palm held for 300 ms or losing the hand for 1 s cancels back to `IDLE`.

A flick (only in `PURPLE`) is any of:

1. the index tip moves faster than 4 palms/s for 2 frames in a row;
2. the palm size drops more than 15% within 150 ms (the hand is pushed away);
3. tracking is lost right after moving faster than half of that speed (motion blur).

### Sound

`audio/sounds.ts` builds every sound from oscillators, filtered noise and a generated
reverb when it plays:

| Event | Sound |
| --- | --- |
| Blue appears (`ARMED` → `BLUE`) | air rushing inward, then a cool chime |
| Red appears (→ `RED`) | an outward burst over a rising growl |
| Merge (`MERGING` → `PURPLE`) | two tones climbing together with a speeding tremolo, then a deep whomp and a dark chord when purple forms |
| Flight (→ `FLYING`) | a launch thump, then a roaring whoosh and a fluttering hum that drop in pitch as purple flies away |
| Explosion (→ `EXPLODING`) | crack, boom, rumble, a roaring blast wave, a second hit with the second flash, and crackling sparks |

Phone speakers play almost nothing below ~200 Hz, so the low hits are saturated to
add harmonics the speaker can reproduce. A compressor on the master output keeps the
explosion from clipping. Cancelling during the merge cuts its sound. Browsers only
allow sound after a tap, so audio starts with the Start button. On an iPhone with the
silent switch on, there is no sound.

### Tuning tips

- The rear camera sees the back of the hand, so in a fist the fingertips are hidden
  and guessed. If arming is unreliable, turn on `relaxedFist` (in Tune or in
  `config.ts`): a fist then only needs "no finger extended".
- If orbs jitter while the hand is still, lower `filterMinCutoff`. If they lag behind
  fast moves, raise `filterBeta`.
- If normal hand movement fires by accident, raise `flickSpeed` or `pushShrink`. If
  flicks are missed, lower them and watch `speed` in the stats while flicking.
- `particleSpeed` and `particleTailMs` set how fast the light streaks move and how long
  they are. Streaks cover a fixed time, so faster ones are also longer.
- `particleRadius` sets how far the streaks, ripples and bolts reach around an orb.
- `outward` in each orb's style (`fx/orb.ts`) is the chance that a streak goes out rather
  than in: 0 for blue, 1 for red and 0.5 for purple.
- `flightLift` sets how far upward the projectile flies (0 = straight into the scene).
- Play somewhere bright; tracking degrades quickly in dim light.

## Project structure

```text
src/
  main.ts              entry point and main loop (requestAnimationFrame)
  config.ts            every threshold and timing parameter, plus slider ranges
  camera.ts            rear camera, permissions and fallback
  audio/
    sounds.ts          synthesized sound effects for each gesture event
  tracking/
    handTracker.ts     Hand Landmarker setup, GPU→CPU fallback, per-frame detection
    oneEuroFilter.ts   landmark smoothing
  gesture/
    features.ts        finger angles, pinch distance, speed, palm size
    stateMachine.ts    states and transitions (pure logic, unit-tested)
  fx/
    scene.ts           Three.js layer, object-fit: cover coordinate mapping, quality control
    effects.ts         drives all effects from states and events
    orb.ts             glowing orb shared by blue, red and purple
    aura.ts            each orb's ripples or bolts, and the lightning between blue and red
    streaks.ts         curved streaks of light, for the orbs and the explosion
    trail.ts           fading streak behind moving orbs and the projectile
    merge.ts           merge spiral and flash
    accents.ts         shock ring (purple forms, launch) and the gleam before the blast
    projectile.ts      flight into the scene
    explosion.ts       explosion layers, full-screen flash, screen shake
  ui/
    startScreen.ts     title screen; camera permission is requested on Start
    tutorial.ts        "?" button with the five steps, current step highlighted
    debugPanel.ts      ?debug=1 stats, skeleton, sliders, error log
public/models/hand_landmarker.task
```

## Not included

Video recording, the front camera and two-handed play are out of scope. Two optional
ideas are not built yet: recording landmarks in debug mode for replay on a computer, and
a real bloom pass limited to the orbs on fast phones.

All visuals and sounds are generated in code; no footage, sound or character art from
the anime is used.
