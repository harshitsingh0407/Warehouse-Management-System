import { X } from 'lucide-react';
import { useState } from 'react';
import type { LookupMatch } from '@wms/shared';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api-client';
import { CodeInput } from '../scan/code-input';
import { lookupCode } from '../scan/lookup-api';
import { scanFeedback } from '../scan/scan-feedback';
import { useScanSettings } from '../scan/scan-settings';

export interface PickedRecord {
  id: string;
  code: string;
  detail?: string | null;
}

/**
 * Choose a bin or an item in a form by SCANNING OR TYPING its code (the Phase 3 CodeInput),
 * instead of scrolling a dropdown of 5,000 bins. On Enter the code is resolved with
 * GET /lookup (exact); one active match is picked, several (the same bin code in two
 * warehouses) are offered as a choice.
 *
 * In the operator view (ScanSettings.feedback) every result beeps: a good scan high, an
 * unknown code — or a valid code that isn't the `expectedId` the task asks for — low and twice.
 */
export function RecordPicker({
  label,
  type,
  value,
  onChange,
  error,
  placeholder,
  expectedId,
}: {
  label: string;
  type: 'location' | 'item' | 'partner';
  value: PickedRecord | null;
  onChange: (record: PickedRecord | null) => void;
  error?: string | undefined;
  placeholder?: string;
  /** The record the task wants scanned: a different one is announced as a wrong scan. */
  expectedId?: string | null | undefined;
}) {
  const [choices, setChoices] = useState<LookupMatch[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  // After X the scan field comes back focused, so the very next scan (camera or
  // Bluetooth scanner) lands in it without an extra tap.
  const [refocus, setRefocus] = useState(false);
  const { feedback } = useScanSettings();

  function pick(record: PickedRecord) {
    if (feedback) scanFeedback(expectedId && record.id !== expectedId ? 'error' : 'ok');
    onChange(record);
  }

  async function resolve(code: string) {
    setProblem(null);
    setChoices([]);
    try {
      const result = await lookupCode(code, { mode: 'exact', types: [type] });
      const active = result.matches.filter((m) => m.isActive);
      if (active.length === 1 && active[0]) {
        pick({ id: active[0].id, code: active[0].code, detail: active[0].detail });
      } else if (active.length > 1) {
        setChoices(active);
      } else {
        if (feedback) scanFeedback('error');
        setProblem(`No active ${type} "${result.normalized}".`);
      }
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (feedback) scanFeedback('error');
      setProblem(err.fieldErrors[0]?.message ?? err.detail ?? err.message);
    }
  }

  const message = problem ?? error;

  if (value) {
    return (
      <div>
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        <div className="mt-1 flex items-center justify-between gap-2 rounded-md bg-slate-50 px-3 py-2 ring-1 ring-slate-200 ops:py-1.5 ops:text-lg">
          <span className="min-w-0">
            <span className="font-mono font-medium">{value.code}</span>
            {value.detail && <span className="ml-2 text-xs text-slate-500">{value.detail}</span>}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="text-slate-500 hover:bg-slate-200 hover:text-slate-900"
            aria-label={`Change ${label.toLowerCase()}`}
            onClick={() => {
              setRefocus(true);
              onChange(null);
            }}
          >
            <X />
          </Button>
        </div>
        {error && <p className="mt-1 text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  return (
    <div>
      <CodeInput
        label={label}
        types={[type]}
        placeholder={
          placeholder ??
          (type === 'location'
            ? 'Scan or type a bin, e.g. A-01-02'
            : type === 'partner'
              ? 'Type a partner code, e.g. ACME-TOOLS'
              : 'Scan or type a SKU or barcode')
        }
        onSubmit={(code) => void resolve(code)}
        autoFocus={refocus}
      />
      {choices.length > 0 && (
        <ul className="mt-2 space-y-1" aria-label="Several matches: choose one">
          {choices.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                onClick={() => pick({ id: m.id, code: m.code, detail: m.detail })}
                className="w-full rounded-md px-3 py-1.5 text-left text-sm ring-1 ring-slate-200 hover:bg-slate-50"
              >
                <span className="font-mono">{m.label}</span>
                {m.detail && <span className="ml-2 text-xs text-slate-500">{m.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="mt-1 text-sm text-red-700">{message}</p>}
    </div>
  );
}
