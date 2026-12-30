import { Boxes, Building2, Handshake, MapPin } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Permission, type LookupMatch, type LookupResponse, type LookupType } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { ApiError } from '../../lib/api-client';
import { useAuth } from '../auth/use-auth';
import { StockPanel } from '../inventory/stock-panel';
import { CodeInput } from './code-input';
import { LIST_PATH, lookupCode } from './lookup-api';

const ICONS: Record<LookupType, typeof Boxes> = {
  item: Boxes,
  location: MapPin,
  warehouse: Building2,
  partner: Handshake,
};

interface Scan {
  at: Date;
  result?: LookupResponse;
  error?: string;
  input: string;
}

function MatchCard({ match }: { match: LookupMatch }) {
  const Icon = ICONS[match.type];
  const { can } = useAuth();
  const showStock =
    can(Permission.INVENTORY_READ) && (match.type === 'location' || match.type === 'item');
  return (
    <li className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white shadow-sm p-3">
      <Icon className="mt-0.5 size-6 shrink-0 text-slate-500" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-medium">{match.label}</span>
          <Badge tone="blue">{match.type}</Badge>
          {match.matchedOn === 'barcode' && <Badge>by barcode</Badge>}
          {!match.isActive && <Badge tone="amber">inactive</Badge>}
        </div>
        {match.detail && <div className="mt-0.5 text-xs text-slate-500">{match.detail}</div>}
        {showStock && <StockPanel match={match} />}
      </div>
      <Link
        to={`${LIST_PATH[match.type]}?q=${encodeURIComponent(match.code)}`}
        className="text-sm font-medium text-blue-700 hover:underline"
      >
        Open
      </Link>
    </li>
  );
}

/**
 * Scan tester: shows what any scanned/typed code resolves to. It's the demo of the "scan or
 * enter" input that receiving, putaway, picking and counting screens reuse.
 */
export function ScanPage() {
  const [scans, setScans] = useState<Scan[]>([]);

  async function handle(code: string) {
    const scan: Scan = { at: new Date(), input: code };
    try {
      scan.result = await lookupCode(code, { mode: 'exact' });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      scan.error = err.fieldErrors[0]?.message ?? err.detail ?? err.message;
    }
    setScans((prev) => [scan, ...prev].slice(0, 10));
  }

  const [latest, ...history] = scans;

  return (
    <section className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Scan or enter</h1>
        <p className="mt-1 text-sm text-slate-600">
          Type a code and press Enter, or use a scanner. Labels carry a prefix (LOC:, ITEM:, WH:,
          BP:) so the type is never ambiguous; plain SKUs and barcodes work too.
        </p>
      </div>

      <CodeInput onSubmit={(code) => void handle(code)} autoFocus />

      {latest && (
        <div aria-live="polite" className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">
            Result for <span className="font-mono">{latest.input}</span>
          </h2>
          {latest.error && <Alert>{latest.error}</Alert>}
          {latest.result && latest.result.matches.length === 0 && (
            <Alert tone="warning">
              Nothing found for <span className="font-mono">{latest.result.normalized}</span>.
            </Alert>
          )}
          {latest.result && latest.result.matches.length > 1 && (
            <p className="text-xs text-slate-500">
              Several records share this code. Labels with a prefix avoid this.
            </p>
          )}
          <ul className="space-y-2">
            {latest.result?.matches.map((m) => (
              <MatchCard key={`${m.type}-${m.id}`} match={m} />
            ))}
          </ul>
        </div>
      )}

      {history.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold text-slate-700">Earlier scans</h2>
          <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm text-sm">
            {history.map((s, i) => (
              <li key={i} className="flex justify-between gap-3 px-3 py-2">
                <span className="font-mono">{s.input}</span>
                <span className="text-slate-500">
                  {s.error
                    ? 'error'
                    : s.result?.matches.length
                      ? s.result.matches.map((m) => m.label).join('; ')
                      : 'not found'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
