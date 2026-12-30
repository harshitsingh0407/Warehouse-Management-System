import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { CreateAsnSchema, UpdateAsnSchema, type Asn, type FieldError } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useResourceList } from '../master-data/api';
import { useSaveAsn } from './api';

interface LineDraft {
  key: number;
  item: PickedRecord | null;
  qty: string;
}

/**
 * Create or edit an ASN (managers; edit only while OPEN). The lines are a small editable list:
 * pick the item by scanning/typing its SKU, enter the expected quantity. The shared Zod schema
 * validates in the browser first; the API checks again (and checks the database: supplier type,
 * active items, unique ASN number) and its field paths — body.lines.1.itemId — land on the
 * right line.
 */
function AsnForm({ asn, onDone }: { asn?: Asn; onDone: () => void }) {
  const navigate = useNavigate();
  const save = useSaveAsn();
  const warehouses = useResourceList('warehouses', { limit: 100, isActive: true });
  const [asnNumber, setAsnNumber] = useState(asn?.asnNumber ?? '');
  const [supplier, setSupplier] = useState<PickedRecord | null>(
    asn ? { id: asn.supplier.id, code: asn.supplier.code, detail: asn.supplier.name } : null,
  );
  const [warehouseId, setWarehouseId] = useState(asn?.warehouse.id ?? '');
  const [expectedDate, setExpectedDate] = useState(asn?.expectedDate ?? '');
  const [notes, setNotes] = useState(asn?.notes ?? '');
  const [nextKey, setNextKey] = useState(1000);
  const [lines, setLines] = useState<LineDraft[]>(
    asn?.lines.map((l, i) => ({
      key: i,
      item: { id: l.itemId, code: l.sku, detail: l.itemName },
      qty: String(l.expectedQty),
    })) ?? [{ key: 0, item: null, qty: '' }],
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);
  const busy = save.isPending;

  // Default to the only warehouse, as most demo tenants have one.
  const onlyWarehouse = warehouses.data?.data.length === 1 ? warehouses.data.data[0] : undefined;
  const effectiveWarehouseId = warehouseId || onlyWarehouse?.id || '';

  function showErrors(list: FieldError[]) {
    const map: Record<string, string> = {};
    for (const e of list) map[e.path.replace(/^body\./, '')] ??= e.message;
    setErrors(map);
  }

  function updateLine(key: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setRootError(null);
    const lineBody = lines.map((l) => ({
      itemId: l.item?.id ?? '',
      expectedQty: l.qty === '' ? Number.NaN : Number(l.qty),
    }));
    const raw = asn
      ? {
          version: asn.version,
          supplierId: supplier?.id ?? '',
          expectedDate: expectedDate || null,
          notes,
          lines: lineBody,
        }
      : {
          asnNumber,
          supplierId: supplier?.id ?? '',
          warehouseId: effectiveWarehouseId,
          expectedDate: expectedDate || null,
          notes,
          lines: lineBody,
        };
    const parsed = (asn ? UpdateAsnSchema : CreateAsnSchema).safeParse(raw);
    if (!parsed.success) {
      showErrors(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    setErrors({});
    try {
      const saved = await save.mutateAsync({ ...(asn ? { id: asn.id } : {}), body: parsed.data });
      toast.success(asn ? `${saved.asnNumber} saved` : `${saved.asnNumber} created`);
      onDone();
      if (!asn) void navigate(`/inbound/${saved.id}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      showErrors(err.fieldErrors);
      if (err.fieldErrors.length === 0) setRootError(err.detail ?? err.message);
    }
  }

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="ASN number"
          value={asnNumber}
          onChange={(e) => setAsnNumber(e.target.value)}
          disabled={Boolean(asn)}
          placeholder="ASN-1002"
          error={errors.asnNumber}
        />
        <SelectField
          label="Warehouse"
          value={effectiveWarehouseId}
          onChange={(e) => setWarehouseId(e.target.value)}
          disabled={Boolean(asn)}
          placeholder="Choose…"
          options={(warehouses.data?.data ?? []).map((w) => ({ value: w.id, label: w.code }))}
          error={errors.warehouseId}
        />
      </div>
      <RecordPicker
        label="Supplier"
        type="partner"
        value={supplier}
        onChange={setSupplier}
        error={errors.supplierId}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Expected date (optional)"
          type="date"
          value={expectedDate}
          onChange={(e) => setExpectedDate(e.target.value)}
          error={errors.expectedDate}
        />
        <TextField
          label="Notes (optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          error={errors.notes}
        />
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-slate-800">Lines</legend>
        {errors.lines && <p className="mt-1 text-sm text-red-700">{errors.lines}</p>}
        <ol className="mt-2 space-y-3">
          {lines.map((line, i) => (
            <li key={line.key} className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
              <div className="flex items-start gap-2">
                <span className="mt-8 w-5 text-xs text-slate-500">{i + 1}.</span>
                <div className="min-w-0 flex-1">
                  <RecordPicker
                    label="Item"
                    type="item"
                    value={line.item}
                    onChange={(item) => updateLine(line.key, { item })}
                    error={errors[`lines.${i}.itemId`]}
                  />
                </div>
                <TextField
                  label="Expected qty"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  className="w-28"
                  value={line.qty}
                  onChange={(e) => updateLine(line.key, { qty: e.target.value })}
                  error={errors[`lines.${i}.expectedQty`]}
                />
                <Button
                  variant="secondary"
                  size="icon"
                  className="mt-6"
                  aria-label={`Remove line ${i + 1}`}
                  disabled={lines.length === 1}
                  onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          ))}
        </ol>
        <Button
          variant="secondary"
          size="sm"
          className="mt-2"
          onClick={() => {
            setLines((prev) => [...prev, { key: nextKey, item: null, qty: '' }]);
            setNextKey((k) => k + 1);
          }}
        >
          <Plus /> Add line
        </Button>
      </fieldset>

      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : asn ? 'Save' : 'Create ASN'}
        </Button>
      </div>
    </form>
  );
}

export function AsnFormDialog({
  open,
  asn,
  onClose,
}: {
  open: boolean;
  asn?: Asn;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={asn ? `Edit ${asn.asnNumber}` : 'New ASN'}
      description="What the supplier says is coming. Editable until the truck checks in."
      className="max-w-2xl"
    >
      {open && <AsnForm {...(asn ? { asn } : {})} onDone={onClose} />}
    </Dialog>
  );
}
