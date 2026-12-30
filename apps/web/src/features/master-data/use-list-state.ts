import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

export type StatusFilter = 'active' | 'inactive' | 'all';

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/**
 * Search box + status filter + cursor pagination state for a list page.
 *
 * Cursor pagination in the UI is a STACK: page 1 has no cursor; "Next" pushes the cursor the
 * server returned; "Previous" pops. Changing the search or a filter starts again at page 1.
 * The search text lives in the URL (?q=SKU-100), so a scan result can link straight to a
 * filtered list and the browser's Back button works.
 */
export function useListState(filterKey: string) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [status, setStatus] = useState<StatusFilter>('active');
  const q = useDebounced(search.trim(), 250);

  useEffect(() => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (q) next.set('q', q);
        else next.delete('q');
        return next;
      },
      { replace: true },
    );
  }, [q, setParams]);

  const key = `${q}|${status}|${filterKey}`;
  const [stack, setStack] = useState<{ key: string; cursors: string[] }>({ key, cursors: [] });
  // Filters changed → back to page 1 (adjusting state during render is React's recommended
  // alternative to an effect for "reset when an input changes").
  const cursors = stack.key === key ? stack.cursors : [];
  if (stack.key !== key) setStack({ key, cursors: [] });

  return {
    search,
    setSearch,
    status,
    setStatus,
    params: {
      q: q || undefined,
      isActive: status === 'all' ? undefined : status === 'active',
      cursor: cursors.at(-1),
    },
    page: cursors.length + 1,
    hasPrevious: cursors.length > 0,
    next: (cursor: string) => setStack({ key, cursors: [...cursors, cursor] }),
    previous: () => setStack({ key, cursors: cursors.slice(0, -1) }),
  };
}
