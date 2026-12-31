import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Boxes,
  Building2,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Database,
  Eye,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  ScrollText,
  ShieldCheck,
  Smartphone,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Permission, type Role } from '@wms/shared';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { PageHeader } from '../../components/ui/page-header';
import { cn } from '../../lib/utils';
import { CHANGE_PASSWORD_PATH } from '../auth/return-to';
import { useAuth } from '../auth/use-auth';
import { TASK_WORK } from '../tasks/task-routes';
import {
  ACCESS_LABEL,
  accessLevel,
  AREAS,
  PERMISSION_CATALOG,
  permissionsOf,
  ROLE_INFO,
  ROLE_ORDER,
  type AccessLevel,
  type AreaId,
} from './permission-catalog';

const AREA_ICON: Record<AreaId, LucideIcon> = {
  inbound: ArrowDownToLine,
  outbound: ArrowUpFromLine,
  inventory: Boxes,
  counts: ClipboardCheck,
  'master-data': Database,
  admin: Users,
};

const ACCESS_TONE: Record<AccessLevel, 'green' | 'blue' | 'neutral'> = {
  full: 'green',
  manage: 'blue',
  work: 'blue',
  view: 'neutral',
  none: 'neutral',
};

type Filter = 'all' | 'allowed' | 'not-allowed';

const passwordChangedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/**
 * My account: who I am, where I am signed in, and what my role lets me do.
 *
 * Everything comes from the session the app already holds (GET /auth/me at sign-in): no extra
 * API call. The permissions are explained in plain words, grouped by warehouse area, with an
 * access level per area (permission-catalog.ts). "Compare roles" previews what another role
 * would see — for a demo or an admin explaining roles — and never changes anyone's access:
 * that is decided by the API alone.
 */
export function AccountPage() {
  const { session, can, signOut } = useAuth();
  const navigate = useNavigate();
  const [previewRole, setPreviewRole] = useState<Role | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [showCodes, setShowCodes] = useState(false);
  if (!session) return null; // RequireAuth guarantees a session; this satisfies the types

  const myRole = session.role;
  const shownRole = previewRole ?? myRole;
  const previewing = previewRole !== null && previewRole !== myRole;
  const granted: ReadonlySet<Permission> = previewing
    ? permissionsOf(shownRole)
    : new Set(session.permissions);

  const total = PERMISSION_CATALOG.length;
  const heldCount = PERMISSION_CATALOG.filter((p) => granted.has(p.permission)).length;
  const areasWithAccess = AREAS.filter((a) => accessLevel(a.id, granted) !== 'none').length;
  const areasToChange = AREAS.filter((a) =>
    PERMISSION_CATALOG.some(
      (p) => p.area === a.id && p.kind !== 'view' && granted.has(p.permission),
    ),
  ).length;

  async function handleSignOut() {
    await signOut();
    void navigate('/login', { replace: true });
  }

  const initials = session.user.displayName
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <section className="space-y-6">
      <PageHeader
        title="My account"
        description="Your profile, your organization, and what your role lets you do."
      />

      <div className="grid gap-6 lg:grid-cols-3">
        {/* ── Profile ───────────────────────────────────────────── */}
        <section
          aria-labelledby="profile-heading"
          className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
        >
          <div className="h-16 bg-gradient-to-r from-blue-600 to-indigo-600" aria-hidden />
          <div className="-mt-9 px-5 pb-5">
            <span
              aria-hidden
              className="grid size-[4.5rem] place-items-center rounded-full bg-slate-900 text-2xl font-semibold text-white ring-4 ring-white"
            >
              {initials}
            </span>
            <h2 id="profile-heading" className="mt-3 text-lg font-semibold text-slate-900">
              {session.user.displayName}
            </h2>
            <p className="text-sm text-slate-600">{session.user.email}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge tone="blue">{ROLE_INFO[myRole].label}</Badge>
              <Badge tone="green">Signed in</Badge>
            </div>

            <dl className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-sm">
              <Detail icon={Mail} label="Email">
                <span className="truncate">{session.user.email}</span>
                <CopyButton value={session.user.email} what="email" />
              </Detail>
              <Detail icon={Building2} label="Organization">
                <span className="truncate">{session.organization.name}</span>
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                  {session.organization.code}
                </span>
              </Detail>
              <Detail icon={ShieldCheck} label="Role">
                {ROLE_INFO[myRole].label}
              </Detail>
              <Detail icon={Fingerprint} label="User ID">
                <span className="truncate font-mono text-xs text-slate-700">{session.user.id}</span>
                <CopyButton value={session.user.id} what="user ID" />
              </Detail>
            </dl>

            <Button
              variant="secondary"
              className="mt-5 w-full"
              onClick={() => void handleSignOut()}
            >
              <LogOut aria-hidden /> Sign out
            </Button>
          </div>

          {/* ── Security (ADR-0032) ───────────────────────────────── */}
          <div
            role="region"
            aria-labelledby="security-heading"
            className="border-t border-slate-100 px-5 py-4"
          >
            <h2
              id="security-heading"
              className="flex items-center gap-2 text-sm font-semibold text-slate-900"
            >
              <KeyRound className="size-4 text-slate-500" aria-hidden /> Security
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {session.passwordChangedAt
                ? `Password last changed ${passwordChangedFormat.format(new Date(session.passwordChangedAt))}.`
                : 'You have not changed your password in this app yet.'}
            </p>
            <Link
              to={CHANGE_PASSWORD_PATH}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 shadow-sm ring-1 ring-slate-300 ring-inset hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              Change password
            </Link>
          </div>
        </section>

        {/* ── Role + summary ────────────────────────────────────── */}
        <div className="space-y-6 lg:col-span-2">
          <section
            aria-labelledby="role-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 id="role-heading" className="text-base font-semibold text-slate-900">
                  Your role: {ROLE_INFO[myRole].label}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{ROLE_INFO[myRole].description}</p>
              </div>
            </div>

            <p className="mt-5 text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Compare roles
            </p>
            <div
              role="group"
              aria-label="Compare roles"
              className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {ROLE_ORDER.map((role) => {
                const selected = role === shownRole;
                const count = permissionsOf(role).size;
                return (
                  <button
                    key={role}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setPreviewRole(role === myRole ? null : role)}
                    className={cn(
                      'relative rounded-lg px-3 py-2.5 text-left ring-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600',
                      selected
                        ? 'bg-blue-50 ring-2 ring-blue-600'
                        : 'bg-white ring-slate-200 hover:bg-slate-50 hover:ring-slate-300',
                    )}
                  >
                    <span className="flex items-center justify-between gap-1">
                      <span className="text-sm font-semibold text-slate-900">
                        {ROLE_INFO[role].label}
                      </span>
                      {role === myRole && (
                        <span className="rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white uppercase">
                          You
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-600">
                      {count} of {total} permissions
                    </span>
                  </button>
                );
              })}
            </div>
            {previewing && (
              <div
                role="status"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset"
              >
                <span className="flex items-start gap-2">
                  <Eye className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    Previewing <strong>{ROLE_INFO[shownRole].label}</strong>:{' '}
                    {ROLE_INFO[shownRole].description} Your own access is unchanged.
                  </span>
                </span>
                <Button variant="secondary" size="sm" onClick={() => setPreviewRole(null)}>
                  Back to my access
                </Button>
              </div>
            )}
          </section>

          <div className="grid gap-4 sm:grid-cols-3">
            <Stat
              label="Permissions"
              value={`${heldCount} of ${total}`}
              percent={Math.round((heldCount / total) * 100)}
            />
            <Stat
              label="Areas you can open"
              value={`${areasWithAccess} of ${AREAS.length}`}
              percent={Math.round((areasWithAccess / AREAS.length) * 100)}
            />
            <Stat
              label="Areas you can change"
              value={`${areasToChange} of ${AREAS.length}`}
              percent={Math.round((areasToChange / AREAS.length) * 100)}
            />
          </div>

          <Shortcuts
            links={[
              TASK_WORK.some((p) => can(p)) && {
                to: '/ops',
                label: 'Operator view',
                icon: Smartphone,
              },
              can(Permission.USERS_READ) && {
                to: '/members',
                label: 'Organization members',
                icon: Users,
              },
              can(Permission.AUDIT_READ) && { to: '/audit', label: 'Audit log', icon: ScrollText },
              { to: '/status', label: 'System status', icon: Activity },
            ]}
          />
        </div>
      </div>

      {/* ── Permissions by area ─────────────────────────────────── */}
      <section aria-labelledby="permissions-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="permissions-heading" className="text-lg font-semibold text-slate-900">
              {previewing
                ? `What a ${ROLE_INFO[shownRole].label.toLowerCase()} can do`
                : 'What you can do'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Granted by the role. The server checks these on every request; screens only use them
              to show or hide buttons.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Show permissions"
              className="inline-flex rounded-lg bg-slate-100 p-1"
            >
              {(
                [
                  ['all', 'All'],
                  ['allowed', 'Allowed'],
                  ['not-allowed', 'Not allowed'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={cn(
                    'rounded-md px-3 py-1 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-blue-600',
                    filter === value
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={showCodes}
                onChange={(e) => setShowCodes(e.target.checked)}
                className="size-4 rounded border-slate-300 accent-blue-600"
              />
              Technical names
            </label>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {AREAS.map((area) => {
            const items = PERMISSION_CATALOG.filter((p) => p.area === area.id);
            const held = items.filter((p) => granted.has(p.permission)).length;
            const level = accessLevel(area.id, granted);
            const visible = items.filter((p) =>
              filter === 'all'
                ? true
                : filter === 'allowed'
                  ? granted.has(p.permission)
                  : !granted.has(p.permission),
            );
            const Icon = AREA_ICON[area.id];
            return (
              <section
                key={area.id}
                aria-labelledby={`area-${area.id}`}
                className={cn(
                  'flex flex-col rounded-xl border bg-white p-4 shadow-sm',
                  level === 'none' ? 'border-dashed border-slate-300' : 'border-slate-200',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-9 place-items-center rounded-lg',
                        level === 'none'
                          ? 'bg-slate-100 text-slate-500'
                          : 'bg-blue-50 text-blue-600',
                      )}
                    >
                      <Icon className="size-4.5" />
                    </span>
                    <div>
                      <h3 id={`area-${area.id}`} className="text-sm font-semibold text-slate-900">
                        {area.title}
                      </h3>
                      <p className="text-xs text-slate-600">{area.summary}</p>
                    </div>
                  </div>
                  <Badge tone={ACCESS_TONE[level]}>{ACCESS_LABEL[level]}</Badge>
                </div>

                <div className="mt-3 flex items-center gap-2">
                  <div
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                    aria-hidden
                  >
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        level === 'full' ? 'bg-emerald-500' : 'bg-blue-500',
                      )}
                      style={{ width: `${(held / items.length) * 100}%` }}
                    />
                  </div>
                  <span className="text-xs text-slate-600 tabular-nums">
                    {held} of {items.length}
                  </span>
                </div>

                <ul className="mt-3 space-y-2.5">
                  {visible.length === 0 && (
                    <li className="text-xs text-slate-500">
                      {filter === 'allowed'
                        ? 'Nothing allowed here.'
                        : 'Everything here is allowed.'}
                    </li>
                  )}
                  {visible.map((p) => {
                    const ok = granted.has(p.permission);
                    return (
                      <li key={p.permission} className="flex gap-2.5">
                        {ok ? (
                          <CheckCircle2
                            className="mt-0.5 size-4 shrink-0 text-emerald-600"
                            aria-hidden
                          />
                        ) : (
                          <Lock className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                        )}
                        <span className="min-w-0">
                          <span
                            className={cn(
                              'block text-sm font-medium',
                              ok ? 'text-slate-900' : 'text-slate-500',
                            )}
                          >
                            <span className="sr-only">{ok ? 'Allowed: ' : 'Not allowed: '}</span>
                            {p.label}
                          </span>
                          <span className="block text-xs text-slate-500">{p.description}</span>
                          {showCodes && (
                            <code className="mt-0.5 block font-mono text-[11px] text-slate-500">
                              {p.permission}
                            </code>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      </section>
    </section>
  );
}

function Detail({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  // A <dl> may only hold <dt>/<dd> pairs, optionally wrapped in one <div> each (axe checks
  // this: screen readers announce "Email: …" from the pairing). So the icon lives inside <dt>.
  return (
    <div>
      <dt className="flex items-center gap-3 text-xs text-slate-500">
        <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
        {label}
      </dt>
      <dd className="flex min-w-0 items-center gap-2 pl-7 font-medium text-slate-900">
        {children}
      </dd>
    </div>
  );
}

function CopyButton({ value, what }: { value: string; what: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`Copied your ${what}`);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copy is blocked in this browser: select the text instead.');
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={`Copy ${what}`}
      title={`Copy ${what}`}
      className="grid size-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
    >
      {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
    </button>
  );
}

function Stat({ label, value, percent }: { label: string; value: string; percent: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
        {value}
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <div className="h-full rounded-full bg-blue-500" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function Shortcuts({
  links,
}: {
  links: Array<false | { to: string; label: string; icon: LucideIcon }>;
}) {
  const shown = links.filter((l): l is { to: string; label: string; icon: LucideIcon } => !!l);
  return (
    <section
      aria-labelledby="shortcuts-heading"
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <h2 id="shortcuts-heading" className="text-sm font-semibold text-slate-900">
        Shortcuts
      </h2>
      <ul className="mt-3 flex flex-wrap gap-2">
        {shown.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Icon className="size-4 text-slate-500" aria-hidden />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
