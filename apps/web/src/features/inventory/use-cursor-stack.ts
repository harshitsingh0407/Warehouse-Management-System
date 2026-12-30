import { useState } from 'react';

/**
 * Previous/Next over keyset pages (ADR-0014): page 1 has no cursor, "Next" pushes the cursor
 * the server returned, "Previous" pops. When `filterKey` changes (a filter changed) the stack
 * resets to page 1. Same idea as the master-data useListState, without the search box.
 */
export function useCursorStack(filterKey: string) {
  const [stack, setStack] = useState<{ key: string; cursors: string[] }>({
    key: filterKey,
    cursors: [],
  });
  const cursors = stack.key === filterKey ? stack.cursors : [];
  if (stack.key !== filterKey) setStack({ key: filterKey, cursors: [] });

  return {
    cursor: cursors.at(-1),
    page: cursors.length + 1,
    hasPrevious: cursors.length > 0,
    next: (cursor: string) => setStack({ key: filterKey, cursors: [...cursors, cursor] }),
    previous: () => setStack({ key: filterKey, cursors: cursors.slice(0, -1) }),
  };
}
