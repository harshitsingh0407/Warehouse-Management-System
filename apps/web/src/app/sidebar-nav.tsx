import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Boxes,
  ClipboardCheck,
  Database,
  LayoutDashboard,
  ListChecks,
  LogOut,
  ScanLine,
  ScrollText,
  Smartphone,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Link, NavLink, useNavigate } from 'react-router';
import { Permission } from '@wms/shared';
import { useAuth } from '../features/auth/use-auth';
import { TASK_WORK } from '../features/tasks/task-routes';
import { cn } from '../lib/utils';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  show: boolean;
}

/**
 * The sidebar's contents: grouped links, then who is signed in and "Sign out" at the bottom.
 * Shared by the fixed sidebar (wide screens) and the drawer (phones); see root-layout.tsx.
 *
 * The links, their words and who may see each one are exactly what the old top bar had
 * (permission checks unchanged); only the arrangement is new. Groups follow the warehouse's
 * own vocabulary: goods coming in and going out (Operations), what is on the shelves
 * (Inventory), and the set-up an admin looks after (Admin).
 */
export function SidebarNav() {
  const { session, can, signOut } = useAuth();
  const navigate = useNavigate();
  const masterData = can(Permission.MASTER_DATA_READ);

  async function handleSignOut() {
    await signOut();
    void navigate('/login', { replace: true });
  }

  const groups: { title: string; items: NavItem[] }[] = [
    {
      title: 'Overview',
      items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true, show: true }],
    },
    {
      title: 'Operations',
      items: [
        {
          to: '/inbound',
          label: 'Inbound',
          icon: ArrowDownToLine,
          show: masterData && can(Permission.INBOUND_READ),
        },
        {
          to: '/outbound',
          label: 'Outbound',
          icon: ArrowUpFromLine,
          show: masterData && can(Permission.OUTBOUND_READ),
        },
        {
          to: '/tasks',
          label: 'Tasks',
          icon: ListChecks,
          show:
            masterData &&
            (can(Permission.INBOUND_READ) ||
              can(Permission.OUTBOUND_READ) ||
              can(Permission.COUNTS_READ)),
        },
        { to: '/scan', label: 'Scan', icon: ScanLine, show: masterData },
        {
          to: '/ops',
          label: 'Operator view',
          icon: Smartphone,
          show: TASK_WORK.some((p) => can(p)),
        },
      ],
    },
    {
      title: 'Inventory',
      items: [
        {
          to: '/inventory',
          label: 'Inventory',
          icon: Boxes,
          show: masterData && can(Permission.INVENTORY_READ),
        },
        {
          to: '/counts',
          label: 'Counts',
          icon: ClipboardCheck,
          show: masterData && can(Permission.COUNTS_READ),
        },
      ],
    },
    {
      title: 'Admin',
      items: [
        { to: '/master-data', label: 'Master data', icon: Database, show: masterData },
        { to: '/members', label: 'Members', icon: Users, show: can(Permission.USERS_READ) },
        {
          to: '/audit',
          label: 'Audit log',
          icon: ScrollText,
          show: can(Permission.AUDIT_READ),
        },
        { to: '/status', label: 'Status', icon: Activity, show: true },
      ],
    },
  ];

  const initials = (session?.user.displayName ?? '?')
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 pt-2 pb-4">
        {groups.map((group) => {
          const visible = group.items.filter((i) => i.show);
          if (visible.length === 0) return null;
          return (
            <div key={group.title} className="mt-4 first:mt-0">
              {/* Group titles: slate-400 on slate-900 = 7:1, comfortably above WCAG AA. */}
              <p className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                {group.title}
              </p>
              <ul className="space-y-0.5">
                {visible.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end ?? false}
                      className={({ isActive }) =>
                        cn(
                          'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-400',
                          isActive
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'text-slate-300 hover:bg-white/5 hover:text-white',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <item.icon
                            aria-hidden
                            className={cn(
                              'size-4.5 shrink-0',
                              isActive ? 'text-white' : 'text-slate-400 group-hover:text-white',
                            )}
                          />
                          {item.label}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>

      {session && (
        <div className="shrink-0 border-t border-white/10 p-3">
          <div className="flex items-center gap-2">
            <Link
              to="/account"
              title="My account"
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-blue-400"
            >
              <span
                aria-hidden
                className="grid size-8 shrink-0 place-items-center rounded-full bg-slate-700 text-xs font-semibold text-white"
              >
                {initials}
              </span>
              <span className="min-w-0 text-xs leading-tight">
                <span className="block truncate text-sm font-medium text-white">
                  {session.user.displayName}
                </span>
                <span className="block truncate text-slate-400">
                  {session.organization.name} · {session.role}
                </span>
              </span>
            </Link>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-blue-400"
            >
              <LogOut className="size-4.5" aria-hidden />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
