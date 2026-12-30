import { z } from 'zod';

/**
 * Role-based access control (RBAC), permission-based.
 *
 * Code never asks "is this user an admin?". It asks "does this user have permission X?".
 * Roles are just named bundles of permissions. That keeps checks stable when roles change:
 * adding a "Shift Lead" role later means one new entry in ROLE_PERMISSIONS, not a hunt for
 * every `if (role === 'admin')` in the codebase.
 *
 * This module is shared: the API enforces permissions (the only real security boundary) and
 * the web app uses the same list to hide buttons the user can't use (convenience only).
 */

export const Role = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  OPERATOR: 'operator',
  VIEWER: 'viewer',
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const RoleSchema = z.enum([Role.ADMIN, Role.MANAGER, Role.OPERATOR, Role.VIEWER]);

/** `resource:action`. New permissions are added here as each phase introduces features. */
export const Permission = {
  USERS_READ: 'users:read',
  USERS_MANAGE: 'users:manage',
  MASTER_DATA_READ: 'master-data:read',
  MASTER_DATA_MANAGE: 'master-data:manage',
  INVENTORY_READ: 'inventory:read',
  INVENTORY_ADJUST: 'inventory:adjust',
  /** Bin-to-bin moves: physical work, so operators have it (Phase 4). */
  INVENTORY_MOVE: 'inventory:move',
  /** Run the ledger-vs-balances check (admin only: it scans the whole tenant). */
  INVENTORY_RECONCILE: 'inventory:reconcile',
  /** See ASNs, receipts, discrepancy reports and tasks (Phase 5). */
  INBOUND_READ: 'inbound:read',
  /** Create, edit and cancel ASNs: planning work, so managers (Phase 5). */
  INBOUND_MANAGE: 'inbound:manage',
  /** Check in, receive, complete receiving and put away: dock work, so operators. */
  INBOUND_RECEIVE: 'inbound:receive',
  /** See sales orders, allocations, shipments and packing slips (Phase 6). */
  OUTBOUND_READ: 'outbound:read',
  /** Create, edit, allocate, release and cancel orders: planning work, so managers. */
  OUTBOUND_MANAGE: 'outbound:manage',
  /** Pick and ship: floor work, so operators. */
  OUTBOUND_FULFIL: 'outbound:fulfil',
  /** See cycle counts and their progress (Phase 7). Expected quantities need `counts:approve`. */
  COUNTS_READ: 'counts:read',
  /** Count bins (COUNT tasks): floor work, so operators. */
  COUNTS_PERFORM: 'counts:perform',
  /** Create counts, see expected quantities, recount, approve variances, cancel: managers. */
  COUNTS_APPROVE: 'counts:approve',
  AUDIT_READ: 'audit:read',
} as const;
export type Permission = (typeof Permission)[keyof typeof Permission];
export const PermissionSchema = z.enum(Object.values(Permission) as [Permission, ...Permission[]]);

const ALL = Object.values(Permission);
const READ_ONLY: Permission[] = [
  Permission.MASTER_DATA_READ,
  Permission.INVENTORY_READ,
  Permission.INBOUND_READ,
  Permission.OUTBOUND_READ,
  Permission.COUNTS_READ,
];
const OPERATOR: Permission[] = [
  ...READ_ONLY,
  Permission.INVENTORY_MOVE,
  Permission.INBOUND_RECEIVE,
  Permission.OUTBOUND_FULFIL,
  Permission.COUNTS_PERFORM,
];

/**
 * The single role → permission map.
 * - admin: everything, including user management.
 * - manager: runs the floor: approves counts, adjusts stock, manages master data, reads audit.
 * - operator: does the physical work (receive, pick/ship, count).
 * - viewer: read-only (e.g. a client logging in to see their stock).
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  admin: ALL,
  manager: [
    ...OPERATOR,
    Permission.USERS_READ,
    Permission.MASTER_DATA_MANAGE,
    Permission.INVENTORY_ADJUST,
    Permission.INBOUND_MANAGE,
    Permission.OUTBOUND_MANAGE,
    Permission.COUNTS_APPROVE,
    Permission.AUDIT_READ,
  ],
  operator: OPERATOR,
  viewer: READ_ONLY,
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
