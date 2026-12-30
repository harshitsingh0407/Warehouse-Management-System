import { ArrowLeft, ClipboardCheck, Pencil, Printer, Truck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  ASN_RECEIVABLE,
  canAsnTransition,
  discrepancyFlags,
  Permission,
  type Asn,
  type DiscrepancyFlag,
  type ReceiptLine,
} from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DataTable, type Column } from '../../components/ui/data-table';
import { Dialog } from '../../components/ui/dialog';
import { ApiError } from '../../lib/api-client';
import { useAuth } from '../auth/use-auth';
import { historyLink } from '../inventory/links';
import { newKey, useAsn, useAsnCommand, useDiscrepancies } from './api';
import { AsnFormDialog } from './asn-form-dialog';
import { AsnStatusBadge } from './asn-status-badge';
import { CheckInDialog } from './check-in-dialog';
import { ReceivePanel } from './receive-panel';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string | null) => (iso ? when.format(new Date(iso)) : null);

const FLAG_TONE: Record<DiscrepancyFlag, 'amber' | 'blue' | 'red'> = {
  SHORT: 'amber',
  OVER: 'blue',
  DAMAGED: 'red',
};

function Flags({ flags }: { flags: readonly DiscrepancyFlag[] }) {
  if (flags.length === 0) return <Badge tone="green">OK</Badge>;
  return (
    <span className="inline-flex gap-1">
      {flags.map((f) => (
        <Badge key={f} tone={FLAG_TONE[f]}>
          {f.toLowerCase()}
        </Badge>
      ))}
    </span>
  );
}

/** Errors of a command button (not a form): show them as a toast. */
function toastError(err: unknown) {
  if (!(err instanceof ApiError)) throw err;
  toast.error(err.detail ?? err.message);
}

/**
 * One ASN, the screen the dock team lives on. What it shows depends on the status:
 *   OPEN       → Edit / Cancel (manager), Check in (operator)
 *   ARRIVED,
 *   RECEIVING  → Receive panel, received lines (with Void), Complete receiving
 *   RECEIVED   → discrepancy report + putaway progress
 *   CLOSED     → the report, and links to the ledger
 */
export function AsnDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const query = useAsn(id);
  const asn = query.data;

  if (query.error)
    return (
      <ErrorPanel
        error={query.error}
        what="this ASN"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  if (!asn) return <p className="text-sm text-slate-500">Loading…</p>;

  return (
    <AsnDetail
      asn={asn}
      canManage={can(Permission.INBOUND_MANAGE)}
      canReceive={can(Permission.INBOUND_RECEIVE)}
    />
  );
}

function AsnDetail({
  asn,
  canManage,
  canReceive,
}: {
  asn: Asn;
  canManage: boolean;
  canReceive: boolean;
}) {
  const command = useAsnCommand(asn.id);
  const [editing, setEditing] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [completing, setCompleting] = useState(false);
  const receivable = ASN_RECEIVABLE.includes(asn.status);
  const showReport = asn.status === 'RECEIVED' || asn.status === 'CLOSED';
  const report = useDiscrepancies(asn.id, showReport);

  async function cancel() {
    if (!window.confirm(`Cancel ${asn.asnNumber}? This cannot be undone.`)) return;
    try {
      await command.mutateAsync({ kind: 'cancel', version: asn.version });
      toast.success(`${asn.asnNumber} cancelled`);
    } catch (err) {
      toastError(err);
    }
  }

  const lineColumns: Column<Asn['lines'][number]>[] = [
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
    { header: 'Expected', className: 'text-right tabular-nums', cell: (l) => l.expectedQty },
    { header: 'Good', className: 'text-right tabular-nums', cell: (l) => l.receivedGood },
    {
      header: 'Damaged',
      className: 'text-right tabular-nums',
      cell: (l) =>
        l.receivedDamaged ? <span className="text-red-700">{l.receivedDamaged}</span> : 0,
    },
    {
      header: 'Check',
      cell: (l) =>
        asn.status === 'OPEN' ? (
          '—'
        ) : (
          <Flags flags={discrepancyFlags(l.expectedQty, l.receivedGood, l.receivedDamaged)} />
        ),
    },
  ];

  return (
    <section className="space-y-6">
      <div>
        <Link
          to="/inbound"
          className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline print:hidden"
        >
          <ArrowLeft className="size-4" /> All ASNs
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              <span className="font-mono">{asn.asnNumber}</span>
              <AsnStatusBadge status={asn.status} />
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {asn.supplier.name} ({asn.supplier.code}) → {asn.warehouse.code}
              {asn.expectedDate && <> · expected {asn.expectedDate}</>}
            </p>
            {asn.notes && <p className="mt-1 text-sm text-slate-500">{asn.notes}</p>}
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            {canManage && asn.status === 'OPEN' && (
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  <Pencil /> Edit
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void cancel()}
                  disabled={command.isPending}
                >
                  <XCircle /> Cancel ASN
                </Button>
              </>
            )}
            {canReceive && canAsnTransition(asn.status, 'ARRIVED') && (
              <Button onClick={() => setCheckingIn(true)}>
                <Truck /> Check in truck
              </Button>
            )}
            {canReceive && receivable && (
              <Button onClick={() => setCompleting(true)}>
                <ClipboardCheck /> Complete receiving
              </Button>
            )}
            {showReport && (
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer /> Print
              </Button>
            )}
          </div>
        </div>
      </div>

      <Timeline asn={asn} />

      {canReceive && receivable && <ReceivePanel key={asn.id} asn={asn} />}

      <div>
        <h2 className="mb-2 font-semibold">Lines</h2>
        <DataTable
          caption="ASN lines"
          columns={lineColumns}
          rows={asn.lines}
          rowKey={(l) => l.id}
        />
      </div>

      {asn.receipts.length > 0 && <Receipts asn={asn} canVoid={canReceive && receivable} />}

      {showReport && report.data && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm p-4">
          <h2 className="font-semibold">Discrepancy report</h2>
          <p className="mt-1 text-sm text-slate-600">
            {report.data.clean
              ? 'Everything arrived as announced, undamaged.'
              : `Expected ${report.data.totals.expected}, received ${report.data.totals.good} good and ${report.data.totals.damaged} damaged.`}
          </p>
          <ul className="mt-3 space-y-1 text-sm">
            {report.data.lines
              .filter((l) => l.flags.length > 0)
              .map((l) => (
                <li key={l.asnLineId} className="flex items-center gap-2">
                  <span className="font-mono">{l.sku}</span>
                  <Flags flags={l.flags} />
                  <span className="text-slate-600">
                    variance {l.variance > 0 ? '+' : ''}
                    {l.variance}
                    {l.damaged > 0 && `, ${l.damaged} damaged in quarantine`}
                  </span>
                </li>
              ))}
          </ul>
          <p className="mt-3 text-sm print:hidden">
            Putaway: {asn.tasks.done} done, {asn.tasks.open} open ·{' '}
            <Link to={`/tasks?asnId=${asn.id}`} className="text-blue-700 hover:underline">
              open putaway tasks
            </Link>
          </p>
        </div>
      )}

      {canManage && <AsnFormDialog open={editing} asn={asn} onClose={() => setEditing(false)} />}
      <CheckInDialog asn={asn} open={checkingIn} onClose={() => setCheckingIn(false)} />
      <CompleteDialog asn={asn} open={completing} onClose={() => setCompleting(false)} />
    </section>
  );
}

function Timeline({ asn }: { asn: Asn }) {
  const steps = [
    { label: 'Created', at: asn.createdAt },
    {
      label: 'Arrived',
      at: asn.arrivedAt,
      extra: asn.arrivedAt
        ? `${asn.carrier ?? ''}${asn.trailerNo ? ` · ${asn.trailerNo}` : ''} · ${asn.dockLocation?.code ?? ''}`
        : null,
    },
    { label: 'Received', at: asn.receivedAt },
    { label: asn.cancelledAt ? 'Cancelled' : 'Closed', at: asn.cancelledAt ?? asn.closedAt },
  ];
  return (
    <ol className="grid gap-2 sm:grid-cols-4" aria-label="Progress">
      {steps.map((s) => (
        <li
          key={s.label}
          className={`rounded-md px-3 py-2 text-sm ring-1 ${s.at ? 'bg-white ring-slate-300' : 'bg-slate-50 text-slate-600 ring-slate-200'}`}
        >
          <div className="font-medium">{s.label}</div>
          <div className="text-xs">{fmt(s.at) ?? '—'}</div>
          {s.extra && <div className="text-xs text-slate-500">{s.extra}</div>}
        </li>
      ))}
    </ol>
  );
}

function Receipts({ asn, canVoid }: { asn: Asn; canVoid: boolean }) {
  const command = useAsnCommand(asn.id);
  const [confirming, setConfirming] = useState<{ id: string; key: string } | null>(null);

  async function voidLine(line: ReceiptLine, key: string) {
    try {
      await command.mutateAsync({ kind: 'void', receiptLineId: line.id, key });
      toast.success(`Voided ${line.qty} × ${line.sku}`);
      setConfirming(null);
    } catch (err) {
      toastError(err);
    }
  }

  const columns: Column<ReceiptLine>[] = [
    { header: 'When', cell: (r) => fmt(r.createdAt) },
    { header: 'Item', cell: (r) => <span className="font-mono">{r.sku}</span> },
    { header: 'Qty', className: 'text-right tabular-nums', cell: (r) => r.qty },
    {
      header: 'Condition',
      cell: (r) => (
        <Badge tone={r.condition === 'GOOD' ? 'green' : 'red'}>{r.condition.toLowerCase()}</Badge>
      ),
    },
    {
      header: 'Bin',
      cell: (r) => (
        <Link
          to={historyLink({
            locationId: r.location.id,
            locationCode: r.location.code,
            itemId: r.itemId,
            sku: r.sku,
          })}
          className="font-mono text-blue-700 hover:underline"
        >
          {r.location.code}
        </Link>
      ),
    },
    { header: 'By', cell: (r) => r.receivedBy ?? '—' },
    {
      header: '',
      className: 'w-px whitespace-nowrap text-right print:hidden',
      cell: (r) => {
        if (r.voidedAt)
          return <span className="text-xs text-slate-500">voided by {r.voidedBy}</span>;
        if (!canVoid) return null;
        if (confirming?.id === r.id) {
          return (
            <span className="inline-flex gap-1">
              <Button
                size="sm"
                variant="danger"
                disabled={command.isPending}
                onClick={() => void voidLine(r, confirming.key)}
              >
                Confirm void
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setConfirming(null)}>
                Keep
              </Button>
            </span>
          );
        }
        return (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setConfirming({ id: r.id, key: newKey() })}
          >
            Void
          </Button>
        );
      },
    },
  ];

  return (
    <div>
      <h2 className="mb-2 font-semibold">Received</h2>
      <DataTable
        caption="Receipt lines"
        columns={columns}
        rows={asn.receipts}
        rowKey={(r) => r.id}
      />
    </div>
  );
}

/**
 * Confirmation before completing: shows the discrepancies the system will record, so the
 * operator can still receive a forgotten carton before closing receiving.
 */
function CompleteDialog({ asn, open, onClose }: { asn: Asn; open: boolean; onClose: () => void }) {
  const command = useAsnCommand(asn.id);
  const [key, setKey] = useState(newKey);
  const issues = asn.lines
    .map((l) => ({
      ...l,
      flags: discrepancyFlags(l.expectedQty, l.receivedGood, l.receivedDamaged),
    }))
    .filter((l) => l.flags.length > 0);
  const goodTotal = asn.lines.reduce((n, l) => n + l.receivedGood, 0);

  async function confirm() {
    try {
      const done = await command.mutateAsync({ kind: 'complete', key });
      toast.success(
        done.status === 'CLOSED'
          ? `${asn.asnNumber} closed: nothing to put away`
          : `${asn.asnNumber} received: ${done.tasks.open} putaway task(s) created`,
      );
      setKey(newKey());
      onClose();
    } catch (err) {
      toastError(err);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Complete receiving ${asn.asnNumber}?`}
    >
      <div className="space-y-3 text-sm">
        {issues.length === 0 ? (
          <p>Everything arrived as announced.</p>
        ) : (
          <ul className="space-y-1">
            {issues.map((l) => (
              <li key={l.id} className="flex items-center gap-2">
                <span className="font-mono">{l.sku}</span> <Flags flags={l.flags} />
                <span className="text-slate-600">
                  expected {l.expectedQty}, good {l.receivedGood}, damaged {l.receivedDamaged}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-slate-600">
          {goodTotal > 0
            ? `${goodTotal} good unit(s) wait at ${asn.dockLocation?.code ?? 'the dock'}; putaway tasks will be created.`
            : 'No good units: the ASN will close straight away.'}{' '}
          Receiving can't be reopened.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Not yet
          </Button>
          <Button onClick={() => void confirm()} disabled={command.isPending}>
            {command.isPending ? 'Saving…' : 'Complete receiving'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
