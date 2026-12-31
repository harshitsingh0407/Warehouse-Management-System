import { createBrowserRouter, Navigate } from 'react-router';
import { Permission } from '@wms/shared';
import { LoginPage } from '../features/auth/login-page';
import { RequireAuth, RequirePermission } from '../features/auth/require-auth';
import { StatusPage } from '../features/system/status-page';
import { TASK_READ, TASK_WORK } from '../features/tasks/task-routes';
import { NotFoundPage } from './not-found-page';
import { RootLayout } from './root-layout';
import { RouteError } from './route-error';

/**
 * Route table.
 *   /login, /status        public
 *   / (dashboard), /account, /members, …   behind <RequireAuth> (a "layout route" with no path: it wraps
 *                          every child route and redirects anonymous users to /login)
 *   /ops, /ops/tasks/:id   the operator view (Phase 8): its OWN shell (OpsLayout), not
 *                          RootLayout, so a phone shows no desktop navigation at all
 * `errorElement` is the error boundary: a crash in any page renders RouteError instead of a
 * blank screen.
 *
 * Feature pages are LAZY-loaded (`lazy: () => import(...)`): the browser downloads a page's
 * code only when the user first opens it, so the first load stays small as features grow.
 */
export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootLayout />,
    errorElement: <RouteError />,
    children: [
      { path: 'login', element: <LoginPage /> },
      { path: 'status', element: <StatusPage /> },
      {
        element: <RequireAuth />,
        children: [
          {
            // The dashboard (Phase 9). Lazy like every feature page: its chart code is only
            // downloaded by people who open it (operators go straight to /ops).
            index: true,
            lazy: async () => ({
              Component: (await import('../features/dashboard/dashboard-page')).DashboardPage,
            }),
          },
          {
            path: 'account',
            lazy: async () => ({
              Component: (await import('../features/account/account-page')).AccountPage,
            }),
          },
          {
            // Set your new password (forced after a temporary one) / Change password (ADR-0032).
            path: 'account/password',
            lazy: async () => ({
              Component: (await import('../features/account/change-password-page'))
                .ChangePasswordPage,
            }),
          },
          {
            path: 'members',
            lazy: async () => {
              const { MembersPage } = await import('../features/org/members-page');
              return {
                element: (
                  <RequirePermission permission={Permission.USERS_READ}>
                    <MembersPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            // Audit log (Phase 10): read-only, managers and admins.
            path: 'audit',
            lazy: async () => {
              const { AuditPage } = await import('../features/audit/audit-page');
              return {
                element: (
                  <RequirePermission permission={Permission.AUDIT_READ}>
                    <AuditPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'master-data',
            lazy: async () => {
              const { MasterDataLayout } =
                await import('../features/master-data/master-data-layout');
              return {
                element: (
                  <RequirePermission permission={Permission.MASTER_DATA_READ}>
                    <MasterDataLayout />
                  </RequirePermission>
                ),
              };
            },
            children: [
              { index: true, element: <Navigate to="locations" replace /> },
              {
                path: 'warehouses',
                lazy: async () => ({
                  Component: (await import('../features/master-data/warehouses-page'))
                    .WarehousesPage,
                }),
              },
              {
                path: 'locations',
                lazy: async () => ({
                  Component: (await import('../features/master-data/locations-page')).LocationsPage,
                }),
              },
              {
                path: 'items',
                lazy: async () => ({
                  Component: (await import('../features/master-data/items-page')).ItemsPage,
                }),
              },
              {
                path: 'partners',
                lazy: async () => ({
                  Component: (await import('../features/master-data/partners-page')).PartnersPage,
                }),
              },
              {
                path: 'labels',
                lazy: async () => ({
                  Component: (await import('../features/master-data/labels-page')).LabelsPage,
                }),
              },
            ],
          },
          {
            path: 'inventory',
            lazy: async () => {
              const { InventoryLayout } = await import('../features/inventory/inventory-layout');
              return {
                element: (
                  <RequirePermission permission={Permission.INVENTORY_READ}>
                    <InventoryLayout />
                  </RequirePermission>
                ),
              };
            },
            children: [
              { index: true, element: <Navigate to="stock" replace /> },
              {
                path: 'stock',
                lazy: async () => ({
                  Component: (await import('../features/inventory/stock-page')).StockPage,
                }),
              },
              {
                path: 'ledger',
                lazy: async () => ({
                  Component: (await import('../features/inventory/ledger-page')).LedgerPage,
                }),
              },
            ],
          },
          {
            path: 'inbound',
            lazy: async () => {
              const { AsnsPage } = await import('../features/inbound/asns-page');
              return {
                element: (
                  <RequirePermission permission={Permission.INBOUND_READ}>
                    <AsnsPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'inbound/:id',
            lazy: async () => {
              const { AsnDetailPage } = await import('../features/inbound/asn-detail-page');
              return {
                element: (
                  <RequirePermission permission={Permission.INBOUND_READ}>
                    <AsnDetailPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'outbound',
            lazy: async () => {
              const { OrdersPage } = await import('../features/outbound/orders-page');
              return {
                element: (
                  <RequirePermission permission={Permission.OUTBOUND_READ}>
                    <OrdersPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'outbound/:id',
            lazy: async () => {
              const { OrderDetailPage } = await import('../features/outbound/order-detail-page');
              return {
                element: (
                  <RequirePermission permission={Permission.OUTBOUND_READ}>
                    <OrderDetailPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'outbound/:id/packing-slip',
            lazy: async () => {
              const { PackingSlipPage } = await import('../features/outbound/packing-slip-page');
              return {
                element: (
                  <RequirePermission permission={Permission.OUTBOUND_READ}>
                    <PackingSlipPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'counts',
            lazy: async () => {
              const { CountsPage } = await import('../features/counts/counts-page');
              return {
                element: (
                  <RequirePermission permission={Permission.COUNTS_READ}>
                    <CountsPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'counts/:id',
            lazy: async () => {
              const { CountDetailPage } = await import('../features/counts/count-detail-page');
              return {
                element: (
                  <RequirePermission permission={Permission.COUNTS_READ}>
                    <CountDetailPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'tasks',
            lazy: async () => {
              const { TasksPage } = await import('../features/tasks/tasks-page');
              return {
                element: (
                  <RequirePermission permission={TASK_READ}>
                    <TasksPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'tasks/:id',
            lazy: async () => {
              const { TaskPage } = await import('../features/tasks/task-page');
              return {
                element: (
                  <RequirePermission permission={TASK_READ}>
                    <TaskPage />
                  </RequirePermission>
                ),
              };
            },
          },
          {
            path: 'scan',
            lazy: async () => {
              const { ScanPage } = await import('../features/scan/scan-page');
              return {
                element: (
                  <RequirePermission permission={Permission.MASTER_DATA_READ}>
                    <ScanPage />
                  </RequirePermission>
                ),
              };
            },
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/ops',
    errorElement: <RouteError />,
    element: <RequireAuth />,
    children: [
      {
        lazy: async () => {
          const { OpsLayout } = await import('../features/ops/ops-layout');
          return {
            element: (
              <RequirePermission permission={TASK_WORK}>
                <OpsLayout />
              </RequirePermission>
            ),
          };
        },
        children: [
          {
            index: true,
            lazy: async () => ({
              Component: (await import('../features/ops/ops-home-page')).OpsHomePage,
            }),
          },
          {
            path: 'tasks/:id',
            lazy: async () => ({
              Component: (await import('../features/ops/ops-task-page')).OpsTaskPage,
            }),
          },
        ],
      },
    ],
  },
]);
