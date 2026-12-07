import type { GestureState } from '../gesture/stateMachine';

const STEPS: readonly { title: string; detail: string; note?: string }[] = [
  { title: 'Make a fist', detail: 'Back of your right hand toward the camera.' },
  {
    title: 'Raise your index finger',
    detail: 'Blue appears at the fingertip.',
    note: 'Straighten it all the way. A half-bent finger does not count.',
  },
  {
    title: 'Raise your middle finger',
    detail: 'Red appears next to Blue.',
    note: 'Straighten it all the way and spread it apart from the index finger in a V.',
  },
  { title: 'Press the two fingers together', detail: 'Close the V and hold still until the orbs merge into Purple.' },
  { title: 'Flick forward', detail: 'Snap your fingers toward the scene to fire.' },
];

const TIPS = [
  'Open your hand to cancel at any time.',
  'Play somewhere bright so your hand is easy to track.',
];

/** The step to highlight in each state: the next thing the user should do. */
const STEP_FOR_STATE: Record<GestureState, number> = {
  IDLE: 0,
  ARMED: 1,
  BLUE: 2,
  RED: 3,
  MERGING: 3,
  PURPLE: 4,
  FLYING: 4,
  EXPLODING: 4,
};

/** The "?" button in the top-right corner and its how-to panel. */
export class Tutorial {
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly items: HTMLLIElement[];
  private step = -1;
  private open = false;

  constructor(parent: HTMLElement) {
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'help-button';
    this.button.textContent = '?';
    this.button.setAttribute('aria-label', 'How to play');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.hidden = true;

    this.panel = document.createElement('section');
    this.panel.className = 'tutorial';
    this.panel.setAttribute('aria-label', 'How to play');
    this.panel.hidden = true;

    const heading = document.createElement('h2');
    heading.textContent = 'How to cast';
    const list = document.createElement('ol');
    list.className = 'tutorial-steps';
    this.items = STEPS.map(({ title, detail, note }) => {
      const item = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = title;
      const span = document.createElement('span');
      span.textContent = detail;
      item.append(strong, span);
      if (note) {
        const em = document.createElement('em');
        em.className = 'tutorial-note';
        em.textContent = note;
        item.append(em);
      }
      return item;
    });
    list.append(...this.items);
    const tips = document.createElement('ul');
    tips.className = 'tutorial-tips';
    tips.append(
      ...TIPS.map((tip) => {
        const item = document.createElement('li');
        item.textContent = tip;
        return item;
      }),
    );
    this.panel.append(heading, list, tips);
    parent.append(this.button, this.panel);

    this.button.addEventListener('click', () => this.setOpen(!this.open));
    // Tapping anywhere outside the panel closes it.
    document.addEventListener('pointerdown', (event) => {
      if (!this.open || !(event.target instanceof Node)) return;
      if (!this.panel.contains(event.target) && !this.button.contains(event.target)) this.setOpen(false);
    });
  }

  show(): void {
    this.button.hidden = false;
  }

  setState(state: GestureState): void {
    const step = STEP_FOR_STATE[state];
    if (step === this.step) return;
    this.step = step;
    this.items.forEach((item, i) => {
      item.classList.toggle('is-current', i === step);
      item.classList.toggle('is-done', i < step);
      if (i === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
  }

  private setOpen(open: boolean): void {
    this.open = open;
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
  }
}
