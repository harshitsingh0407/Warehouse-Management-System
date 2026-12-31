import { Check, Copy, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';

export interface TemporaryPasswordInfo {
  /** "created" after Add member, "reset" after Reset password. */
  reason: 'created' | 'reset';
  displayName: string;
  email: string;
  organizationCode: string;
  temporaryPassword: string;
}

/**
 * Shows a generated temporary password ONCE (ADR-0032). The password lives only in this
 * component's props while the dialog is open: it is not cached by TanStack Query, not written
 * to storage, and gone when the dialog closes. The server never shows it again.
 */
export function TemporaryPasswordDialog({
  info,
  onClose,
}: {
  info: TemporaryPasswordInfo | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  if (!info) return null;

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success('Temporary password copied');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copy is blocked in this browser: select the password instead.');
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={info.reason === 'created' ? 'Member added' : 'Password reset'}
      description={`Share this temporary password with ${info.displayName}. They must choose their own password when they sign in.`}
    >
      <dl className="space-y-3 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-slate-600">Email</dt>
          <dd className="font-medium text-slate-900">{info.email}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-600">Organization code</dt>
          <dd className="font-mono font-medium text-slate-900">{info.organizationCode}</dd>
        </div>
        <div>
          <dt className="text-slate-600">Temporary password</dt>
          <dd className="mt-1 flex items-center gap-2">
            <output
              aria-label="Temporary password"
              className="flex-1 rounded-lg bg-slate-900 px-3 py-2.5 text-center font-mono text-lg tracking-wider text-white select-all"
            >
              {info.temporaryPassword}
            </output>
            <Button
              variant="secondary"
              onClick={() => void copy(info.temporaryPassword)}
              aria-label="Copy temporary password"
            >
              {copied ? <Check className="text-emerald-600" aria-hidden /> : <Copy aria-hidden />}
              Copy
            </Button>
          </dd>
        </div>
      </dl>

      <Alert tone="warning" className="mt-5 flex items-start gap-2">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          <strong>You won&apos;t see this password again.</strong> Share it privately with this
          person only, not in a group chat or a ticket. If it gets lost, use Reset password.
        </span>
      </Alert>

      <div className="mt-5 flex justify-end">
        <Button onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
