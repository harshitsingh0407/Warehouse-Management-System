import { Permission, Role, ROLE_PERMISSIONS } from '@wms/shared';

/**
 * Plain-language meaning of every permission, grouped by area of the warehouse, for the
 * My account page. Display only: the API enforces permissions; this file just explains them.
 *
 * `kind` ranks what a permission lets you do inside its area:
 *   view   — see the screens and numbers
 *   work   — do the physical floor work (receive, pick, count, move)
 *   manage — plan, change, approve or administer
 * The area's access level shown on the page is derived from the kinds you hold.
 *
 * A unit test (permission-catalog.test.ts) fails if a permission is added to @wms/shared
 * without an entry here, so the page can never silently hide one.
 */

export type PermissionKind = 'view' | 'work' | 'manage';
export type AreaId = 'inventory' | 'inbound' | 'outbound' | 'counts' | 'master-data' | 'admin';

export interface PermissionInfo {
  permission: Permission;
  area: AreaId;
  kind: PermissionKind;
  label: string;
  description: string;
}

export const AREAS: ReadonlyArray<{ id: AreaId; title: string; summary: string }> = [
  { id: 'inbound', title: 'Inbound', summary: 'Deliveries from suppliers (ASNs)' },
  { id: 'outbound', title: 'Outbound', summary: 'Customer orders, picking and shipping' },
  { id: 'inventory', title: 'Inventory', summary: 'Stock in bins and its history' },
  { id: 'counts', title: 'Cycle counts', summary: 'Checking that bins hold what the system says' },
  { id: 'master-data', title: 'Master data', summary: 'Warehouses, bins, items, partners, labels' },
  { id: 'admin', title: 'People & audit', summary: 'Organization members and the audit trail' },
];

export const PERMISSION_CATALOG: readonly PermissionInfo[] = [
  // Inbound
  {
    permission: Permission.INBOUND_READ,
    area: 'inbound',
    kind: 'view',
    label: 'See deliveries',
    description: 'ASNs, receipts, discrepancy reports and putaway tasks.',
  },
  {
    permission: Permission.INBOUND_RECEIVE,
    area: 'inbound',
    kind: 'work',
    label: 'Receive and put away',
    description: 'Check trucks in, count goods received, put them away in bins.',
  },
  {
    permission: Permission.INBOUND_MANAGE,
    area: 'inbound',
    kind: 'manage',
    label: 'Plan deliveries',
    description: 'Create, edit and cancel ASNs.',
  },
  // Outbound
  {
    permission: Permission.OUTBOUND_READ,
    area: 'outbound',
    kind: 'view',
    label: 'See orders',
    description: 'Sales orders, reservations, shipments and packing slips.',
  },
  {
    permission: Permission.OUTBOUND_FULFIL,
    area: 'outbound',
    kind: 'work',
    label: 'Pick and ship',
    description: 'Pick reserved stock and confirm shipments.',
  },
  {
    permission: Permission.OUTBOUND_MANAGE,
    area: 'outbound',
    kind: 'manage',
    label: 'Plan orders',
    description: 'Create and edit orders, reserve stock, release to picking, cancel.',
  },
  // Inventory
  {
    permission: Permission.INVENTORY_READ,
    area: 'inventory',
    kind: 'view',
    label: 'See stock',
    description: 'What is in every bin and the full movement history (ledger).',
  },
  {
    permission: Permission.INVENTORY_MOVE,
    area: 'inventory',
    kind: 'work',
    label: 'Move stock',
    description: 'Move goods from one bin to another.',
  },
  {
    permission: Permission.INVENTORY_ADJUST,
    area: 'inventory',
    kind: 'manage',
    label: 'Adjust stock',
    description: 'Correct quantities up or down, with a reason.',
  },
  {
    permission: Permission.INVENTORY_RECONCILE,
    area: 'inventory',
    kind: 'manage',
    label: 'Run integrity check',
    description: 'Compare the ledger with stock balances across the organization.',
  },
  // Cycle counts
  {
    permission: Permission.COUNTS_READ,
    area: 'counts',
    kind: 'view',
    label: 'See counts',
    description: 'Cycle counts and their progress.',
  },
  {
    permission: Permission.COUNTS_PERFORM,
    area: 'counts',
    kind: 'work',
    label: 'Count bins',
    description: 'Do blind counts on the floor.',
  },
  {
    permission: Permission.COUNTS_APPROVE,
    area: 'counts',
    kind: 'manage',
    label: 'Run and approve counts',
    description: 'Start counts, see expected quantities, ask for recounts, approve differences.',
  },
  // Master data
  {
    permission: Permission.MASTER_DATA_READ,
    area: 'master-data',
    kind: 'view',
    label: 'See master data',
    description: 'Warehouses, bins, items, suppliers and customers; print labels.',
  },
  {
    permission: Permission.MASTER_DATA_MANAGE,
    area: 'master-data',
    kind: 'manage',
    label: 'Edit master data',
    description: 'Create, edit, deactivate and import records from CSV.',
  },
  // People & audit
  {
    permission: Permission.USERS_READ,
    area: 'admin',
    kind: 'view',
    label: 'See members',
    description: 'Who belongs to the organization and their roles.',
  },
  {
    permission: Permission.USERS_MANAGE,
    area: 'admin',
    kind: 'manage',
    label: 'Manage members',
    description: 'Invite people, change roles, deactivate accounts.',
  },
  {
    permission: Permission.AUDIT_READ,
    area: 'admin',
    kind: 'view',
    label: 'Read the audit log',
    description: 'Who did what and when, including sign-ins.',
  },
];

export const ROLE_INFO: Readonly<Record<Role, { label: string; description: string }>> = {
  viewer: {
    label: 'Viewer',
    description: 'Read-only: sees stock, deliveries, orders and counts without changing anything.',
  },
  operator: {
    label: 'Operator',
    description: 'Does the physical work: receives, puts away, picks, ships, moves and counts.',
  },
  manager: {
    label: 'Manager',
    description:
      'Runs the floor: plans deliveries and orders, adjusts stock, approves counts, reads the audit log.',
  },
  admin: {
    label: 'Admin',
    description: 'Everything, including managing members and checking stock integrity.',
  },
};

/** Least to most access: the order the role ladder is drawn in. */
export const ROLE_ORDER: readonly Role[] = [Role.VIEWER, Role.OPERATOR, Role.MANAGER, Role.ADMIN];

export type AccessLevel = 'none' | 'view' | 'work' | 'manage' | 'full';

export const ACCESS_LABEL: Readonly<Record<AccessLevel, string>> = {
  none: 'No access',
  view: 'View only',
  work: 'Hands-on',
  manage: 'Can manage',
  full: 'Full access',
};

/** One area's access: everything granted → full; otherwise the highest kind held. */
export function accessLevel(area: AreaId, granted: ReadonlySet<Permission>): AccessLevel {
  const inArea = PERMISSION_CATALOG.filter((p) => p.area === area);
  const held = inArea.filter((p) => granted.has(p.permission));
  if (held.length === 0) return 'none';
  if (held.length === inArea.length) return 'full';
  if (held.some((p) => p.kind === 'manage')) return 'manage';
  if (held.some((p) => p.kind === 'work')) return 'work';
  return 'view';
}

export function permissionsOf(role: Role): ReadonlySet<Permission> {
  return new Set(ROLE_PERMISSIONS[role]);
}
