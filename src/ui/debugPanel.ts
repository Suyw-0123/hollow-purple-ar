import { tunables, type Config } from '../config';
import { FINGER_NAMES, type HandFeatures, type Vec2 } from '../gesture/features';
import type { GestureEvent, GestureState } from '../gesture/stateMachine';

const MAX_ERRORS = 6;

const BONES: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** MediaPipe's WASM runtime prints routine glog INFO/WARNING lines; they are not problems. */
function isRuntimeChatter(text: string): boolean {
  return /^(INFO|WARNING):|^[IW]\d{4} \d/.test(text);
}

/** Keeps the latest errors and warnings, so they can be read on the phone without a computer. */
export class ErrorLog {
  readonly entries: string[] = [];
  private listener: (() => void) | null = null;

  constructor() {
    window.addEventListener('error', (event) => this.add(event.message || describe(event.error)));
    window.addEventListener('unhandledrejection', (event) => this.add(`Unhandled rejection: ${describe(event.reason)}`));
    for (const level of ['error', 'warn'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        original(...args);
        const text = args.map(describe).join(' ');
        if (!isRuntimeChatter(text)) this.add(level === 'warn' ? `warning: ${text}` : text);
      };
    }
  }

  add(message: string): void {
    const time = new Date().toLocaleTimeString([], { hour12: false });
    this.entries.push(`${time} ${message}`);
    if (this.entries.length > MAX_ERRORS) this.entries.shift();
    this.listener?.();
  }

  onChange(listener: () => void): void {
    this.listener = listener;
  }
}

/** Counts events over the last second. */
export class RateMeter {
  private readonly times: number[] = [];

  tick(now: number): void {
    this.times.push(now);
    while (this.times.length && this.times[0] <= now - 1000) this.times.shift();
  }

  get rate(): number {
    return this.times.length;
  }
}

export function describeEvent(event: GestureEvent): string {
  switch (event.type) {
    case 'fire':
      return `fire (${event.trigger})`;
    case 'cancel':
      return `cancel (${event.reason})`;
    case 'transition':
      return `${event.from} → ${event.to}`;
  }
}

export interface DebugFrame {
  fps: number;
  trackFps: number;
  delegate: string;
  camera: string;
  quality: number;
  state: GestureState;
  stateMs: number;
  lastEvent: string;
  features: HandFeatures | null;
  /** Landmarks in screen pixels before and after smoothing. */
  raw: Vec2[] | null;
  smoothed: Vec2[] | null;
}

function formatStats(f: DebugFrame): string {
  const lines = [
    `FPS ${f.fps}  track ${f.trackFps}  ${f.delegate}  q${f.quality.toFixed(2)}`,
    `cam ${f.camera}`,
    `state ${f.state} ${(f.stateMs / 1000).toFixed(1)}s`,
    `last ${f.lastEvent || '—'}`,
  ];
  const h = f.features;
  if (!h) {
    lines.push('no hand');
  } else {
    const letters = FINGER_NAMES.map((name) => name[0].toUpperCase());
    lines.push(
      `angle ${letters.map((l, i) => `${l}${h.angles[i].toFixed(0).padStart(3)}`).join(' ')}`,
      `ext   ${letters.map((l, i) => `${l}${h.extended[i] ? '  ✓' : '  ·'}`).join(' ')}`,
      `pinch ${h.pinch.toFixed(2)}  speed ${h.tipSpeed.toFixed(1)}/s`,
      `palm ${h.palm.toFixed(0)}px`,
    );
  }
  return lines.join('\n');
}

/** Debug overlay, shown with ?debug=1: stats, the hand skeleton, live threshold sliders and recent errors. */
export class DebugPanel {
  private readonly root: HTMLElement;
  private readonly stats: HTMLPreElement;
  private readonly tune: HTMLElement;
  private readonly errorList: HTMLOListElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly defaults: Config;
  private readonly inputs = new Map<string, HTMLInputElement>();
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private lastStats = 0;
  private skeletonDrawn = false;

  constructor(
    parent: HTMLElement,
    private readonly overlay: HTMLCanvasElement,
    private readonly cfg: Config,
    private readonly errors: ErrorLog,
  ) {
    this.defaults = { ...cfg };
    overlay.hidden = false;
    this.ctx = overlay.getContext('2d');

    this.root = document.createElement('section');
    this.root.className = 'debug-panel';
    this.root.setAttribute('aria-label', 'Debug');

    const actions = document.createElement('div');
    actions.className = 'debug-actions';
    const tuneButton = this.button('Tune', () => {
      this.tune.hidden = !this.tune.hidden;
      tuneButton.setAttribute('aria-pressed', String(!this.tune.hidden));
    });
    tuneButton.setAttribute('aria-pressed', 'false');
    const copyButton = this.button('Copy', () => void this.copy(copyButton));
    actions.append(tuneButton, copyButton, this.button('Reset', () => this.reset()));

    this.stats = document.createElement('pre');
    this.stats.className = 'debug-stats';
    this.tune = this.buildSliders();
    this.tune.hidden = true;
    this.errorList = document.createElement('ol');
    this.errorList.className = 'debug-errors';

    this.root.append(actions, this.stats, this.tune, this.errorList);
    parent.append(this.root);

    errors.onChange(() => this.renderErrors());
    this.renderErrors();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.overlay.width = Math.round(width * this.pixelRatio);
    this.overlay.height = Math.round(height * this.pixelRatio);
    this.skeletonDrawn = true;
  }

  update(frame: DebugFrame, now: number): void {
    this.drawSkeleton(frame.raw, frame.smoothed);
    if (now - this.lastStats < 100) return;
    this.lastStats = now;
    this.stats.textContent = formatStats(frame);
  }

  private drawSkeleton(raw: Vec2[] | null, smoothed: Vec2[] | null): void {
    const ctx = this.ctx;
    if (!ctx || (!smoothed && !this.skeletonDrawn)) return;
    ctx.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.skeletonDrawn = Boolean(smoothed);
    if (!smoothed) return;

    // Raw detections as faint dots, to compare against the smoothed skeleton.
    if (raw) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      for (const p of raw) ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
    ctx.strokeStyle = 'rgba(120, 255, 170, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [a, b] of BONES) {
      ctx.moveTo(smoothed[a].x, smoothed[a].y);
      ctx.lineTo(smoothed[b].x, smoothed[b].y);
    }
    ctx.stroke();
    smoothed.forEach((p, i) => {
      ctx.fillStyle = i === 8 || i === 12 ? '#ffe066' : i === 0 || i === 9 ? '#ff7ab8' : '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, i === 8 || i === 12 ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  private buildSliders(): HTMLElement {
    const container = document.createElement('div');
    container.className = 'debug-tune';

    const check = document.createElement('label');
    check.className = 'debug-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.cfg.relaxedFist;
    box.addEventListener('change', () => {
      this.cfg.relaxedFist = box.checked;
    });
    this.inputs.set('relaxedFist', box);
    check.append(box, 'relaxedFist');
    container.append(check);

    for (const t of tunables) {
      const row = document.createElement('label');
      row.className = 'debug-row';
      const name = document.createElement('span');
      name.textContent = t.key;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(t.min);
      input.max = String(t.max);
      input.step = String(t.step);
      input.value = String(this.cfg[t.key]);
      const output = document.createElement('output');
      output.textContent = input.value;
      input.addEventListener('input', () => {
        this.cfg[t.key] = Number(input.value);
        output.textContent = input.value;
      });
      this.inputs.set(t.key, input);
      row.append(name, input, output);
      container.append(row);
    }
    return container;
  }

  private reset(): void {
    Object.assign(this.cfg, this.defaults);
    for (const [key, input] of this.inputs) {
      const value = this.cfg[key as keyof Config];
      if (input.type === 'checkbox') input.checked = Boolean(value);
      else {
        input.value = String(value);
        input.dispatchEvent(new Event('input'));
      }
    }
  }

  /** Copies the tuned values as JSON, ready to paste into config.ts. */
  private async copy(button: HTMLButtonElement): Promise<void> {
    const values: Record<string, number | boolean> = { relaxedFist: this.cfg.relaxedFist };
    for (const t of tunables) values[t.key] = this.cfg[t.key];
    const text = JSON.stringify(values, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch (err) {
      console.warn('Clipboard is unavailable; the values are printed to the console instead.', err);
      console.info(text);
      button.textContent = 'Failed';
    }
    setTimeout(() => (button.textContent = 'Copy'), 1500);
  }

  private renderErrors(): void {
    this.errorList.replaceChildren(
      ...this.errors.entries.map((entry) => {
        const item = document.createElement('li');
        item.textContent = entry;
        return item;
      }),
    );
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }
}
