import { PackageCheck } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ReceiveSchema, type Asn, type FieldError, type ReceiptCondition } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { cn } from '../../lib/utils';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { newKey, useAsnCommand } from './api';

/**
 * Receiving at the dock: scan the item, type the quantity counted, say GOOD or DAMAGED, press
 * Receive. Each press is one RECEIPT movement in the ledger (GOOD → the dock door, DAMAGED →
 * quarantine). The Idempotency-Key is kept until a press SUCCEEDS, so a retry after a network
 * error is the same action; after success a fresh key starts the next action.
 */
export function ReceivePanel({ asn }: { asn: Asn }) {
  const command = useAsnCommand(asn.id);
  const onlyLine = asn.lines.length === 1 ? asn.lines[0] : undefined;
  const [key, setKey] = useState(newKey);
  const [item, setItem] = useState<PickedRecord | null>(
    onlyLine ? { id: onlyLine.itemId, code: onlyLine.sku, detail: onlyLine.itemName } : null,
  );
  const [qty, setQty] = useState('');
  const [condition, setCondition] = useState<ReceiptCondition>('GOOD');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  const show = (list: FieldError[]) =>
    setErrors(Object.fromEntries(list.map((e) => [e.path.replace(/^body\./, ''), e.message])));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setRootError(null);
    const parsed = ReceiveSchema.safeParse({
      itemId: item?.id ?? '',
      qty: qty === '' ? Number.NaN : Number(qty),
      condition,
      note,
    });
    if (!parsed.success) {
      show(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    setErrors({});
    try {
      await command.mutateAsync({ kind: 'receipts', key, body: parsed.data });
      const where = condition === 'GOOD' ? (asn.dockLocation?.code ?? 'the dock') : 'quarantine';
      toast.success(`Received ${parsed.data.qty} × ${item?.code ?? ''} ${condition} → ${where}`);
      setKey(newKey());
      setQty('');
      setNote('');
      setCondition('GOOD');
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      show(err.fieldErrors);
      if (err.fieldErrors.length === 0) setRootError(err.detail ?? err.message);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      className="space-y-4 rounded-lg border border-amber-200 bg-amber-50/40 p-4"
      aria-label="Receive goods"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <PackageCheck className="size-5" /> Receive at {asn.dockLocation?.code}
      </h2>
      <RecordPicker
        label="Item"
        type="item"
        value={item}
        onChange={setItem}
        error={errors.itemId}
      />
      <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
        <TextField
          label="Quantity"
          type="number"
          inputMode="numeric"
          min={1}
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          error={errors.qty}
        />
        <div>
          <span className="block text-sm font-medium text-slate-800">Condition</span>
          <div
            className="mt-1 inline-flex rounded-md shadow-sm"
            role="radiogroup"
            aria-label="Condition"
          >
            {(['GOOD', 'DAMAGED'] as const).map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={condition === c}
                onClick={() => setCondition(c)}
                className={cn(
                  'px-4 py-2 text-sm font-semibold ring-1 ring-inset first:rounded-l-md last:rounded-r-md',
                  condition === c
                    ? c === 'GOOD'
                      ? 'bg-emerald-600 text-white ring-emerald-600'
                      : 'bg-red-600 text-white ring-red-600'
                    : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
                )}
              >
                {c === 'GOOD' ? 'Good' : 'Damaged → quarantine'}
              </button>
            ))}
          </div>
        </div>
      </div>
      <TextField
        label="Note (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        error={errors.note}
      />
      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end">
        <Button type="submit" disabled={command.isPending}>
          {command.isPending ? 'Saving…' : 'Receive'}
        </Button>
      </div>
    </form>
  );
}
