import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { Button } from './button';

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
}

/**
 * A plain, accessible table driven by column definitions. Sorting, filtering and paging happen
 * on the SERVER (keyset pagination, ADR-0014): the browser only ever holds one page, so the
 * table stays fast whether a tenant has 50 items or 500,000.
 *
 * Looks (UI refresh, ADR-0031): white card, roomy rows, row highlight on hover. On wide
 * screens the header row sticks to the top while a long page scrolls; on narrow screens the
 * table scrolls sideways instead (a sticky header cannot work inside a sideways scroller).
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  isLoading,
  empty = 'Nothing here yet.',
  caption,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  isLoading?: boolean;
  empty?: ReactNode;
  caption?: string;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm lg:overflow-x-visible">
      <table className={cn('w-full text-left text-sm', isLoading && rows && 'opacity-60')}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="text-xs text-slate-600 uppercase">
          <tr>
            {columns.map((c) => (
              <th
                key={c.header}
                scope="col"
                className={cn(
                  'border-b border-slate-200 bg-slate-50 px-4 py-2.5 font-semibold tracking-wide first:rounded-tl-xl last:rounded-tr-xl lg:sticky lg:top-0 lg:z-10',
                  c.className,
                )}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {!rows && isLoading && (
            <tr>
              <td colSpan={columns.length} className="px-4 py-8 text-center text-slate-500">
                Loading…
              </td>
            </tr>
          )}
          {rows?.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-4 py-8 text-center text-slate-500">
                {empty}
              </td>
            </tr>
          )}
          {rows?.map((row) => (
            <tr key={rowKey(row)} className="transition-colors hover:bg-slate-50">
              {columns.map((c) => (
                <td key={c.header} className={cn('px-4 py-3 align-middle', c.className)}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Previous / Next for cursor pagination. There is no "page 7 of 40": keyset paging doesn't count. */
export function Pager({
  page,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
}: {
  page: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <nav
      className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-600"
      aria-label="Pagination"
    >
      <span>Page {page}</span>
      <Button variant="secondary" size="sm" disabled={!hasPrevious} onClick={onPrevious}>
        <ChevronLeft /> Previous
      </Button>
      <Button variant="secondary" size="sm" disabled={!hasNext} onClick={onNext}>
        Next <ChevronRight />
      </Button>
    </nav>
  );
}
