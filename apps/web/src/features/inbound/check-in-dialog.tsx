import { useState } from 'react';
import { toast } from 'sonner';
import { CheckInSchema, type Asn, type FieldError } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { newKey, useAsnCommand } from './api';

/**
 * The truck is at the door: carrier, trailer number and the dock door (scan its label).
 * One Idempotency-Key per opening of the dialog: pressing "Check in" twice checks in once.
 */
function CheckInForm({ asn, onDone }: { asn: Asn; onDone: () => void }) {
  const command = useAsnCommand(asn.id);
  const [key] = useState(newKey);
  const [carrier, setCarrier] = useState('');
  const [trailerNo, setTrailerNo] = useState('');
  const [dock, setDock] = useState<PickedRecord | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  const show = (list: FieldError[]) =>
    setErrors(Object.fromEntries(list.map((e) => [e.path.replace(/^body\./, ''), e.message])));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setRootError(null);
    const parsed = CheckInSchema.safeParse({ carrier, trailerNo, dockLocationId: dock?.id ?? '' });
    if (!parsed.success) {
      show(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    setErrors({});
    try {
      await command.mutateAsync({ kind: 'check-in', key, body: parsed.data });
      toast.success(`${asn.asnNumber} checked in at ${dock?.code ?? 'the dock'}`);
      onDone();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      show(err.fieldErrors);
      if (err.fieldErrors.length === 0) setRootError(err.detail ?? err.message);
    }
  }

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
      <TextField
        label="Carrier"
        value={carrier}
        onChange={(e) => setCarrier(e.target.value)}
        placeholder="e.g. BlueDart"
        error={errors.carrier}
      />
      <TextField
        label="Trailer / vehicle no. (optional)"
        value={trailerNo}
        onChange={(e) => setTrailerNo(e.target.value)}
        placeholder="e.g. TR-88"
        error={errors.trailerNo}
      />
      <RecordPicker
        label="Dock door"
        type="location"
        value={dock}
        onChange={setDock}
        placeholder="Scan the dock door label, e.g. DOCK-01"
        error={errors.dockLocationId}
      />
      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={command.isPending}>
          {command.isPending ? 'Saving…' : 'Check in'}
        </Button>
      </div>
    </form>
  );
}

export function CheckInDialog({
  asn,
  open,
  onClose,
}: {
  asn: Asn;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Check in ${asn.asnNumber}`}
      description={`Truck from ${asn.supplier.name} has arrived.`}
    >
      {open && <CheckInForm asn={asn} onDone={onClose} />}
    </Dialog>
  );
}
