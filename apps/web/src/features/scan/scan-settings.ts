import { createContext, useContext } from 'react';

/**
 * How scan fields behave in the current shell (Phase 8). The desktop app keeps today's
 * behaviour; the operator view turns on beeps/vibration and, on touch phones, keeps the soft
 * keyboard closed so it doesn't cover half the screen. Every CodeInput / RecordPicker reads
 * this, so no screen needs extra props.
 */
export interface ScanSettings {
  /** Beep + vibrate on a good or a wrong scan. */
  feedback: boolean;
  /**
   * `inputMode="none"`: the field keeps focus (a Bluetooth / built-in scanner can still "type"
   * into it) but the phone shows no on-screen keyboard until the person taps "Type".
   */
  hideSoftKeyboard: boolean;
}

export const ScanSettingsContext = createContext<ScanSettings>({
  feedback: false,
  hideSoftKeyboard: false,
});

export function useScanSettings(): ScanSettings {
  return useContext(ScanSettingsContext);
}
