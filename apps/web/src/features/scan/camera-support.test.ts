import { describe, expect, it } from 'vitest';
import { cameraErrorMessage, cameraSupport } from './camera-support';

describe('cameraSupport (secure-context rule)', () => {
  const getUserMedia = () => Promise.resolve();

  it('is available on HTTPS or localhost with a camera API', () => {
    expect(cameraSupport({ isSecureContext: true, mediaDevices: { getUserMedia } })).toEqual({
      available: true,
    });
  });

  it('is refused on plain http from another host, e.g. a phone on the LAN', () => {
    expect(cameraSupport({ isSecureContext: false, mediaDevices: { getUserMedia } })).toEqual({
      available: false,
      reason: 'insecure-context',
    });
  });

  it('is unavailable without a camera API (old browser, no environment)', () => {
    expect(cameraSupport({ isSecureContext: true, mediaDevices: undefined })).toEqual({
      available: false,
      reason: 'no-camera-api',
    });
    expect(cameraSupport({ isSecureContext: true, mediaDevices: {} })).toMatchObject({
      available: false,
    });
    expect(cameraSupport(undefined)).toMatchObject({ available: false });
  });
});

describe('cameraErrorMessage', () => {
  it('turns browser camera errors into instructions an operator can follow', () => {
    expect(cameraErrorMessage(new DOMException('x', 'NotAllowedError'))).toMatch(/permission/i);
    expect(cameraErrorMessage(new DOMException('x', 'NotFoundError'))).toMatch(/no camera/i);
    expect(cameraErrorMessage(new DOMException('x', 'NotReadableError'))).toMatch(/another app/i);
    expect(cameraErrorMessage(new DOMException('x', 'SecurityError'))).toMatch(/HTTPS/);
    expect(cameraErrorMessage('weird')).toMatch(/type the code/i);
  });
});
