import { AlertTriangle, Copy, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { describeError } from '../../lib/error-text';
import { cn } from '../../lib/utils';
import { Button } from './button';

/**
 * The one way a screen shows "this could not be loaded" (Phase 10).
 *
 *   <ErrorPanel error={query.error} what="the stock list" onRetry={() => void query.refetch()} />
 *
 * - Plain words per kind of failure (lib/error-text): offline, busy, no access, not found…
 * - A Retry button only when retrying can help (not for "no access" or "not found").
 * - The request id as a "Reference" the user can copy into a support message: the same id is
 *   in the API logs (and in the browser's report), so support finds the exact failure.
 * - role="alert": screen readers announce it as soon as it appears.
 */
export function ErrorPanel({
  error,
  what,
  onRetry,
  isRetrying = false,
  className,
}: {
  error: unknown;
  /** What failed to load, in words: "the stock list", "this order". */
  what?: string;
  onRetry?: () => void;
  isRetrying?: boolean;
  className?: string;
}) {
  const text = describeError(error, what);
  const [copied, setCopied] = useState(false);

  async function copyReference() {
    if (!text.requestId) return;
    try {
      await navigator.clipboard.writeText(text.requestId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be blocked; the reference is still on screen to copy by hand.
    }
  }

  return (
    <div
      role="alert"
      className={cn('rounded-xl bg-red-50 p-4 text-sm text-red-900 ring-1 ring-red-200', className)}
    >
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-red-600" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{text.title}</p>
          <p className="mt-1">{text.detail}</p>
          {text.requestId && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-800">
              <span>
                Reference: <code className="font-mono">{text.requestId}</code>
              </span>
              <button
                type="button"
                onClick={() => void copyReference()}
                className="inline-flex items-center gap-1 rounded px-1 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-red-700"
              >
                <Copy className="size-3" aria-hidden />
                {copied ? 'Copied' : 'Copy'}
              </button>
            </p>
          )}
          {onRetry && text.retryable && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={onRetry}
              disabled={isRetrying}
            >
              <RotateCw className={cn(isRetrying && 'animate-spin')} aria-hidden />
              {isRetrying ? 'Trying again…' : 'Try again'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
