import { NavLink, Outlet } from 'react-router';
import { cn } from '../../lib/utils';

const TABS = [
  { to: 'stock', label: 'Stock' },
  { to: 'ledger', label: 'Ledger' },
] as const;

/** Sub-navigation for the inventory pages (nested layout route, like master data). */
export function InventoryLayout() {
  return (
    <div>
      <nav aria-label="Inventory" className="mb-6 flex gap-1 border-b border-slate-200">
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
