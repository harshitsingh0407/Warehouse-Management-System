/**
 * Scanner-style feedback (Phase 8): a short high beep for a good scan, a low double buzz for a
 * wrong one, so the operator knows without looking at the screen. Real RF guns do the same.
 *
 * - Sound: Web Audio oscillator, no audio files to download. Browsers allow sound only after
 *   the user has interacted with the page; scanning always follows a tap, so that holds.
 * - Vibration: navigator.vibrate (Android). iPhones don't support it; the call is skipped.
 * Any failure is ignored: feedback is a nicety, never a reason for a screen to break.
 */

let audio: AudioContext | undefined;

function tone(ctx: AudioContext, frequency: number, startAt: number, durationMs: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  osc.frequency.value = frequency;
  gain.gain.value = 0.06; // quiet: a warehouse is loud, but the demo room isn't
  osc.connect(gain).connect(ctx.destination);
  osc.start(ctx.currentTime + startAt);
  osc.stop(ctx.currentTime + startAt + durationMs / 1000);
}

export function scanFeedback(kind: 'ok' | 'error'): void {
  try {
    navigator.vibrate?.(kind === 'ok' ? 40 : [90, 60, 90]);
  } catch {
    // not supported
  }
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    if (kind === 'ok') {
      tone(audio, 1760, 0, 70);
    } else {
      tone(audio, 220, 0, 140);
      tone(audio, 220, 0.2, 140);
    }
  } catch {
    // no Web Audio (old browser, test environment)
  }
}
