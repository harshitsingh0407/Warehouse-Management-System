import { Flashlight, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { cameraErrorMessage } from './camera-support';
import { createFrameDecoder } from './qr-decoder';

/** How often a frame is decoded. ~8 per second feels instant and keeps the phone cool. */
const SCAN_INTERVAL_MS = 120;

/** `torch` (the phone's flashlight) is a real capability but not in TypeScript's DOM types. */
type TorchTrack = MediaStreamTrack;
const hasTorch = (track: TorchTrack | undefined) =>
  Boolean((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch);

/**
 * Full-screen camera viewfinder (Phase 8, ADR-0024). Opens the back camera, decodes frames
 * until a code is seen, then hands the text to `onResult` — the same callback typing + Enter
 * uses, so the rest of the app can't tell (and doesn't need to know) how the code arrived.
 *
 * Loaded lazily by CodeInput (default export for React.lazy): neither this file nor the jsQR
 * decoder is downloaded until someone presses the camera button.
 *
 * The camera is always stopped when the dialog closes: a forgotten open camera drains the
 * battery and keeps the "camera in use" light on, which users rightly distrust.
 */
export default function CameraScanner({
  onResult,
  onClose,
}: {
  onResult: (code: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<TorchTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('Starting the camera…');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // Keep the latest callbacks without restarting the camera when the parent re-renders.
  const onResultRef = useRef(onResult);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onResultRef.current = onResult;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' }, // the back camera on a phone; any on a laptop
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const track = stream.getVideoTracks()[0];
        trackRef.current = track ?? null;
        setTorchAvailable(hasTorch(track));

        const decoder = await createFrameDecoder();
        setStatus('Point the camera at a label');

        const tick = async () => {
          if (stopped) return;
          try {
            const code = await decoder.decode(video);
            if (code && !stopped) {
              stopped = true;
              onResultRef.current(code.trim());
              onCloseRef.current();
              return;
            }
          } catch {
            // a frame that can't be read (camera still warming up): try the next one
          }
          timer = setTimeout(() => void tick(), SCAN_INTERVAL_MS);
        };
        void tick();
      } catch (err) {
        if (!stopped) setError(cameraErrorMessage(err));
      }
    }

    void start();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      trackRef.current = null;
    };
  }, []);

  // Esc closes, like any dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function toggleTorch() {
    const track = trackRef.current;
    if (!track) return;
    try {
      await track.applyConstraints({
        advanced: [{ torch: !torchOn } as MediaTrackConstraintSet],
      });
      setTorchOn(!torchOn);
    } catch {
      setTorchAvailable(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Scan with the camera"
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
    >
      <div className="flex items-center justify-between gap-2 p-3">
        <p className="text-base font-medium" aria-live="polite">
          {error ? 'Camera unavailable' : status}
        </p>
        <div className="flex gap-2">
          {torchAvailable && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={torchOn ? 'Turn the light off' : 'Turn the light on'}
              aria-pressed={torchOn}
              onClick={() => void toggleTorch()}
            >
              <Flashlight />
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label="Close the camera" onClick={onClose}>
            <X />
          </Button>
        </div>
      </div>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {error ? (
          <div className="mx-6 max-w-sm rounded-lg bg-white p-5 text-slate-900">
            <p>{error}</p>
            <Button className="mt-4 w-full" onClick={onClose}>
              Type the code instead
            </Button>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              className="h-full w-full object-cover"
              playsInline // iPhone: play inside the page, not full-screen
              muted
              aria-hidden
            />
            {/* Viewfinder: shows where to hold the label. Decoding uses the whole frame. */}
            <div
              aria-hidden
              className="pointer-events-none absolute size-64 rounded-2xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
            />
          </>
        )}
      </div>
    </div>
  );
}
