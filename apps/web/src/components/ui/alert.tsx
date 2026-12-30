import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

/** Inline message box. `role="alert"` makes screen readers announce errors immediately. */
export function Alert({
  tone = 'error',
  children,
  className,
}: {
  tone?: 'error' | 'warning' | 'info' | 'success';
  children: ReactNode;
  className?: string;
}) {
  const styles = {
    error: 'bg-red-50 text-red-800 ring-red-200',
    warning: 'bg-amber-50 text-amber-800 ring-amber-200',
    info: 'bg-blue-50 text-blue-800 ring-blue-200',
    success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  }[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('rounded-lg p-3 text-sm ring-1 ring-inset', styles, className)}
    >
      {children}
    </div>
  );
}
