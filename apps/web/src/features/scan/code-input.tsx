import { useQuery } from '@tanstack/react-query';
import { Camera, Keyboard, ScanLine } from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { LookupMatch, LookupType } from '@wms/shared';
import { cn } from '../../lib/utils';
import { browserCameraSupport } from './camera-support';
import { lookupCode } from './lookup-api';
import { useScanSettings } from './scan-settings';

// Downloaded only when the camera button is first pressed (with the jsQR decoder behind it).
const CameraScanner = lazy(() => import('./camera-scanner'));

/**
 * "Scan or enter" field (ADR-0008), reused by every workflow screen from Phase 5 on.
 *
 * Works with all three ways a code arrives, without special code for any of them:
 *   - a person types it and presses Enter;
 *   - a hardware (keyboard-wedge) scanner "types" it very fast and sends Enter;
 *   - the camera button (Phase 8, ADR-0024) decodes a QR label and calls the same submit.
 * While a person types (2+ characters) it suggests matching codes (prefix lookup, debounced),
 * as an accessible combobox: ↑/↓ to move, Enter to pick, Esc to close.
 *
 * In the operator view on a touch phone (ScanSettings.hideSoftKeyboard) the field uses
 * inputMode="none": it keeps focus, so a scanner can still type into it, but the on-screen
 * keyboard stays closed until the person taps the keyboard button.
 */
export function CodeInput({
  onSubmit,
  types,
  label = 'Scan or enter a code',
  placeholder = 'e.g. LOC:A-01-02, SKU-100, 8901234567890',
  autoFocus,
}: {
  onSubmit: (code: string) => void;
  types?: readonly LookupType[];
  label?: string;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const { hideSoftKeyboard } = useScanSettings();
  const [keyboard, setKeyboard] = useState(!hideSoftKeyboard);
  const [cameraOpen, setCameraOpen] = useState(false);
  const camera = useMemo(() => browserCameraSupport(), []);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value.trim()), 200);
    return () => clearTimeout(timer);
  }, [value]);

  const suggestions = useQuery({
    queryKey: ['lookup', 'prefix', debounced, types],
    queryFn: ({ signal }) =>
      lookupCode(debounced, { mode: 'prefix', limit: 8, signal, ...(types ? { types } : {}) }),
    enabled: open && debounced.length >= 2,
    staleTime: 30_000,
  });
  const options: LookupMatch[] =
    open && debounced.length >= 2 ? (suggestions.data?.matches ?? []) : [];

  function submit(code: string) {
    const trimmed = code.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setValue('');
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus(); // ready for the next scan
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && options.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === 'ArrowUp' && options.length > 0) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const picked = active >= 0 ? options[active] : undefined;
      submit(picked ? picked.code : value);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    }
  }

  const listId = `${id}-list`;
  return (
    <div className="relative">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <div className="relative mt-1">
        <ScanLine className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
        <input
          id={id}
          ref={inputRef}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          autoFocus={autoFocus}
          inputMode={keyboard ? undefined : 'none'}
          value={value}
          placeholder={placeholder}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          className={cn(
            'block w-full rounded-md border-0 py-2.5 pl-10 font-mono text-base shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none ops:py-3.5 ops:text-lg',
            hideSoftKeyboard && camera.available
              ? 'pr-24'
              : hideSoftKeyboard || camera.available
                ? 'pr-12'
                : 'pr-3',
          )}
        />
        <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
          {hideSoftKeyboard && (
            <button
              type="button"
              aria-label={keyboard ? 'Hide the keyboard' : 'Type with the keyboard'}
              aria-pressed={keyboard}
              onClick={() => {
                setKeyboard((k) => !k);
                // Re-focus so the phone opens (or closes) its keyboard right away.
                inputRef.current?.blur();
                setTimeout(() => inputRef.current?.focus(), 0);
              }}
              className={cn(
                'grid size-10 place-items-center rounded-md text-slate-500 hover:bg-slate-100',
                keyboard && 'bg-slate-100 text-slate-900',
              )}
            >
              <Keyboard className="size-5" />
            </button>
          )}
          {camera.available && (
            <button
              type="button"
              aria-label="Scan with the camera"
              onClick={() => setCameraOpen(true)}
              className="grid size-10 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <Camera className="size-5" />
            </button>
          )}
        </div>
      </div>
      {cameraOpen && (
        <Suspense fallback={null}>
          <CameraScanner onResult={submit} onClose={() => setCameraOpen(false)} />
        </Suspense>
      )}
      {options.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-md bg-white py-1 text-sm shadow-lg ring-1 ring-slate-200"
        >
          {options.map((m, i) => (
            <li
              key={`${m.type}-${m.id}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault(); // keep focus in the input
                submit(m.code);
              }}
              className={cn(
                'cursor-pointer px-3 py-1.5',
                i === active ? 'bg-blue-50' : 'hover:bg-slate-50',
              )}
            >
              <span className="font-mono">{m.label}</span>
              <span className="ml-2 text-xs text-slate-500">
                {m.type}
                {m.detail ? ` · ${m.detail}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
