import { Link } from 'react-router';
import type { LookupMatch } from '@wms/shared';
import { useBalances } from './api';
import { stockLink } from './links';

/**
 * "Stock here" under a scan result: for a bin, what it holds; for an item, where it is.
 * The first question an operator asks after scanning anything.
 */
export function StockPanel({ match }: { match: LookupMatch }) {
  const isLocation = match.type === 'location';
  const filter = isLocation ? { locationId: match.id } : { itemId: match.id };
  const query = useBalances({ ...filter, limit: 5 });
  const rows = query.data?.data ?? [];

  if (query.isPending) return <p className="mt-2 text-xs text-slate-500">Loading stock…</p>;
  if (query.error) return null; // the lookup result is still useful without stock
  return (
    <div className="mt-2 rounded-md bg-slate-50 p-2 text-sm">
      {rows.length === 0 ? (
        <p className="text-slate-500">
          {isLocation ? 'Empty: no stock in this location.' : 'No stock anywhere.'}
        </p>
      ) : (
        <ul className="space-y-0.5">
          {rows.map((b) => (
            <li key={b.id} className="flex justify-between gap-3">
              <span className="font-mono">
                {isLocation ? b.sku : `${b.warehouseCode} ${b.locationCode}`}
              </span>
              <span className="tabular-nums">
                {b.onHand}
                {b.allocated > 0 && (
                  <span className="text-xs text-slate-500"> ({b.available} available)</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link
        to={stockLink(
          isLocation
            ? { locationId: match.id, locationCode: match.code }
            : { itemId: match.id, sku: match.code },
        )}
        className="mt-1 inline-block text-xs font-medium text-blue-700 hover:underline"
      >
        {query.data?.page.nextCursor ? 'See all stock' : 'Open in Stock'}
      </Link>
    </div>
  );
}
