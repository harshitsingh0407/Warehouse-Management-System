import { ArrowLeft, WifiOff } from 'lucide-react';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/alert';
import { useTaskRoutes } from './task-routes';

/** "← All tasks" / "← Operator home", depending on the shell. */
export function BackToTasks() {
  const routes = useTaskRoutes();
  return (
    <Link
      to={routes.listPath}
      className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline ops:text-base"
    >
      <ArrowLeft className="size-4" /> {routes.listLabel}
    </Link>
  );
}

/**
 * The task's ASN / order / count number. A link in the desktop app; plain text in the
 * operator view, which has no desktop pages to send a phone user to.
 */
export function SourceRef({ to, code }: { to: string; code: string }) {
  const routes = useTaskRoutes();
  if (routes.ops) return <span className="font-mono">{code}</span>;
  return (
    <Link to={to} className="font-mono text-blue-700 hover:underline">
      {code}
    </Link>
  );
}

/**
 * Shown while a Confirm waits for the network. TanStack Query PAUSES a mutation started while
 * offline instead of failing it, and sends it by itself when the connection returns; the
 * request carries the screen's Idempotency-Key, so it can never be applied twice (ADR-0025).
 */
export function WaitingForConnection({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <Alert tone="warning">
      <span className="inline-flex items-start gap-2">
        <WifiOff className="mt-0.5 size-4 shrink-0" />
        No connection. Your confirmation is kept and will be sent automatically when you are back
        online. You can stay on this screen.
      </span>
    </Alert>
  );
}
