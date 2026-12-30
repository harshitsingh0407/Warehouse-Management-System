import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { usePackingSlip } from './api';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The paper that travels in the box. A print page, not a PDF: the browser's "Save as PDF"
 * covers that, and nothing extra runs on the server (ADR-0021). The app's header and nav
 * hide themselves in print (`print:hidden`), so only the slip lands on the paper.
 *
 * Data comes from GET /orders/:id/packing-slip, a read model built for printing (address
 * lines ready to print, short quantities worked out), so the page has no business logic.
 */
export function PackingSlipPage() {
  const { id = '' } = useParams();
  const query = usePackingSlip(id);
  const slip = query.data;

  if (query.error)
    return (
      <ErrorPanel
        error={query.error}
        what="the packing slip"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  if (!slip) return <p className="text-sm text-slate-500">Loading…</p>;

  const anyShort = slip.lines.some((l) => l.short > 0);

  return (
    <section className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between print:hidden">
        <Link
          to={`/outbound/${slip.orderId}`}
          className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline"
        >
          <ArrowLeft className="size-4" /> Back to {slip.orderNumber}
        </Link>
        <Button onClick={() => window.print()}>
          <Printer /> Print
        </Button>
      </div>

      <article className="rounded-xl border border-slate-200 bg-white shadow-sm p-8 print:border-0 print:p-0">
        <header className="flex items-start justify-between border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Packing slip</h1>
            <p className="mt-1 font-mono text-lg">{slip.orderNumber}</p>
          </div>
          <div className="text-right text-sm">
            <div className="font-medium">{slip.warehouse.name}</div>
            <div className="text-slate-500">Warehouse {slip.warehouse.code}</div>
          </div>
        </header>

        <div className="grid grid-cols-2 gap-6 py-4 text-sm">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Ship to
            </h2>
            <p className="mt-1 font-medium">{slip.customer.name}</p>
            {slip.customer.address.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p className="text-slate-500">Customer {slip.customer.code}</p>
          </div>
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Shipment
            </h2>
            {slip.shipment ? (
              <>
                <p className="mt-1">{slip.shipment.carrier}</p>
                {slip.shipment.trackingNo && <p>Tracking {slip.shipment.trackingNo}</p>}
                <p>{when.format(new Date(slip.shipment.shippedAt))}</p>
              </>
            ) : (
              <p className="mt-1 text-slate-500">Not shipped yet (draft)</p>
            )}
          </div>
        </div>

        <table className="w-full border-t border-slate-200 text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-2">#</th>
              <th className="py-2 pr-2">SKU</th>
              <th className="py-2 pr-2">Description</th>
              <th className="py-2 pr-2">UoM</th>
              <th className="py-2 pr-2 text-right">Ordered</th>
              <th className="py-2 pr-2 text-right">Shipped</th>
              <th className="py-2 text-right">Short</th>
            </tr>
          </thead>
          <tbody>
            {slip.lines.map((l) => (
              <tr key={l.lineNo} className="border-t border-slate-100">
                <td className="py-2 pr-2 text-slate-500">{l.lineNo}</td>
                <td className="py-2 pr-2 font-mono">{l.sku}</td>
                <td className="py-2 pr-2">{l.itemName}</td>
                <td className="py-2 pr-2">{l.uom}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{l.ordered}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{l.shipped}</td>
                <td className="py-2 text-right tabular-nums">{l.short || '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-300 font-semibold">
              <td colSpan={4} className="py-2">
                Total
              </td>
              <td className="py-2 pr-2 text-right tabular-nums">{slip.totals.ordered}</td>
              <td className="py-2 pr-2 text-right tabular-nums">{slip.totals.shipped}</td>
              <td className="py-2 text-right tabular-nums">
                {slip.totals.ordered - slip.totals.shipped || '—'}
              </td>
            </tr>
          </tfoot>
        </table>

        {anyShort && (
          <p className="mt-4 text-sm text-slate-600">
            Short quantities were not available and will not follow in a later delivery.
          </p>
        )}
      </article>
    </section>
  );
}
