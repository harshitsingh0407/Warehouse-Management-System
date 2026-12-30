import { ChevronRight, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/utils';

/**
 * Small building blocks of the dashboard. Every number is a LINK to the list behind it: a
 * client asking "which 3 orders?" gets the answer in one click, and the dashboard never
 * becomes a dead end of numbers nobody can check.
 */

/** Icon-chip colours for the KPI tiles: decoration only, the label says what the number is. */
const chipTones = {
  blue: 'bg-blue-50 text-blue-600',
  emerald: 'bg-emerald-50 text-emerald-600',
  violet: 'bg-violet-50 text-violet-600',
  amber: 'bg-amber-50 text-amber-600',
} as const;

/** Stat tile: icon · label · value · one line of context. */
export function KpiTile({
  label,
  value,
  detail,
  to,
  icon: Icon,
  tone = 'blue',
}: {
  label: string;
  value: string;
  detail: ReactNode;
  to: string;
  icon?: LucideIcon;
  tone?: keyof typeof chipTones;
}) {
  return (
    <Link
      to={to}
      className="group block rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:-translate-y-px hover:border-slate-300 hover:shadow-md focus-visible:outline-2 focus-visible:outline-blue-600"
    >
      <span className="flex items-center justify-between gap-2 text-sm font-medium text-slate-600">
        <span className="flex items-center gap-2.5">
          {Icon && (
            <span
              aria-hidden
              className={cn('grid size-8 place-items-center rounded-lg', chipTones[tone])}
            >
              <Icon className="size-4" />
            </span>
          )}
          {label}
        </span>
        <ChevronRight className="size-4 text-slate-300 group-hover:text-slate-500" aria-hidden />
      </span>
      <span className="mt-3 block text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
        {value}
      </span>
      <span className="mt-1 block text-xs text-slate-500">{detail}</span>
    </Link>
  );
}

/**
 * A white card with a heading and an optional link in the corner. `highlight` draws an amber
 * edge: used by "Needs attention" only while something actually needs a decision, so the eye
 * goes there first — and the card calms down again when the list is empty.
 */
export function Panel({
  title,
  action,
  children,
  className,
  highlight = false,
}: {
  title: string;
  action?: { label: string; to: string };
  children: ReactNode;
  className?: string;
  highlight?: boolean;
}) {
  return (
    <section
      className={cn(
        'rounded-xl border border-slate-200 bg-white p-4 shadow-sm',
        highlight && 'border-amber-300 ring-1 ring-amber-200 ring-inset',
        className,
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {action && (
          <Link to={action.to} className="text-xs font-medium text-blue-700 hover:underline">
            {action.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/** "Arrived 2" as a clickable row in a status list; zero rows are dimmed, not hidden. */
export function StatusRow({ label, count, to }: { label: string; count: number; to: string }) {
  return (
    <li>
      <Link
        to={to}
        className={cn(
          'flex items-center justify-between rounded px-2 py-1 text-sm hover:bg-slate-50',
          count === 0 ? 'text-slate-500' : 'text-slate-800',
        )}
      >
        <span>{label}</span>
        <span className="font-medium tabular-nums">{count}</span>
      </Link>
    </li>
  );
}

/** A small figure with a caption, for "Units received today: 10". */
export function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold text-slate-900">{value}</dd>
    </div>
  );
}
