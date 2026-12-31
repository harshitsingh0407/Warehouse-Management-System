import { ChevronDown, KeyRound, Power, ShieldCheck, UserPlus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { Permission, type Member } from '@wms/shared';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DataTable, type Column } from '../../components/ui/data-table';
import { ErrorPanel } from '../../components/ui/error-panel';
import { PageHeader } from '../../components/ui/page-header';
import { ROLE_INFO } from '../account/permission-catalog';
import { useAuth } from '../auth/use-auth';
import { AddMemberDialog } from './add-member-dialog';
import { MemberActionDialog, type MemberAction } from './member-action-dialogs';
import { useMembers } from './members-api';
import { TemporaryPasswordDialog, type TemporaryPasswordInfo } from './temp-password-dialog';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Members of the CURRENT organization (GET /api/v1/org/members).
 *
 *  - Managers (users:read) see the list.
 *  - Admins (users:manage) also get Add member and the row actions: change role, deactivate /
 *    reactivate, reset password (ADR-0032).
 *
 * The buttons are a convenience: the API checks every rule again (admin only, own organization
 * only, at least one active admin, not on yourself, no reset of a shared account).
 */
export function MembersPage() {
  const { session, can } = useAuth();
  const { data, error, isPending, isFetching, refetch } = useMembers();
  const [adding, setAdding] = useState(false);
  const [action, setAction] = useState<MemberAction | null>(null);
  const [password, setPassword] = useState<TemporaryPasswordInfo | null>(null);
  const canManage = can(Permission.USERS_MANAGE);
  const organizationCode = session?.organization.code ?? '';
  const myId = session?.user.id;

  // Name and email share one column, and the row actions sit in one "Manage" menu, so the
  // table fits next to the sidebar on a 1024 px laptop screen without spilling sideways.
  const columns: Column<Member>[] = [
    {
      header: 'Member',
      cell: (m) => (
        <span className="block min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-900">{m.displayName}</span>
            {m.userId === myId && (
              <span className="rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white uppercase">
                You
              </span>
            )}
          </span>
          <span className="block text-xs break-all text-slate-600">{m.email}</span>
        </span>
      ),
    },
    { header: 'Role', cell: (m) => ROLE_INFO[m.role].label },
    {
      header: 'Status',
      cell: (m) =>
        !m.isActive ? (
          <Badge>Inactive</Badge>
        ) : m.mustChangePassword ? (
          <Badge tone="amber">Pending first sign-in</Badge>
        ) : (
          <Badge tone="green">Active</Badge>
        ),
    },
    {
      header: 'Last sign-in',
      // Hidden on narrower screens: the least needed column (also in the audit log).
      className: 'hidden whitespace-nowrap xl:table-cell',
      cell: (m) => (
        <span className="text-slate-600">
          {m.lastLoginAt ? dateFormat.format(new Date(m.lastLoginAt)) : '—'}
        </span>
      ),
    },
  ];

  if (canManage) {
    columns.push({
      header: 'Actions',
      className: 'text-right whitespace-nowrap',
      cell: (m) =>
        m.userId === myId ? (
          <span className="text-xs text-slate-500">Use My account</span>
        ) : (
          <MemberMenu member={m} onAction={setAction} />
        ),
    });
  }

  return (
    <section className="space-y-6">
      <PageHeader
        title="Organization members"
        description={
          canManage
            ? `People who can sign in to ${session?.organization.name ?? 'your organization'}. Add members, change roles, reset passwords or deactivate access.`
            : `People who can sign in to ${session?.organization.name ?? 'your organization'}.`
        }
        actions={
          canManage && (
            <Button onClick={() => setAdding(true)}>
              <UserPlus aria-hidden /> Add member
            </Button>
          )
        }
      />

      {error ? (
        <ErrorPanel
          error={error}
          what="the members"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      ) : (
        <DataTable
          caption="Organization members"
          columns={columns}
          rows={data?.data}
          rowKey={(m) => m.userId}
          isLoading={isPending || isFetching}
          empty="No members yet."
        />
      )}

      {canManage && (
        <>
          <AddMemberDialog
            open={adding}
            onOpenChange={setAdding}
            organizationCode={organizationCode}
            onCreated={setPassword}
          />
          <MemberActionDialog
            action={action}
            organizationCode={organizationCode}
            onClose={() => setAction(null)}
            onPassword={setPassword}
          />
          <TemporaryPasswordDialog info={password} onClose={() => setPassword(null)} />
        </>
      )}
    </section>
  );
}

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-md px-2.5 py-2 text-sm text-slate-800 outline-none select-none data-[disabled]:text-slate-400 data-[highlighted]:bg-slate-100 [&_svg]:size-4 [&_svg]:shrink-0';

/**
 * Row actions for one member, in a Radix dropdown menu: keyboard support (arrows, Enter, Esc),
 * focus return and screen-reader roles come from Radix. Each item opens a confirm dialog.
 */
function MemberMenu({
  member: m,
  onAction,
}: {
  member: Member;
  onAction: (action: MemberAction) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="secondary" size="sm" aria-label={`Manage ${m.displayName}`}>
          Manage <ChevronDown aria-hidden />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-30 min-w-48 rounded-lg bg-white p-1 shadow-lg ring-1 ring-slate-900/10"
        >
          <DropdownMenu.Item
            className={menuItemClass}
            onSelect={() => onAction({ kind: 'role', member: m })}
          >
            <ShieldCheck aria-hidden /> Change role
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuItemClass}
            disabled={m.sharedAccount}
            onSelect={() => onAction({ kind: 'reset', member: m })}
          >
            <KeyRound aria-hidden /> Reset password
          </DropdownMenu.Item>
          {m.sharedAccount && (
            <p className="max-w-56 px-2.5 pb-2 text-xs text-slate-500">
              Also works for another organization: only they can change their password.
            </p>
          )}
          <DropdownMenu.Separator className="my-1 h-px bg-slate-100" />
          <DropdownMenu.Item
            className={menuItemClass}
            onSelect={() => onAction({ kind: m.isActive ? 'deactivate' : 'reactivate', member: m })}
          >
            <Power aria-hidden /> {m.isActive ? 'Deactivate' : 'Reactivate'}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
