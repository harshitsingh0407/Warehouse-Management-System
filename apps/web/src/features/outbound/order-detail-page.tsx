import {
  ArrowLeft,
  ClipboardList,
  FileText,
  PackageCheck,
  Pencil,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  canOrderTransition,
  ORDER_ALLOCATABLE,
  Permission,
  ShipOrderSchema,
  type Allocation,
  type AllocationStatus,
  type Order,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DataTable, type Column } from '../../components/ui/data-table';
import { Dialog } from '../../components/ui/dialog';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { useAuth } from '../auth/use-auth';
import { newKey } from '../inbound/api';
import { useOrder, useOrderCommand } from './api';
import { OrderFormDialog } from './order-form-dialog';
import { OrderStatusBadge } from './order-status-badge';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string | null) => (iso ? when.format(new Date(iso)) : null);

const ALLOCATION_TONE: Record<AllocationStatus, 'blue' | 'amber' | 'green' | 'neutral'> = {
  ACTIVE: 'blue',
  PICKED: 'amber',
  SHIPPED: 'green',
  RELEASED: 'neutral',
};
const ALLOCATION_LABEL: Record<AllocationStatus, string> = {
  ACTIVE: 'reserved',
  PICKED: 'in staging',
  SHIPPED: 'shipped',
  RELEASED: 'given back',
};

/** Errors of a command button (not a form): show them as a toast. */
function toastError(err: unknown) {
  if (!(err instanceof ApiError)) throw err;
  toast.error(err.detail ?? err.message);
}

/**
 * One sales order. The buttons follow the shared state machine (ORDER_TRANSITIONS) and the
 * user's permissions, so a button is only shown when the API would accept it:
 *   OPEN                 → Edit, Allocate, Cancel (manager)
 *   PARTIALLY_ALLOCATED  → Allocate again, Release as is, Cancel (manager)
 *   ALLOCATED            → Release to picking, Cancel (manager)
 *   PICKING              → pick progress and a link to the pick tasks
 *   PICKED               → Ship (operator)
 *   SHIPPED              → shipment details and the packing slip
 */
export function OrderDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const query = useOrder(id);
  const order = query.data;

  if (query.error)
    return (
      <ErrorPanel
        error={query.error}
        what="this order"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  if (!order) return <p className="text-sm text-slate-500">Loading…</p>;

  return (
    <OrderDetail
      order={order}
      canManage={can(Permission.OUTBOUND_MANAGE)}
      canFulfil={can(Permission.OUTBOUND_FULFIL)}
    />
  );
}

function OrderDetail({
  order,
  canManage,
  canFulfil,
}: {
  order: Order;
  canManage: boolean;
  canFulfil: boolean;
}) {
  const command = useOrderCommand(order.id);
  const [editing, setEditing] = useState(false);
  const [shipping, setShipping] = useState(false);
  // One Idempotency-Key per user action; renewed after a success, kept after an error so
  // pressing the button again is a safe retry.
  const [key, setKey] = useState(newKey);
  const allocatable = ORDER_ALLOCATABLE.includes(order.status);
  const releasable = canOrderTransition(order.status, 'PICKING');
  const cancellable = canOrderTransition(order.status, 'CANCELLED');
  const shippable = canOrderTransition(order.status, 'SHIPPED');

  async function run(kind: 'allocate' | 'release' | 'cancel') {
    if (
      kind === 'cancel' &&
      !window.confirm(`Cancel ${order.orderNumber}? This cannot be undone.`)
    ) {
      return;
    }
    try {
      const done = await command.mutateAsync(
        kind === 'cancel' ? { kind, version: order.version, key } : { kind, key },
      );
      setKey(newKey());
      if (kind === 'allocate') {
        toast.success(
          done.status === 'ALLOCATED'
            ? `${order.orderNumber}: all ${done.orderedTotal} unit(s) reserved`
            : `${order.orderNumber}: ${done.allocatedTotal} of ${done.orderedTotal} reserved — not enough stock for the rest`,
        );
      } else if (kind === 'release') {
        toast.success(`${order.orderNumber}: ${done.tasks.open} pick task(s) created`);
      } else {
        toast.success(`${order.orderNumber} cancelled`);
      }
    } catch (err) {
      toastError(err);
    }
  }

  const lineColumns: Column<Order['lines'][number]>[] = [
    { header: '#', className: 'w-8 text-slate-500', cell: (l) => l.lineNo },
    {
      header: 'Item',
      cell: (l) => (
        <div>
          <span className="font-mono font-medium">{l.sku}</span>
          <div className="text-xs text-slate-500">{l.itemName}</div>
        </div>
      ),
    },
    { header: 'Ordered', className: 'text-right tabular-nums', cell: (l) => l.orderedQty },
    {
      header: 'Reserved',
      className: 'text-right tabular-nums',
      cell: (l) =>
        l.allocatedQty < l.orderedQty && order.status !== 'OPEN' ? (
          <span className="text-amber-700">{l.allocatedQty}</span>
        ) : (
          l.allocatedQty
        ),
    },
    { header: 'Picked', className: 'text-right tabular-nums', cell: (l) => l.pickedQty },
    { header: 'Shipped', className: 'text-right tabular-nums', cell: (l) => l.shippedQty },
  ];

  const allocationColumns: Column<Allocation>[] = [
    { header: 'Item', cell: (a) => <span className="font-mono">{a.sku}</span> },
    { header: 'From bin', cell: (a) => <span className="font-mono">{a.location.code}</span> },
    { header: 'Qty', className: 'text-right tabular-nums', cell: (a) => a.qty },
    {
      header: 'Status',
      cell: (a) => <Badge tone={ALLOCATION_TONE[a.status]}>{ALLOCATION_LABEL[a.status]}</Badge>,
    },
    {
      header: 'Pick task',
      cell: (a) =>
        a.taskId ? (
          <Link to={`/tasks/${a.taskId}`} className="text-blue-700 hover:underline">
            {a.status === 'ACTIVE' ? 'open' : 'view'}
          </Link>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <section className="space-y-6">
      <div>
        <Link
          to="/outbound"
          className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline"
        >
          <ArrowLeft className="size-4" /> All orders
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              <span className="font-mono">{order.orderNumber}</span>
              <OrderStatusBadge status={order.status} />
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {order.warehouse.code} → {order.customer.name} ({order.customer.code})
              {order.shipBy && <> · ship by {order.shipBy}</>}
            </p>
            {order.notes && <p className="mt-1 text-sm text-slate-500">{order.notes}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {canManage && order.status === 'OPEN' && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil /> Edit
              </Button>
            )}
            {canManage && cancellable && (
              <Button
                variant="secondary"
                onClick={() => void run('cancel')}
                disabled={command.isPending}
              >
                <XCircle /> Cancel order
              </Button>
            )}
            {canManage && allocatable && (
              <Button onClick={() => void run('allocate')} disabled={command.isPending}>
                <ClipboardList /> {order.status === 'OPEN' ? 'Allocate stock' : 'Allocate again'}
              </Button>
            )}
            {canManage && releasable && (
              <Button
                variant={order.status === 'PARTIALLY_ALLOCATED' ? 'secondary' : 'primary'}
                onClick={() => void run('release')}
                disabled={command.isPending}
              >
                <Send />{' '}
                {order.status === 'PARTIALLY_ALLOCATED' ? 'Release as is' : 'Release to picking'}
              </Button>
            )}
            {canFulfil && shippable && (
              <Button onClick={() => setShipping(true)}>
                <Truck /> Ship
              </Button>
            )}
            {(order.status === 'PICKED' || order.status === 'SHIPPED') && (
              <Link
                to={`/outbound/${order.id}/packing-slip`}
                className="inline-flex items-center gap-2 rounded-md bg-white px-3 py-2 text-sm font-medium shadow-sm ring-1 ring-slate-300 hover:bg-slate-50"
              >
                <FileText className="size-4" /> Packing slip
              </Link>
            )}
          </div>
        </div>
      </div>

      <Timeline order={order} />

      {order.status === 'PARTIALLY_ALLOCATED' && (
        <Alert>
          Only {order.allocatedTotal} of {order.orderedTotal} unit(s) could be reserved. Receive
          more stock and allocate again, or release what is reserved now (the rest is shipped short;
          backorders come later).
        </Alert>
      )}

      <div>
        <h2 className="mb-2 font-semibold">Lines</h2>
        <DataTable
          caption="Order lines"
          columns={lineColumns}
          rows={order.lines}
          rowKey={(l) => l.id}
        />
      </div>

      {order.allocations.length > 0 && (
        <div>
          <h2 className="mb-2 font-semibold">Reservations</h2>
          <p className="mb-2 text-sm text-slate-600">
            Units held for this order: other orders and moves can&apos;t take them.
            {order.status === 'PICKING' && (
              <>
                {' '}
                Picking: {order.tasks.done} done, {order.tasks.open} open ·{' '}
                <Link to={`/tasks?orderId=${order.id}`} className="text-blue-700 hover:underline">
                  pick tasks
                </Link>
              </>
            )}
          </p>
          <DataTable
            caption="Reservations"
            columns={allocationColumns}
            rows={order.allocations}
            rowKey={(a) => a.id}
          />
        </div>
      )}

      {order.shipment && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm p-4 text-sm">
          <h2 className="flex items-center gap-2 font-semibold">
            <PackageCheck className="size-4 text-green-700" /> Shipped
          </h2>
          <p className="mt-1 text-slate-600">
            {order.shipment.carrier}
            {order.shipment.trackingNo && <> · tracking {order.shipment.trackingNo}</>} ·{' '}
            {fmt(order.shipment.shippedAt)} · {order.shipment.shippedBy ?? ''}
          </p>
        </div>
      )}

      {canManage && (
        <OrderFormDialog open={editing} order={order} onClose={() => setEditing(false)} />
      )}
      <ShipDialog order={order} open={shipping} onClose={() => setShipping(false)} />
    </section>
  );
}

function Timeline({ order }: { order: Order }) {
  const steps = [
    { label: 'Created', at: order.createdAt },
    { label: 'Allocated', at: order.allocatedAt },
    { label: 'Released', at: order.releasedAt },
    { label: 'Picked', at: order.pickedAt },
    {
      label: order.cancelledAt ? 'Cancelled' : 'Shipped',
      at: order.cancelledAt ?? order.shippedAt,
    },
  ];
  return (
    <ol className="grid gap-2 sm:grid-cols-5" aria-label="Progress">
      {steps.map((s) => (
        <li
          key={s.label}
          className={`rounded-md px-3 py-2 text-sm ring-1 ${s.at ? 'bg-white ring-slate-300' : 'bg-slate-50 text-slate-600 ring-slate-200'}`}
        >
          <div className="font-medium">{s.label}</div>
          <div className="text-xs">{fmt(s.at) ?? '—'}</div>
        </li>
      ))}
    </ol>
  );
}

/** Carrier + tracking number, then the staged units leave the building (SHIP movement). */
function ShipDialog({
  order,
  open,
  onClose,
}: {
  order: Order;
  open: boolean;
  onClose: () => void;
}) {
  const command = useOrderCommand(order.id);
  const [carrier, setCarrier] = useState('');
  const [trackingNo, setTrackingNo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [key, setKey] = useState(newKey);
  const units = order.lines.reduce((n, l) => n + l.pickedQty, 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = ShipOrderSchema.safeParse({ carrier, trackingNo });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setErrors({});
    try {
      await command.mutateAsync({ kind: 'ship', body: parsed.data, key });
      toast.success(`${order.orderNumber} shipped with ${parsed.data.carrier}`);
      setKey(newKey());
      onClose();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.fieldErrors.length > 0) {
        setErrors(
          Object.fromEntries(
            err.fieldErrors.map((f) => [f.path.replace(/^body\./, ''), f.message]),
          ),
        );
      } else {
        toast.error(err.detail ?? err.message);
      }
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Ship ${order.orderNumber}`}
      description={`${units} unit(s) waiting in staging leave the warehouse.`}
    >
      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
        <TextField
          label="Carrier"
          value={carrier}
          onChange={(e) => setCarrier(e.target.value)}
          placeholder="BlueDart"
          error={errors.carrier}
          autoFocus
        />
        <TextField
          label="Tracking number (optional)"
          value={trackingNo}
          onChange={(e) => setTrackingNo(e.target.value)}
          placeholder="BD123456789IN"
          error={errors.trackingNo}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Not yet
          </Button>
          <Button type="submit" disabled={command.isPending}>
            {command.isPending ? 'Shipping…' : 'Confirm shipment'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
