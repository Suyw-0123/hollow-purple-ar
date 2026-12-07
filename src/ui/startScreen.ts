/** Title screen. The camera permission is only requested after Start is tapped. */
export class StartScreen {
  private readonly root: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly status: HTMLElement;

  constructor(parent: HTMLElement, onStart: () => void) {
    this.root = document.createElement('section');
    this.root.className = 'start-screen';
    this.root.innerHTML = `
      <div class="start-card">
        <div class="start-orb" aria-hidden="true"></div>
        <h1 class="start-title">Hollow Purple</h1>
        <p class="start-subtitle">AR hand-sign effect</p>
        <p class="start-hint">
          Hold the phone in your left hand. Raise your right hand 30–60 cm in front of
          the rear camera, with the back of the hand facing it.
        </p>
        <button class="start-button" type="button">Start</button>
        <p class="start-status" role="status" aria-live="polite"></p>
      </div>`;
    this.button = this.root.querySelector<HTMLButtonElement>('.start-button')!;
    this.status = this.root.querySelector<HTMLElement>('.start-status')!;
    this.button.addEventListener('click', onStart);
    parent.append(this.root);
  }

  setBusy(message: string): void {
    this.button.disabled = true;
    this.status.textContent = message;
    this.status.classList.remove('is-error');
  }

  /** Shows why starting failed and turns the button into Retry. */
  showError(message: string): void {
    this.button.disabled = false;
    this.button.textContent = 'Retry';
    this.status.textContent = message;
    this.status.classList.add('is-error');
  }

  hide(): void {
    this.root.remove();
  }
}
