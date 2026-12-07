export type CameraErrorKind = 'insecure' | 'unsupported' | 'denied' | 'not-found' | 'busy' | 'unknown';

/** A camera failure with a message that tells the user what to do next. */
export class CameraError extends Error {
  constructor(
    readonly kind: CameraErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'CameraError';
  }
}

export interface CameraInfo {
  /** 'environment' for the rear camera; anything else means the fallback camera is in use. */
  facingMode: string;
}

const RESOLUTION = { width: { ideal: 1280 }, height: { ideal: 720 } };

/**
 * Opens the rear camera and starts playing it in `video`. When the device has no
 * rear camera (a laptop during development), any available camera is used instead.
 * Must be called from a user gesture so the permission prompt is allowed.
 */
export async function openCamera(video: HTMLVideoElement): Promise<CameraInfo> {
  if (!window.isSecureContext) {
    throw new CameraError(
      'insecure',
      'The camera only works over HTTPS. Open the https:// GitHub Pages address instead.',
    );
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraError(
      'unsupported',
      'This browser cannot use the camera. Try Chrome on Android or Safari on iOS.',
    );
  }

  stopCamera(video);
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { ...RESOLUTION, facingMode: { exact: 'environment' } },
    });
  } catch (err) {
    if (isPermissionError(err)) throw toCameraError(err);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: RESOLUTION });
    } catch (fallbackErr) {
      throw toCameraError(fallbackErr);
    }
  }

  video.srcObject = stream;
  try {
    await video.play();
  } catch (err) {
    stopCamera(video);
    throw toCameraError(err);
  }

  const settings = stream.getVideoTracks()[0]?.getSettings() ?? {};
  return { facingMode: settings.facingMode ?? 'unknown' };
}

export function stopCamera(video: HTMLVideoElement): void {
  const stream = video.srcObject;
  if (stream instanceof MediaStream) {
    for (const track of stream.getTracks()) track.stop();
  }
  video.srcObject = null;
}

function errorName(err: unknown): string {
  return err instanceof Error || err instanceof DOMException ? err.name : '';
}

function isPermissionError(err: unknown): boolean {
  return ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(errorName(err));
}

function toCameraError(err: unknown): CameraError {
  if (isPermissionError(err)) {
    return new CameraError(
      'denied',
      'Camera access is blocked. Allow the camera for this site ' +
        '(Android Chrome: tap the icon left of the address bar → Permissions → Camera; ' +
        'iOS Safari: tap "aA" → Website Settings → Camera), then tap Retry. ' +
        'If nothing asks for permission, reload the page.',
      { cause: err },
    );
  }
  switch (errorName(err)) {
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return new CameraError('not-found', 'No camera was found on this device.', { cause: err });
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new CameraError(
        'busy',
        'The camera could not start. Close other apps or tabs that use the camera, then tap Retry.',
        { cause: err },
      );
    default:
      return new CameraError(
        'unknown',
        `The camera could not start (${err instanceof Error ? err.message : String(err)}). Tap Retry.`,
        { cause: err },
      );
  }
}
