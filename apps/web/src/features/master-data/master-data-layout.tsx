import { NavLink, Outlet } from 'react-router';
import { cn } from '../../lib/utils';

const TABS = [
  { to: 'warehouses', label: 'Warehouses' },
  { to: 'locations', label: 'Locations' },
  { to: 'items', label: 'Items' },
  { to: 'partners', label: 'Partners' },
  { to: 'labels', label: 'Labels' },
] as const;

/** Sub-navigation shared by the master-data pages (a nested layout route). */
export function MasterDataLayout() {
  return (
    <div>
      <nav
        aria-label="Master data"
        className="mb-6 flex gap-1 border-b border-slate-200 print:hidden"
      >
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            className={({ isActive }) =>
              cn(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
                isActive
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
