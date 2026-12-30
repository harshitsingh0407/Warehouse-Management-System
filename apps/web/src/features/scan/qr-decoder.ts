/**
 * Turns camera frames into code strings (Phase 8, ADR-0024). Decoding happens ON THE DEVICE:
 * no image ever leaves the phone, and the server only ever receives the decoded text, exactly
 * as if it had been typed.
 *
 * Two engines, best first:
 *   1. BarcodeDetector — built into the browser (Chrome on Android, macOS). Fast, native, and it
 *      also reads product barcodes (EAN-13, Code 128) where the platform supports them.
 *   2. jsQR — a small pure-JavaScript QR decoder, for browsers without BarcodeDetector (Safari
 *      on iPhone, Chrome on Windows). Loaded with a dynamic import(): its code is downloaded
 *      only the first time someone opens the camera, so it adds nothing to the normal app.
 */

export interface FrameDecoder {
  readonly engine: 'native' | 'jsqr';
  /** The first code visible in the current video frame, or null. */
  decode(video: HTMLVideoElement): Promise<string | null>;
}

// BarcodeDetector is not in TypeScript's DOM types yet: describe the part we use.
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorInstance {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
  getSupportedFormats(): Promise<string[]>;
}

const WANTED_FORMATS = ['qr_code', 'ean_13', 'ean_8', 'code_128', 'upc_a'];

async function nativeDecoder(): Promise<FrameDecoder | null> {
  const Ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const supported = await Ctor.getSupportedFormats();
    if (!supported.includes('qr_code')) return null;
    const detector = new Ctor({ formats: WANTED_FORMATS.filter((f) => supported.includes(f)) });
    return {
      engine: 'native',
      async decode(video) {
        const found = await detector.detect(video);
        return found[0]?.rawValue ?? null;
      },
    };
  } catch {
    return null; // present but unusable (some desktop builds): fall back
  }
}

/** Frames are scaled down before decoding: QR labels decode fine at 640 px and it's 4× faster. */
const MAX_DECODE_WIDTH = 640;

async function jsqrDecoder(): Promise<FrameDecoder> {
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas is not available');
  return {
    engine: 'jsqr',
    decode(video) {
      const { videoWidth, videoHeight } = video;
      if (!videoWidth || !videoHeight) return Promise.resolve(null);
      const scale = Math.min(1, MAX_DECODE_WIDTH / videoWidth);
      canvas.width = Math.round(videoWidth * scale);
      canvas.height = Math.round(videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const result = jsQR(image.data, image.width, image.height, {
        inversionAttempts: 'dontInvert', // our labels are dark on light
      });
      return Promise.resolve(result?.data || null);
    },
  };
}

export async function createFrameDecoder(): Promise<FrameDecoder> {
  return (await nativeDecoder()) ?? (await jsqrDecoder());
}
