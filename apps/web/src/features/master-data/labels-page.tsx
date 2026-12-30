import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { labelPayload, LOCATION_KINDS } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { fetchList, useResourceList, type ListParams, type RecordOf } from './api';

/** SVG QR code (vector: sharp at any print size). The SVG comes from the qrcode library, not user input. */
function QrCode({ value, size = 112 }: { value: string; size?: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let cancelled = false;
    void QRCode.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then((s) => {
      if (!cancelled) setSvg(s);
    });
    return () => {
      cancelled = true;
    };
  }, [value]);
  return (
    <div
      role="img"
      aria-label={`QR code ${value}`}
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/** Fetch every page (up to `max` records) for printing: labels are printed in batches. */
async function fetchAll<R extends 'locations' | 'items'>(
  resource: R,
  params: ListParams,
  max = 500,
) {
  const rows: RecordOf<R>[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchList(resource, { ...params, limit: 100, cursor });
    rows.push(...page.data);
    cursor = page.page.nextCursor ?? undefined;
  } while (cursor && rows.length < max);
  return rows.slice(0, max);
}

interface Label {
  key: string;
  payload: string;
  code: string;
  line1: string;
  line2: string;
}

/**
 * Printable QR labels. Each QR encodes a prefixed code, e.g. "LOC:A-01-02" or "ITEM:SKU-100":
 * scanning it in any "scan or enter" field resolves to exactly one record (ADR-0008).
 * Print from the browser (Ctrl+P): the page hides everything except the label sheet.
 */
export function LabelsPage() {
  const [what, setWhat] = useState<'locations' | 'items'>('locations');
  const [warehouseId, setWarehouseId] = useState('');
  const [kind, setKind] = useState('BIN');
  const [prefix, setPrefix] = useState('');
  const warehouses = useResourceList('warehouses', { isActive: true, limit: 100 });

  const params: ListParams =
    what === 'locations'
      ? {
          isActive: true,
          warehouseId: warehouseId || undefined,
          kind: kind || undefined,
          q: prefix || undefined,
        }
      : { isActive: true, q: prefix || undefined };

  const labels = useQuery({
    queryKey: ['labels', what, params],
    queryFn: async (): Promise<Label[]> =>
      what === 'locations'
        ? (await fetchAll('locations', params)).map((l) => ({
            key: l.id,
            payload: labelPayload('location', l.code),
            code: l.code,
            line1: `${l.warehouseCode} · ${l.path}`,
            line2: `${l.kind} · ${l.type}`,
          }))
        : (await fetchAll('items', params)).map((i) => ({
            key: i.id,
            payload: labelPayload('item', i.sku),
            code: i.sku,
            line1: i.name,
            line2: i.barcodes[0] ? `EAN ${i.barcodes[0]}` : '',
          })),
  });

  const selectClass =
    'rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset';

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Labels</h1>
          <p className="mt-1 text-sm text-slate-600">
            QR labels for bins and products. Print on A4 or label sheets (Ctrl+P).
          </p>
        </div>
        <Button onClick={() => window.print()} disabled={!labels.data?.length}>
          <Printer /> Print {labels.data?.length ?? 0} labels
        </Button>
      </div>

      <div className="mt-6 flex flex-wrap gap-3 print:hidden">
        <select
          aria-label="Label type"
          value={what}
          onChange={(e) => setWhat(e.target.value as 'locations' | 'items')}
          className={selectClass}
        >
          <option value="locations">Location labels</option>
          <option value="items">Item labels</option>
        </select>
        {what === 'locations' && (
          <>
            <select
              aria-label="Warehouse"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className={selectClass}
            >
              <option value="">All warehouses</option>
              {warehouses.data?.data.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code}
                </option>
              ))}
            </select>
            <select
              aria-label="Kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className={selectClass}
            >
              <option value="">All kinds</option>
              {LOCATION_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </>
        )}
        <input
          aria-label="Filter by code"
          placeholder="Filter, e.g. A-01"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          className="rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        />
      </div>

      {labels.error && (
        <ErrorPanel
          className="mt-4"
          error={labels.error}
          what="the labels"
          onRetry={() => void labels.refetch()}
          isRetrying={labels.isFetching}
        />
      )}
      {labels.isPending && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {labels.data?.length === 0 && (
        <p className="mt-6 text-sm text-slate-500">No records match.</p>
      )}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 print:mt-0 print:grid-cols-3 print:gap-2">
        {labels.data?.map((l) => (
          <div
            key={l.key}
            className="flex break-inside-avoid items-center gap-3 rounded-md border border-slate-300 bg-white p-3"
          >
            <QrCode value={l.payload} />
            <div className="min-w-0">
              <div className="font-mono text-lg leading-tight font-bold break-all">{l.code}</div>
              <div className="mt-1 text-xs text-slate-600">{l.line1}</div>
              <div className="text-xs text-slate-500">{l.line2}</div>
              <div className="mt-1 font-mono text-[10px] text-slate-600">{l.payload}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
