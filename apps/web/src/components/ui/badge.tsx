import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

/**
 * Status pill: a coloured dot + the word. Colour is never the only signal (the word is
 * always there), which matters for colour-blind users and for printed pages.
 * One meaning per colour across the app (docs/conventions.md, "Status colours"):
 *   blue = open / to do · amber = in progress or needs a look · green = done / OK
 *   red = damaged, cancelled-with-loss, failed · neutral = closed, cancelled, inactive
 */
const tones = {
  neutral: { pill: 'bg-slate-100 text-slate-700 ring-slate-500/15', dot: 'bg-slate-400' },
  green: { pill: 'bg-emerald-50 text-emerald-800 ring-emerald-600/20', dot: 'bg-emerald-500' },
  amber: { pill: 'bg-amber-50 text-amber-800 ring-amber-600/25', dot: 'bg-amber-500' },
  red: { pill: 'bg-red-50 text-red-700 ring-red-600/20', dot: 'bg-red-500' },
  blue: { pill: 'bg-blue-50 text-blue-700 ring-blue-600/20', dot: 'bg-blue-500' },
} as const;

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: keyof typeof tones;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        tones[tone].pill,
      )}
    >
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tones[tone].dot)} />
      {children}
    </span>
  );
}

export function ActiveBadge({ active }: { active: boolean }) {
  return active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>;
}
