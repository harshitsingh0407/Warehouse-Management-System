/**
 * Can this browser open the camera? (Phase 8, ADR-0024)
 *
 * Browsers expose the camera (getUserMedia) only in a SECURE CONTEXT: a page served over HTTPS,
 * or from localhost. A phone opening http://192.168.1.20:5173 is neither, so it gets no camera
 * at all. That is a privacy rule of the web platform, not a bug in our app; it is why phone
 * testing waits for the HTTPS deploy (Phase 11).
 *
 * Pure function with the environment passed in, so it can be unit-tested without a browser.
 */
export type CameraSupport =
  { available: true } | { available: false; reason: 'insecure-context' | 'no-camera-api' };

export interface CameraEnvironment {
  isSecureContext: boolean;
  mediaDevices?: { getUserMedia?: unknown } | undefined;
}

export function cameraSupport(env: CameraEnvironment | undefined): CameraSupport {
  if (!env) return { available: false, reason: 'no-camera-api' };
  if (!env.isSecureContext) return { available: false, reason: 'insecure-context' };
  if (typeof env.mediaDevices?.getUserMedia !== 'function') {
    return { available: false, reason: 'no-camera-api' };
  }
  return { available: true };
}

export function browserCameraSupport(): CameraSupport {
  if (typeof window === 'undefined') return cameraSupport(undefined);
  return cameraSupport({
    isSecureContext: window.isSecureContext,
    mediaDevices: navigator.mediaDevices as CameraEnvironment['mediaDevices'],
  });
}

/** A camera error, in words an operator can act on. */
export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
      return 'Camera permission was refused. Allow the camera for this site in the browser settings, or type the code.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device. Type the code instead.';
    case 'NotReadableError':
      return 'The camera is being used by another app. Close it and try again.';
    case 'SecurityError':
      return 'The browser blocks the camera on this page (it needs HTTPS). Type the code instead.';
    default:
      return 'The camera could not be started. Type the code instead.';
  }
}
