import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  ADJUSTMENT_REASON_LABELS,
  ADJUSTMENT_REASONS,
  AdjustmentReasonSchema,
  QuantitySchema,
  type MovementResult,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { useStockCommand } from './api';
import { RecordPicker, type PickedRecord } from './record-picker';

/**
 * The two stock commands of Phase 4. Both follow the same pattern:
 *   - bins and items are picked by scanning/typing their code (RecordPicker);
 *   - quantity, reason and note are a react-hook-form form validated with the shared schemas;
 *   - one Idempotency-Key per opened dialog, so pressing Confirm twice posts once;
 *   - server field errors (body.qty, body.toLocationId…) land under the matching input.
 */

const reasonOptions = ADJUSTMENT_REASONS.map((r) => ({
  value: r,
  label: ADJUSTMENT_REASON_LABELS[r],
}));
const NoteField = z.string().trim().max(500);

function newKey(): string {
  return crypto.randomUUID();
}

function describe(result: MovementResult): string {
  const [first, second] = result.entries;
  if (!first) return 'Saved';
  if (result.type === 'MOVE' && second) {
    return `Moved ${second.qtyDelta} ${first.sku}: ${first.locationCode} → ${second.locationCode}`;
  }
  const sign = first.qtyDelta > 0 ? '+' : '';
  return `${first.sku} in ${first.locationCode}: ${sign}${first.qtyDelta} (now ${first.balanceAfter})`;
}

// ---------------------------------------------------------------- adjust

const AdjustFormSchema = z.object({
  direction: z.enum(['IN', 'OUT']),
  qty: QuantitySchema,
  reason: AdjustmentReasonSchema,
  note: NoteField,
});
type AdjustForm = z.infer<typeof AdjustFormSchema>;

function AdjustForm({
  initial,
  onDone,
}: {
  initial: { location?: PickedRecord; item?: PickedRecord };
  onDone: () => void;
}) {
  const command = useStockCommand();
  const [key] = useState(newKey);
  const [location, setLocation] = useState<PickedRecord | null>(initial.location ?? null);
  const [item, setItem] = useState<PickedRecord | null>(initial.item ?? null);
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<AdjustForm & { locationId?: string; itemId?: string }>({
    resolver: zodResolver(AdjustFormSchema),
    defaultValues: { direction: 'IN', reason: 'FOUND', note: '' },
  });

  async function onSubmit(values: AdjustForm) {
    if (!location) setError('locationId', { message: 'Choose a bin' });
    if (!item) setError('itemId', { message: 'Choose an item' });
    if (!location || !item) return;
    try {
      const result = await command.mutateAsync({
        kind: 'adjustments',
        key,
        body: {
          locationId: location.id,
          itemId: item.id,
          qtyDelta: values.direction === 'IN' ? values.qty : -values.qty,
          reason: values.reason,
          note: values.note || null,
        },
      });
      toast.success(describe(result));
      onDone();
    } catch (err) {
      applyApiError(err, setError, ['locationId', 'itemId', 'qty', 'reason', 'note'], {
        qtyDelta: 'qty',
      });
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <RecordPicker
        label="Bin"
        type="location"
        value={location}
        onChange={(v) => {
          setLocation(v);
          clearErrors('locationId');
        }}
        error={errors.locationId?.message}
      />
      <RecordPicker
        label="Item"
        type="item"
        value={item}
        onChange={(v) => {
          setItem(v);
          clearErrors('itemId');
        }}
        error={errors.itemId?.message}
      />
      <div className="grid grid-cols-2 gap-4">
        <SelectField
          label="Change"
          options={[
            { value: 'IN', label: 'Add stock (+)' },
            { value: 'OUT', label: 'Remove stock (−)' },
          ]}
          {...register('direction')}
        />
        <TextField
          label="Quantity"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          error={errors.qty?.message}
          {...register('qty', { valueAsNumber: true })}
        />
      </div>
      <SelectField
        label="Reason"
        options={reasonOptions}
        hint="Required for every adjustment: it is shown in the ledger and reports."
        error={errors.reason?.message}
        {...register('reason')}
      />
      <TextField label="Note (optional)" error={errors.note?.message} {...register('note')} />
      <Footer
        rootError={errors.root?.message}
        busy={isSubmitting}
        onCancel={onDone}
        label="Adjust"
      />
    </form>
  );
}

// ---------------------------------------------------------------- move

const MoveFormSchema = z.object({ qty: QuantitySchema, note: NoteField });
type MoveForm = z.infer<typeof MoveFormSchema>;
type MoveErrors = MoveForm & { fromLocationId?: string; toLocationId?: string; itemId?: string };

function MoveForm({
  initial,
  onDone,
}: {
  initial: { location?: PickedRecord; item?: PickedRecord };
  onDone: () => void;
}) {
  const command = useStockCommand();
  const [key] = useState(newKey);
  const [from, setFrom] = useState<PickedRecord | null>(initial.location ?? null);
  const [to, setTo] = useState<PickedRecord | null>(null);
  const [item, setItem] = useState<PickedRecord | null>(initial.item ?? null);
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<MoveErrors>({
    resolver: zodResolver(MoveFormSchema),
    defaultValues: { note: '' },
  });

  async function onSubmit(values: MoveForm) {
    if (!from) setError('fromLocationId', { message: 'Choose the source bin' });
    if (!to) setError('toLocationId', { message: 'Choose the destination bin' });
    if (!item) setError('itemId', { message: 'Choose an item' });
    if (!from || !to || !item) return;
    try {
      const result = await command.mutateAsync({
        kind: 'moves',
        key,
        body: {
          fromLocationId: from.id,
          toLocationId: to.id,
          itemId: item.id,
          qty: values.qty,
          note: values.note || null,
        },
      });
      toast.success(describe(result));
      onDone();
    } catch (err) {
      applyApiError(err, setError, ['fromLocationId', 'toLocationId', 'itemId', 'qty', 'note']);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <RecordPicker
        label="Item"
        type="item"
        value={item}
        onChange={(v) => {
          setItem(v);
          clearErrors('itemId');
        }}
        error={errors.itemId?.message}
      />
      <RecordPicker
        label="From bin"
        type="location"
        value={from}
        onChange={(v) => {
          setFrom(v);
          clearErrors('fromLocationId');
        }}
        error={errors.fromLocationId?.message}
      />
      <RecordPicker
        label="To bin"
        type="location"
        value={to}
        onChange={(v) => {
          setTo(v);
          clearErrors('toLocationId');
        }}
        error={errors.toLocationId?.message}
      />
      <TextField
        label="Quantity"
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        error={errors.qty?.message}
        {...register('qty', { valueAsNumber: true })}
      />
      <TextField label="Note (optional)" error={errors.note?.message} {...register('note')} />
      <Footer rootError={errors.root?.message} busy={isSubmitting} onCancel={onDone} label="Move" />
    </form>
  );
}

function Footer({
  rootError,
  busy,
  onCancel,
  label,
}: {
  rootError: string | undefined;
  busy: boolean;
  onCancel: () => void;
  label: string;
}) {
  return (
    <>
      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : label}
        </Button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- dialog wrapper

export type StockAction = {
  kind: 'adjust' | 'move';
  location?: PickedRecord;
  item?: PickedRecord;
} | null;

/**
 * Opens the right form for `action`. The form is mounted fresh each time the dialog opens, so
 * each opening is a new user action with a new Idempotency-Key.
 */
export function StockActionDialog({
  action,
  onClose,
}: {
  action: StockAction;
  onClose: () => void;
}) {
  const initial = {
    ...(action?.location ? { location: action.location } : {}),
    ...(action?.item ? { item: action.item } : {}),
  };
  return (
    <Dialog
      open={action !== null}
      onOpenChange={(open) => !open && onClose()}
      title={action?.kind === 'move' ? 'Move stock' : 'Adjust stock'}
      description={
        action?.kind === 'move'
          ? 'Bin to bin within one warehouse. Recorded as two ledger entries.'
          : 'Correct the quantity in a bin. Every adjustment needs a reason.'
      }
    >
      {action?.kind === 'adjust' && <AdjustForm initial={initial} onDone={onClose} />}
      {action?.kind === 'move' && <MoveForm initial={initial} onDone={onClose} />}
    </Dialog>
  );
}
