import { useState } from 'react';
import type { Member, Role } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { ApiError } from '../../lib/api-client';
import { ROLE_INFO, ROLE_ORDER } from '../account/permission-catalog';
import { useChangeRole, useResetPassword, useSetMemberActive } from './members-api';
import type { TemporaryPasswordInfo } from './temp-password-dialog';

/** The server's message is written for people (LAST_ADMIN, SHARED_ACCOUNT, …): show it. */
function messageOf(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'NETWORK_ERROR') return 'Cannot reach the server. Nothing was changed.';
    return err.detail ?? err.message;
  }
  throw err; // a real bug: let the error boundary show it
}

export type MemberAction =
  | { kind: 'role'; member: Member }
  | { kind: 'deactivate'; member: Member }
  | { kind: 'reactivate'; member: Member }
  | { kind: 'reset'; member: Member };

/**
 * The confirm step for every row action on the Members page. Each one says plainly what will
 * happen BEFORE it happens; the API then enforces the rules again (admin only, own
 * organization only, keep at least one admin, not yourself).
 */
export function MemberActionDialog({
  action,
  organizationCode,
  onClose,
  onPassword,
}: {
  action: MemberAction | null;
  organizationCode: string;
  onClose: () => void;
  onPassword: (info: TemporaryPasswordInfo) => void;
}) {
  if (!action) return null;
  switch (action.kind) {
    case 'role':
      return <ChangeRoleDialog member={action.member} onClose={onClose} />;
    case 'deactivate':
    case 'reactivate':
      return (
        <ActiveDialog
          member={action.member}
          active={action.kind === 'reactivate'}
          onClose={onClose}
        />
      );
    case 'reset':
      return (
        <ResetPasswordDialog
          member={action.member}
          organizationCode={organizationCode}
          onClose={onClose}
          onPassword={onPassword}
        />
      );
  }
}

function ChangeRoleDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const [role, setRole] = useState<Role>(member.role);
  const [error, setError] = useState<string>();
  const change = useChangeRole();

  async function save() {
    setError(undefined);
    try {
      await change.mutateAsync({ userId: member.userId, role });
      onClose();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Change role of ${member.displayName}`}
      description="The new role applies within about 15 minutes (at their next automatic session refresh)."
    >
      {error && <Alert className="mb-4">{error}</Alert>}
      <SelectField
        label="Role"
        value={role}
        onChange={(e) => setRole(e.target.value as Role)}
        options={ROLE_ORDER.map((r) => ({ value: r, label: ROLE_INFO[r].label }))}
        hint={ROLE_INFO[role].description}
      />
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => void save()} disabled={change.isPending || role === member.role}>
          {change.isPending ? 'Saving…' : 'Save role'}
        </Button>
      </div>
    </Dialog>
  );
}

function ActiveDialog({
  member,
  active,
  onClose,
}: {
  member: Member;
  active: boolean;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const setActive = useSetMemberActive();

  async function confirm() {
    setError(undefined);
    try {
      await setActive.mutateAsync({ userId: member.userId, active });
      onClose();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={active ? `Reactivate ${member.displayName}?` : `Deactivate ${member.displayName}?`}
      description={
        active
          ? 'They can sign in to this organization again, with their existing password and role.'
          : 'They are signed out of this organization now and can no longer sign in to it. Their history (audit log, stock movements, tasks) is kept. You can reactivate them later.'
      }
    >
      {error && <Alert className="mb-4">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant={active ? 'primary' : 'danger'}
          onClick={() => void confirm()}
          disabled={setActive.isPending}
        >
          {setActive.isPending ? 'Saving…' : active ? 'Reactivate' : 'Deactivate'}
        </Button>
      </div>
    </Dialog>
  );
}

function ResetPasswordDialog({
  member,
  organizationCode,
  onClose,
  onPassword,
}: {
  member: Member;
  organizationCode: string;
  onClose: () => void;
  onPassword: (info: TemporaryPasswordInfo) => void;
}) {
  const [error, setError] = useState<string>();
  const reset = useResetPassword();

  async function confirm() {
    setError(undefined);
    try {
      const result = await reset.mutateAsync(member.userId);
      onPassword({
        reason: 'reset',
        displayName: result.member.displayName,
        email: result.member.email,
        organizationCode,
        temporaryPassword: result.temporaryPassword,
      });
      reset.reset(); // drop the password from the mutation's memory
      onClose();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Reset password of ${member.displayName}?`}
      description="Their current password stops working and they are signed out everywhere. You get a new temporary password to share; they choose their own at sign-in."
    >
      {error && <Alert className="mb-4">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => void confirm()} disabled={reset.isPending}>
          {reset.isPending ? 'Resetting…' : 'Reset password'}
        </Button>
      </div>
    </Dialog>
  );
}
