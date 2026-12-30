import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { CreateOrderSchema, UpdateOrderSchema, type FieldError, type Order } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { RecordPicker, type PickedRecord } from '../inventory/record-picker';
import { useResourceList } from '../master-data/api';
import { useSaveOrder } from './api';

interface LineDraft {
  key: number;
  item: PickedRecord | null;
  qty: string;
}

/**
 * Create or edit a sales order (managers; edit only while OPEN). Same pattern as the ASN form:
 * the shared Zod schema validates in the browser, the API validates again (customer type,
 * active items, unique number) and its field paths — body.lines.1.itemId — land on the right line.
 */
function OrderForm({ order, onDone }: { order?: Order; onDone: () => void }) {
  const navigate = useNavigate();
  const save = useSaveOrder();
  const warehouses = useResourceList('warehouses', { limit: 100, isActive: true });
  const [orderNumber, setOrderNumber] = useState(order?.orderNumber ?? '');
  const [customer, setCustomer] = useState<PickedRecord | null>(
    order
      ? { id: order.customer.id, code: order.customer.code, detail: order.customer.name }
      : null,
  );
  const [warehouseId, setWarehouseId] = useState(order?.warehouse.id ?? '');
  const [shipBy, setShipBy] = useState(order?.shipBy ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [nextKey, setNextKey] = useState(1000);
  const [lines, setLines] = useState<LineDraft[]>(
    order?.lines.map((l, i) => ({
      key: i,
      item: { id: l.itemId, code: l.sku, detail: l.itemName },
      qty: String(l.orderedQty),
    })) ?? [{ key: 0, item: null, qty: '' }],
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<string | null>(null);
  const busy = save.isPending;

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
      qty: l.qty === '' ? Number.NaN : Number(l.qty),
    }));
    const raw = order
      ? {
          version: order.version,
          customerId: customer?.id ?? '',
          shipBy: shipBy || null,
          notes,
          lines: lineBody,
        }
      : {
          orderNumber,
          customerId: customer?.id ?? '',
          warehouseId: effectiveWarehouseId,
          shipBy: shipBy || null,
          notes,
          lines: lineBody,
        };
    const parsed = (order ? UpdateOrderSchema : CreateOrderSchema).safeParse(raw);
    if (!parsed.success) {
      showErrors(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    setErrors({});
    try {
      const saved = await save.mutateAsync({
        ...(order ? { id: order.id } : {}),
        body: parsed.data,
      });
      toast.success(order ? `${saved.orderNumber} saved` : `${saved.orderNumber} created`);
      onDone();
      if (!order) void navigate(`/outbound/${saved.id}`);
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
          label="Order number"
          value={orderNumber}
          onChange={(e) => setOrderNumber(e.target.value)}
          disabled={Boolean(order)}
          placeholder="SO-5002"
          error={errors.orderNumber}
        />
        <SelectField
          label="Warehouse"
          value={effectiveWarehouseId}
          onChange={(e) => setWarehouseId(e.target.value)}
          disabled={Boolean(order)}
          placeholder="Choose…"
          options={(warehouses.data?.data ?? []).map((w) => ({ value: w.id, label: w.code }))}
          error={errors.warehouseId}
        />
      </div>
      <RecordPicker
        label="Customer"
        type="partner"
        value={customer}
        onChange={setCustomer}
        error={errors.customerId}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Ship by (optional)"
          type="date"
          value={shipBy}
          onChange={(e) => setShipBy(e.target.value)}
          error={errors.shipBy}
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
                  label="Quantity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  className="w-28"
                  value={line.qty}
                  onChange={(e) => updateLine(line.key, { qty: e.target.value })}
                  error={errors[`lines.${i}.qty`]}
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
          {busy ? 'Saving…' : order ? 'Save' : 'Create order'}
        </Button>
      </div>
    </form>
  );
}

export function OrderFormDialog({
  open,
  order,
  onClose,
}: {
  open: boolean;
  order?: Order;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={order ? `Edit ${order.orderNumber}` : 'New sales order'}
      description="What the customer ordered. Editable until stock is allocated."
      className="max-w-2xl"
    >
      {open && <OrderForm {...(order ? { order } : {})} onDone={onClose} />}
    </Dialog>
  );
}
