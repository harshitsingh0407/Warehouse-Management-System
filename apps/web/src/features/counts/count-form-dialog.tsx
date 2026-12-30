import { X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { CreateCountSchema, MAX_COUNT_BINS, type FieldError } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useResourceList } from '../master-data/api';
import { useCreateCount } from './api';

/**
 * New cycle count (managers): a warehouse and the bins to count, scanned or typed one after
 * another. Each bin becomes one blind COUNT task in the operators' queue. The API checks the
 * rest (bin type, same warehouse, not already in an open count) and its field paths
 * (body.locationIds.2) point at the bin in the list.
 */
function CountForm({ initialBins, onDone }: { initialBins: PickedRecord[]; onDone: () => void }) {
  const navigate = useNavigate();
  const create = useCreateCount();
  const warehouses = useResourceList('warehouses', { limit: 100, isActive: true });
  const [warehouseId, setWarehouseId] = useState('');
  const [bins, setBins] = useState<PickedRecord[]>(initialBins);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);

  const onlyWarehouse = warehouses.data?.data.length === 1 ? warehouses.data.data[0] : undefined;
  const effectiveWarehouseId = warehouseId || onlyWarehouse?.id || '';

  function showErrors(list: FieldError[]) {
    const map: Record<string, string> = {};
    for (const e of list) map[e.path.replace(/^body\./, '')] ??= e.message;
    setErrors(map);
  }

  function addBin(bin: PickedRecord | null) {
    if (!bin) return;
    setErrors({});
    if (bins.some((b) => b.id === bin.id)) {
      toast.info(`${bin.code} is already in the list`);
      return;
    }
    setBins((prev) => [...prev, bin]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setRootError(null);
    const parsed = CreateCountSchema.safeParse({
      warehouseId: effectiveWarehouseId,
      locationIds: bins.map((b) => b.id),
      notes,
    });
    if (!parsed.success) {
      showErrors(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    setErrors({});
    try {
      const count = await create.mutateAsync(parsed.data);
      toast.success(`${count.countNumber} created: ${count.binCount} bin(s) to count`);
      onDone();
      void navigate(`/counts/${count.id}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      showErrors(err.fieldErrors);
      // Several bins may be busy at once: keep the summary visible as well.
      if (err.fieldErrors.length === 0 || err.code === 'BIN_ALREADY_IN_COUNT') {
        setRootError(err.detail ?? err.message);
      }
    }
  }

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
      <SelectField
        label="Warehouse"
        value={effectiveWarehouseId}
        onChange={(e) => setWarehouseId(e.target.value)}
        placeholder="Choose…"
        options={(warehouses.data?.data ?? []).map((w) => ({ value: w.id, label: w.code }))}
        error={errors.warehouseId}
      />

      <div>
        <RecordPicker
          label={`Bins to count (${bins.length} of at most ${MAX_COUNT_BINS})`}
          type="location"
          value={null}
          onChange={addBin}
          placeholder="Scan or type a bin, then press Enter"
          error={errors.locationIds}
        />
        {bins.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Chosen bins">
            {bins.map((bin, i) => (
              <li key={bin.id}>
                <span
                  className={`inline-flex items-center gap-1 rounded-full py-1 pr-1 pl-3 text-sm ring-1 ${
                    errors[`locationIds.${i}`]
                      ? 'bg-red-50 text-red-800 ring-red-300'
                      : 'bg-slate-50 ring-slate-200'
                  }`}
                  title={errors[`locationIds.${i}`]}
                >
                  <span className="font-mono">{bin.code}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${bin.code}`}
                    onClick={() => {
                      setBins((prev) => prev.filter((b) => b.id !== bin.id));
                      setErrors({});
                    }}
                    className="rounded-full p-0.5 hover:bg-slate-200"
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {bins.map((bin, i) =>
          errors[`locationIds.${i}`] ? (
            <p key={bin.id} className="mt-1 text-sm text-red-700">
              {bin.code}: {errors[`locationIds.${i}`]}
            </p>
          ) : null,
        )}
      </div>

      <TextField
        label="Notes (optional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="e.g. monthly count of aisle A"
        error={errors.notes}
      />

      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create count'}
        </Button>
      </div>
    </form>
  );
}

export function CountFormDialog({
  open,
  initialBins = [],
  onClose,
}: {
  open: boolean;
  initialBins?: PickedRecord[];
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="New cycle count"
      description="Operators count each bin blind: they see the bin, not what the system expects."
      className="max-w-xl"
    >
      {open && <CountForm initialBins={initialBins} onDone={onClose} />}
    </Dialog>
  );
}
