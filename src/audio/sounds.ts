import type { Config } from '../config';
import { GestureState, type GestureEvent } from '../gesture/stateMachine';

// All sounds are synthesized with the Web Audio API: there are no audio files.
// Phone speakers play almost nothing under ~200 Hz, so low hits are saturated to
// add harmonics that a small speaker can reproduce.

const { ARMED, BLUE, RED, MERGING, PURPLE, FLYING, EXPLODING } = GestureState;

/** Exponential ramps cannot reach 0; this is inaudible. */
const SILENT = 0.0001;

/** Where a sound plays: a dry path and a reverb send, both feeding the master chain. */
export interface SoundBus {
  ctx: BaseAudioContext;
  dry: AudioNode;
  reverb: AudioNode;
  noise: AudioBuffer;
  saturation: Float32Array<ArrayBuffer>;
}

/** Builds the shared chain: dry + reverb → compressor → master volume → speakers. */
export function createBus(ctx: BaseAudioContext): SoundBus {
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 10;
  compressor.ratio.value = 6;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.25;
  const master = ctx.createGain();
  master.gain.value = 0.9;
  compressor.connect(master).connect(ctx.destination);

  const dry = ctx.createGain();
  dry.connect(compressor);
  const reverb = ctx.createConvolver();
  reverb.buffer = impulseResponse(ctx, 2.4);
  reverb.connect(compressor);

  return { ctx, dry, reverb, noise: whiteNoise(ctx, 2), saturation: saturationCurve(2) };
}

function whiteNoise(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.round(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** A large, dark hall: decaying stereo noise. */
function impulseResponse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.round(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let low = 0;
    for (let i = 0; i < length; i++) {
      // A one-pole low-pass darkens the tail so the reverb does not hiss.
      low += 0.35 * (Math.random() * 2 - 1 - low);
      data[i] = low * Math.pow(1 - i / length, 3.5);
    }
  }
  return buffer;
}

function saturationCurve(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(drive * x) / Math.tanh(drive);
  }
  return curve;
}

// --- Building blocks -------------------------------------------------------------

/** Fast attack, exponential decay. */
function pluck(param: AudioParam, t: number, attack: number, peak: number, decay: number): void {
  param.setValueAtTime(SILENT, t);
  param.exponentialRampToValueAtTime(peak, t + attack);
  param.exponentialRampToValueAtTime(SILENT, t + attack + decay);
}

/** Slow exponential rise, then a quick release. */
function swell(param: AudioParam, t: number, from: number, peak: number, rise: number, release: number): void {
  param.setValueAtTime(from, t);
  param.exponentialRampToValueAtTime(peak, t + rise);
  param.exponentialRampToValueAtTime(SILENT, t + rise + release);
}

function glide(param: AudioParam, t: number, from: number, to: number, duration: number): void {
  param.setValueAtTime(from, t);
  param.exponentialRampToValueAtTime(to, t + duration);
}

function noise(bus: SoundBus, t: number, duration: number): AudioBufferSourceNode {
  const source = bus.ctx.createBufferSource();
  source.buffer = bus.noise;
  source.loop = true;
  source.start(t, Math.random() * bus.noise.duration);
  source.stop(t + duration);
  return source;
}

function tone(bus: SoundBus, type: OscillatorType, t: number, duration: number, frequency = 440): OscillatorNode {
  const oscillator = bus.ctx.createOscillator();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  oscillator.start(t);
  oscillator.stop(t + duration);
  return oscillator;
}

function filter(bus: SoundBus, type: BiquadFilterType, frequency: number, q = 0.7): BiquadFilterNode {
  const node = bus.ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  return node;
}

function gain(bus: SoundBus, value = 0): GainNode {
  const node = bus.ctx.createGain();
  node.gain.value = value;
  return node;
}

/** Sends `node` to the speakers, with `wet` of it also going into the reverb. */
function send(bus: SoundBus, node: AudioNode, wet: number): void {
  node.connect(bus.dry);
  if (wet > 0) node.connect(gain(bus, wet)).connect(bus.reverb);
}

/** A falling sine hit, saturated so small speakers can still play it. */
function thump(bus: SoundBus, t: number, from: number, to: number, peak: number, decay: number, wet = 0.2): void {
  const oscillator = tone(bus, 'sine', t, decay + 0.1);
  glide(oscillator.frequency, t, from, to, decay * 0.5);
  const drive = bus.ctx.createWaveShaper();
  drive.curve = bus.saturation;
  drive.oversample = '2x';
  const level = gain(bus);
  pluck(level.gain, t, 0.004, peak, decay);
  send(bus, oscillator.connect(drive).connect(level), wet);
}

// --- Sounds ------------------------------------------------------------------------

/** Blue appears: air rushing inward, then a cool chime as the orb settles. */
export function playBlue(bus: SoundBus, t: number): void {
  const air = noise(bus, t, 0.6);
  const band = filter(bus, 'bandpass', 4500, 2);
  glide(band.frequency, t, 4500, 450, 0.45);
  const airLevel = gain(bus);
  swell(airLevel.gain, t, 0.02, 2.4, 0.4, 0.12);
  send(bus, air.connect(band).connect(airLevel), 0.25);

  const hit = t + 0.4;
  for (const [frequency, peak] of [[880, 0.22], [1318.5, 0.11], [2637, 0.035]] as const) {
    const oscillator = tone(bus, 'sine', hit, 1.7);
    glide(oscillator.frequency, hit, frequency * 1.06, frequency, 0.06);
    const level = gain(bus);
    pluck(level.gain, hit, 0.004, peak, 1.6);
    send(bus, oscillator.connect(level), 0.45);
  }
  thump(bus, hit, 200, 80, 0.35, 0.35);
}

/** Red appears: a hot outward burst over a rising growl. */
export function playRed(bus: SoundBus, t: number): void {
  const air = noise(bus, t, 0.6);
  const band = filter(bus, 'bandpass', 500, 1.5);
  glide(band.frequency, t, 500, 5000, 0.3);
  const airLevel = gain(bus);
  pluck(airLevel.gain, t, 0.006, 4.5, 0.55);
  send(bus, air.connect(band).connect(airLevel), 0.25);

  const lowpass = filter(bus, 'lowpass', 3500, 6);
  glide(lowpass.frequency, t, 3500, 350, 0.6);
  for (const detune of [-14, 14]) {
    const saw = tone(bus, 'sawtooth', t, 0.8);
    saw.detune.value = detune;
    glide(saw.frequency, t, 174.6, 233.1, 0.22);
    saw.connect(lowpass);
  }
  const growl = gain(bus);
  pluck(growl.gain, t, 0.005, 0.45, 0.7);
  send(bus, lowpass.connect(growl), 0.3);

  thump(bus, t, 240, 70, 0.8, 0.3);
}

/**
 * The merge: Blue's and Red's tones climb toward the same pitch while a tremolo
 * speeds up with the spiral and a hiss rises underneath.
 * @returns A function that cuts the sound short (when the merge is cancelled).
 */
export function playMerge(bus: SoundBus, t: number, duration: number): () => void {
  const end = t + duration;
  const output = gain(bus, 1);

  // Amplitude wobble that speeds up like the two orbs circling faster.
  const tremolo = gain(bus, 0.55);
  const lfo = tone(bus, 'sine', t, duration + 0.1);
  glide(lfo.frequency, t, 5, 32, duration);
  lfo.connect(gain(bus, 0.45)).connect(tremolo.gain);

  const voices = gain(bus);
  swell(voices.gain, t, 0.03, 0.3, duration, 0.08);
  const blue = tone(bus, 'triangle', t, duration + 0.1);
  glide(blue.frequency, t, 659.3, 1046.5, duration);
  blue.connect(voices);
  const red = tone(bus, 'sawtooth', t, duration + 0.1);
  glide(red.frequency, t, 261.6, 1040, duration);
  const soften = filter(bus, 'lowpass', 1500);
  glide(soften.frequency, t, 1500, 6000, duration);
  red.connect(soften).connect(voices);

  const air = noise(bus, t, duration + 0.1);
  const hiss = filter(bus, 'highpass', 600);
  glide(hiss.frequency, t, 600, 7000, duration);
  const hissLevel = gain(bus);
  swell(hissLevel.gain, t, 0.01, 0.6, duration, 0.08);
  air.connect(hiss).connect(hissLevel).connect(tremolo);

  voices.connect(tremolo).connect(output);
  send(bus, output, 0.35);

  const sources = [lfo, blue, red, air];
  return () => {
    const now = bus.ctx.currentTime;
    if (now >= end) return;
    output.gain.cancelScheduledValues(now);
    output.gain.setValueAtTime(output.gain.value, now);
    output.gain.linearRampToValueAtTime(0, now + 0.06);
    for (const source of sources) source.stop(now + 0.07);
  };
}

/** Purple forms: a deep whomp under a dark, shimmering chord. */
export function playPurple(bus: SoundBus, t: number): void {
  thump(bus, t, 300, 55, 0.6, 0.55, 0.3);

  // E-flat minor, every note doubled with a slight detune so it beats and shimmers.
  const warm = filter(bus, 'lowpass', 3000, 0.8);
  for (const frequency of [311.1, 370, 466.2, 622.3]) {
    for (const detune of [-7, 7]) {
      const saw = tone(bus, 'sawtooth', t, 2, frequency);
      saw.detune.value = detune;
      saw.connect(warm);
    }
  }
  const chord = gain(bus);
  pluck(chord.gain, t, 0.015, 0.09, 1.8);
  send(bus, warm.connect(chord), 0.6);

  const air = noise(bus, t, 0.4);
  const sparkle = gain(bus);
  pluck(sparkle.gain, t, 0.002, 0.5, 0.3);
  send(bus, air.connect(filter(bus, 'highpass', 6000)).connect(sparkle), 0.5);
}

/**
 * Purple is fired: a launch thump, then a roaring whoosh and an energy hum that both
 * drop in pitch as it recedes (Doppler). Ends exactly at `duration`, when the explosion
 * takes over.
 */
export function playFlight(bus: SoundBus, t: number, duration: number): void {
  const end = t + duration;
  // Ends with a short fade instead of cutting off mid-wave.
  const fadeOut = (param: AudioParam, level: number) => {
    param.exponentialRampToValueAtTime(level, end - 0.04);
    param.linearRampToValueAtTime(0, end);
  };

  thump(bus, t, 280, 90, 0.6, 0.25);
  const burst = noise(bus, t, 0.2);
  const burstLevel = gain(bus);
  pluck(burstLevel.gain, t, 0.002, 0.8, 0.15);
  send(bus, burst.connect(filter(bus, 'highpass', 2500)).connect(burstLevel), 0.3);

  const air = noise(bus, t, duration);
  const band = filter(bus, 'bandpass', 2800, 2.5);
  glide(band.frequency, t, 2800, 550, duration);
  const airLevel = gain(bus);
  airLevel.gain.setValueAtTime(SILENT, t);
  airLevel.gain.exponentialRampToValueAtTime(3.2, t + 0.04);
  fadeOut(airLevel.gain, 0.9);
  send(bus, air.connect(band).connect(airLevel), 0.4);

  // E-flat falling to B-flat below it: Purple's chord root, pulled down as it flies off.
  const warm = filter(bus, 'lowpass', 2400, 2);
  glide(warm.frequency, t, 2400, 700, duration);
  for (const detune of [-10, 10]) {
    const saw = tone(bus, 'sawtooth', t, duration);
    saw.detune.value = detune;
    glide(saw.frequency, t, 311.1, 233.1, duration);
    saw.connect(warm);
  }
  // A fast flutter, like the orb spinning as it goes.
  const flutter = gain(bus, 0.65);
  const lfo = tone(bus, 'sine', t, duration, 22);
  lfo.connect(gain(bus, 0.35)).connect(flutter.gain);
  const hum = gain(bus);
  hum.gain.setValueAtTime(SILENT, t);
  hum.gain.exponentialRampToValueAtTime(0.3, t + 0.03);
  fadeOut(hum.gain, 0.08);
  send(bus, warm.connect(flutter).connect(hum), 0.35);
}

/**
 * Purple explodes: a crack, a saturated boom, rumble and a roaring blast wave, a second
 * hit with the second flash, and sparks crackling while the embers fade.
 */
export function playExplosion(bus: SoundBus, t: number): void {
  const crack = noise(bus, t, 0.25);
  const crackLevel = gain(bus);
  pluck(crackLevel.gain, t, 0.001, 1.2, 0.16);
  send(bus, crack.connect(filter(bus, 'highpass', 1500)).connect(crackLevel), 0.4);

  thump(bus, t, 170, 34, 1, 1.5, 0.3);

  const rumble = noise(bus, t, 2.6);
  const darken = filter(bus, 'lowpass', 3200, 0.8);
  glide(darken.frequency, t, 3200, 150, 2);
  const grit = bus.ctx.createWaveShaper();
  grit.curve = bus.saturation;
  const rumbleLevel = gain(bus);
  pluck(rumbleLevel.gain, t, 0.008, 2, 2.3);
  send(bus, rumble.connect(darken).connect(grit).connect(rumbleLevel), 0.5);

  const roar = noise(bus, t, 1.6);
  const sweep = filter(bus, 'bandpass', 2200, 1.2);
  glide(sweep.frequency, t, 2200, 260, 1.3);
  const roarLevel = gain(bus);
  pluck(roarLevel.gain, t, 0.03, 1.6, 1.4);
  send(bus, roar.connect(sweep).connect(roarLevel), 0.6);

  // Lands with the explosion's second flash pulse.
  thump(bus, t + 0.28, 130, 38, 0.55, 0.7, 0.4);

  for (let i = 0; i < 18; i++) {
    const at = t + 0.2 + Math.pow(Math.random(), 1.5) * 1.5;
    const fade = 1 - (at - t) / 1.9;
    const ping = tone(bus, 'sine', at, 0.12, 2200 + Math.random() * 4000);
    const level = gain(bus);
    pluck(level.gain, at, 0.001, 0.07 * fade, 0.07);
    send(bus, ping.connect(level), 0.5);
  }
}

/** Plays the sound for each gesture event. Sound failures never affect the effects. */
export class GestureSounds {
  private ctx: AudioContext | null = null;
  private bus: SoundBus | null = null;
  private cutMerge: (() => void) | null = null;

  constructor(private readonly cfg: Pick<Config, 'mergeMs' | 'flightMs'>) {}

  /** Creates or resumes audio. Call from a tap: browsers only allow sound after a user gesture. */
  unlock(): void {
    try {
      if (!this.ctx) {
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        this.ctx = ctx;
        this.bus = createBus(ctx);
        // Audio is suspended in the background; resume on return or on the next tap.
        const resume = () => {
          if (ctx.state !== 'running') ctx.resume().catch(() => {});
        };
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') resume();
        });
        document.addEventListener('pointerdown', resume);
      }
      this.ctx.resume().catch((err) => console.warn('Sound could not start.', err));
    } catch (err) {
      console.warn('Sound is unavailable.', err);
    }
  }

  handle(event: GestureEvent): void {
    const { ctx, bus } = this;
    if (!ctx || !bus || ctx.state !== 'running') return;
    try {
      this.play(event, bus, ctx.currentTime + 0.005);
    } catch (err) {
      console.warn('A sound failed to play.', err);
    }
  }

  private play(event: GestureEvent, bus: SoundBus, t: number): void {
    if (event.type === 'cancel') {
      this.stopMerge();
      return;
    }
    if (event.type !== 'transition') return;
    switch (event.to) {
      case BLUE:
        // Not when Red is withdrawn: Blue was already there.
        if (event.from === ARMED) playBlue(bus, t);
        break;
      case RED:
        playRed(bus, t);
        break;
      case MERGING:
        this.stopMerge();
        this.cutMerge = playMerge(bus, t, this.cfg.mergeMs / 1000);
        break;
      case PURPLE:
        this.cutMerge = null;
        playPurple(bus, t);
        break;
      case FLYING:
        playFlight(bus, t, this.cfg.flightMs / 1000);
        break;
      case EXPLODING:
        playExplosion(bus, t);
        break;
    }
  }

  private stopMerge(): void {
    this.cutMerge?.();
    this.cutMerge = null;
  }
}
