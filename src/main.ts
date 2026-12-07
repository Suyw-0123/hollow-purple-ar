import './style.css';
import { GestureSounds } from './audio/sounds';
import { CameraError, openCamera, type CameraInfo } from './camera';
import { config } from './config';
import { Effects, toHandScreen } from './fx/effects';
import { FxScene, QualityController, coverTransform, videoToScreen } from './fx/scene';
import { FeatureExtractor, Landmark, distance2d, distance3d, type HandFeatures, type Vec3 } from './gesture/features';
import { GestureStateMachine, type GestureEvent } from './gesture/stateMachine';
import { HandTracker } from './tracking/handTracker';
import { LandmarkSmoother } from './tracking/oneEuroFilter';
import { DebugPanel, ErrorLog, RateMeter, describeEvent } from './ui/debugPanel';
import { StartScreen } from './ui/startScreen';
import { Tutorial } from './ui/tutorial';

const debugMode = new URLSearchParams(location.search).get('debug') === '1';
// Created before anything else so errors during startup are captured too.
const errorLog = debugMode ? new ErrorLog() : null;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing from index.html`);
  return element as T;
}

const stage = byId('stage');
const video = byId<HTMLVideoElement>('camera');
const fxCanvas = byId<HTMLCanvasElement>('fx');
const overlay = byId<HTMLCanvasElement>('debug-overlay');
const flash = byId('flash');
const ui = byId('ui');

const version = document.createElement('div');
version.className = 'version';
version.textContent = __COMMIT_HASH__;
ui.append(version);

// Download the WASM runtime and the model while the start screen is up.
// The camera itself is only requested after Start is tapped.
let trackerLoad = loadTracker();

function loadTracker(): Promise<HandTracker> {
  const load = HandTracker.create();
  load.catch(() => {}); // Reported when Start is tapped.
  return load;
}

const tutorial = new Tutorial(ui);
const sounds = new GestureSounds(config);
const startScreen = new StartScreen(ui, () => void start());

async function start(): Promise<void> {
  // Before the first await, so it still counts as part of the tap.
  sounds.unlock();
  startScreen.setBusy('Starting the camera…');
  let camera: CameraInfo;
  try {
    camera = await openCamera(video);
  } catch (err) {
    console.error('The camera did not start.', err);
    startScreen.showError(err instanceof CameraError ? err.message : 'The camera could not start. Tap Retry.');
    return;
  }

  startScreen.setBusy('Loading hand tracking…');
  let tracker: HandTracker;
  try {
    tracker = await trackerLoad;
  } catch (err) {
    console.error('Hand tracking did not load.', err);
    trackerLoad = loadTracker();
    startScreen.showError('Hand tracking could not load. Check your connection, then tap Retry.');
    return;
  }

  startScreen.hide();
  tutorial.show();
  run(tracker, camera);
}

/** The main loop: camera frame → landmarks → smoothing → features → state machine → effects. */
function run(tracker: HandTracker, camera: CameraInfo): void {
  const fx = new FxScene(fxCanvas);
  const effects = new Effects(fx, config, flash, stage);
  const quality = new QualityController();
  const machine = new GestureStateMachine(config);
  const extractor = new FeatureExtractor(config);
  const imageSmoother = new LandmarkSmoother();
  const worldSmoother = new LandmarkSmoother();
  const debug = errorLog ? new DebugPanel(ui, overlay, config, errorLog) : null;
  const renderRate = new RateMeter();
  const trackRate = new RateMeter();

  const resize = () => {
    fx.resize(stage.clientWidth, stage.clientHeight);
    debug?.resize(stage.clientWidth, stage.clientHeight);
  };
  new ResizeObserver(resize).observe(stage);
  resize();

  // Some browsers pause the camera video while the page is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && video.paused) {
      video.play().catch((err) => console.error('The camera video did not resume.', err));
    }
  });

  let lastVideoTime = -1;
  let lastNow = performance.now();
  let raw: Vec3[] | null = null;
  let smoothed: Vec3[] | null = null;
  let features: HandFeatures | null = null;
  let lastEvent = '';

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(Math.max(now - lastNow, 0), 100);
    lastNow = now;
    renderRate.tick(now);
    quality.sample(dt);

    // 1–5: only when the camera has produced a new frame.
    const events: GestureEvent[] = [];
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      trackRate.tick(now);
      const hand = tracker.detect(video, now);
      if (hand) {
        const t = now / 1000;
        const params = { minCutoff: config.filterMinCutoff, beta: config.filterBeta, dCutoff: config.filterDCutoff };
        const palmPx = distance2d(hand.image[Landmark.WRIST], hand.image[Landmark.MIDDLE_MCP]);
        const palmM = distance3d(hand.world[Landmark.WRIST], hand.world[Landmark.MIDDLE_MCP]);
        raw = hand.image;
        smoothed = imageSmoother.apply(hand.image, t, params, palmPx);
        features = extractor.update(now, smoothed, worldSmoother.apply(hand.world, t, params, palmM));
      } else {
        imageSmoother.reset();
        worldSmoother.reset();
        extractor.reset();
        raw = smoothed = features = null;
      }
      events.push(...machine.update(now, features));
    }
    events.push(...machine.tick(now));
    for (const event of events) sounds.handle(event);

    // 6: effects follow the state and the smoothed hand.
    const cover = coverTransform(video.videoWidth, video.videoHeight, fx.width, fx.height);
    const handScreen = smoothed ? toHandScreen(smoothed, cover) : null;
    effects.update(now, dt, machine.state, machine.enteredAt, events, handScreen, quality.level);
    fx.render();
    tutorial.setState(machine.state);

    if (debug) {
      for (const event of events) if (event.type !== 'transition') lastEvent = describeEvent(event);
      const toScreen = (points: Vec3[] | null) => points?.map((p) => videoToScreen(p, cover)) ?? null;
      debug.update(
        {
          fps: renderRate.rate,
          trackFps: trackRate.rate,
          delegate: tracker.delegate,
          camera: `${camera.facingMode} ${video.videoWidth}×${video.videoHeight}`,
          quality: quality.level,
          state: machine.state,
          stateMs: now - machine.enteredAt,
          lastEvent,
          features,
          raw: toScreen(raw),
          smoothed: toScreen(smoothed),
        },
        now,
      );
    }
  };
  requestAnimationFrame(frame);
}
