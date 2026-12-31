import { Menu, Warehouse, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { ConnectionBanner } from '../components/connection-banner';
import { useAuth } from '../features/auth/use-auth';
import { MAIN_ID } from '../lib/page-title';
import { SidebarNav } from './sidebar-nav';
import { RouteFocusAndTitle, SkipLink } from './route-a11y';

/** The product mark: a warehouse icon on a blue tile + "WMS". */
function Brand({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      to="/"
      onClick={onNavigate}
      className="flex items-center gap-2.5 rounded-md text-lg font-semibold tracking-tight text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
    >
      <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-blue-600">
        <Warehouse className="size-4.5" />
      </span>
      WMS
    </Link>
  );
}

/**
 * Shell shared by every desktop page (UI refresh, ADR-0031).
 *
 *   wide screens (≥ 1024 px):  fixed dark sidebar on the left · the page on the right
 *   phones and tablets:        a slim top bar with ☰ that opens the same sidebar as a drawer
 *   signed out (sign-in page): no sidebar at all, just the page
 *
 * Why a sidebar: the app has a dozen sections. In a top bar they wrapped onto two lines and ran
 * off a phone screen; a vertical list has room for all of them, in labelled groups, with icons.
 * Only ONE <nav aria-label="Main"> is ever on screen (the drawer exists only while open), so
 * "the Main navigation" means one thing to screen readers and to the E2E tests.
 */
export function RootLayout() {
  const { session } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  const [menuPath, setMenuPath] = useState(pathname);
  // Close the drawer whenever the page changes (a link was followed, or Back was pressed).
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  // The two shells get different `key`s so React mounts a FRESH RouteFocusAndTitle when the
  // session arrives. Without it, React would reuse the signed-out one (same position, same
  // type) and keep watching the old, removed <main>: the tab title would stay "WMS".
  // A person who must still replace a temporary password (ADR-0032) also gets the plain shell:
  // no navigation to pages they can't open yet, just the "Set your new password" form.
  if (!session || session.mustChangePassword) {
    return (
      <div key="signed-out" className="min-h-screen bg-slate-50">
        <SkipLink />
        <RouteFocusAndTitle />
        <div className="flex justify-end px-4 py-3 print:hidden">
          <NavLink
            to="/status"
            className="rounded px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
          >
            Status
          </NavLink>
        </div>
        <ConnectionBanner />
        <main
          id={MAIN_ID}
          tabIndex={-1}
          className="mx-auto max-w-6xl px-4 pt-4 pb-12 outline-none print:max-w-none print:p-0"
        >
          <Outlet />
        </main>
      </div>
    );
  }

  return (
    <div key="signed-in" className="min-h-screen bg-slate-50">
      <SkipLink />
      <RouteFocusAndTitle />

      {/* Wide screens: the sidebar is always there. */}
      <div className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col bg-slate-900 lg:flex print:hidden">
        <div className="flex h-16 shrink-0 items-center px-5">
          <Brand />
        </div>
        <SidebarNav />
      </div>

      {/* Phones and tablets: a top bar with a menu button. */}
      <div className="sticky top-0 z-30 flex h-14 items-center gap-3 bg-slate-900 px-3 lg:hidden print:hidden">
        <DialogPrimitive.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogPrimitive.Trigger
            className="grid size-10 place-items-center rounded-md text-slate-200 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-blue-400"
            aria-label="Open menu"
          >
            <Menu className="size-5" />
          </DialogPrimitive.Trigger>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden" />
            <DialogPrimitive.Content
              aria-describedby={undefined}
              className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-slate-900 shadow-xl focus:outline-none lg:hidden"
            >
              <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
              <div className="flex h-14 shrink-0 items-center justify-between px-4">
                <Brand onNavigate={() => setMenuOpen(false)} />
                <DialogPrimitive.Close
                  className="grid size-10 place-items-center rounded-md text-slate-200 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-blue-400"
                  aria-label="Close menu"
                >
                  <X className="size-5" />
                </DialogPrimitive.Close>
              </div>
              <SidebarNav />
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
        <Brand />
      </div>

      <div className="lg:pl-60">
        <ConnectionBanner />
        <main
          id={MAIN_ID}
          tabIndex={-1}
          className="mx-auto max-w-7xl px-4 py-6 outline-none sm:px-6 lg:px-8 lg:py-8 print:max-w-none print:p-0"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
