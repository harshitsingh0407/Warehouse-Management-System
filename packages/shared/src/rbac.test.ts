import { describe, expect, it } from 'vitest';
import { LoginRequestSchema } from './auth.js';
import { Permission, Role, ROLE_PERMISSIONS, roleHasPermission } from './rbac.js';

describe('RBAC', () => {
  it('admin has every permission', () => {
    expect([...ROLE_PERMISSIONS.admin].sort()).toEqual(Object.values(Permission).sort());
  });

  it('roles are nested: viewer ⊂ operator ⊂ manager ⊂ admin', () => {
    const order = [Role.VIEWER, Role.OPERATOR, Role.MANAGER, Role.ADMIN];
    for (let i = 1; i < order.length; i++) {
      const lower = ROLE_PERMISSIONS[order[i - 1]!];
      const higher = ROLE_PERMISSIONS[order[i]!];
      expect(lower.every((p) => higher.includes(p))).toBe(true);
    }
  });

  it('only managers and admins approve counts and adjust stock', () => {
    expect(roleHasPermission('operator', Permission.COUNTS_APPROVE)).toBe(false);
    expect(roleHasPermission('operator', Permission.INVENTORY_ADJUST)).toBe(false);
    expect(roleHasPermission('manager', Permission.COUNTS_APPROVE)).toBe(true);
    expect(roleHasPermission('viewer', Permission.INBOUND_RECEIVE)).toBe(false);
  });

  it('operators move stock; only admins reconcile', () => {
    expect(roleHasPermission('operator', Permission.INVENTORY_MOVE)).toBe(true);
    expect(roleHasPermission('viewer', Permission.INVENTORY_MOVE)).toBe(false);
    expect(roleHasPermission('manager', Permission.INVENTORY_RECONCILE)).toBe(false);
    expect(roleHasPermission('admin', Permission.INVENTORY_RECONCILE)).toBe(true);
  });

  it('everyone reads inbound; operators receive; managers plan ASNs', () => {
    expect(roleHasPermission('viewer', Permission.INBOUND_READ)).toBe(true);
    expect(roleHasPermission('operator', Permission.INBOUND_RECEIVE)).toBe(true);
    expect(roleHasPermission('operator', Permission.INBOUND_MANAGE)).toBe(false);
    expect(roleHasPermission('manager', Permission.INBOUND_MANAGE)).toBe(true);
  });

  it('everyone reads outbound; operators pick and ship; managers plan orders', () => {
    expect(roleHasPermission('viewer', Permission.OUTBOUND_READ)).toBe(true);
    expect(roleHasPermission('viewer', Permission.OUTBOUND_FULFIL)).toBe(false);
    expect(roleHasPermission('operator', Permission.OUTBOUND_FULFIL)).toBe(true);
    expect(roleHasPermission('operator', Permission.OUTBOUND_MANAGE)).toBe(false);
    expect(roleHasPermission('manager', Permission.OUTBOUND_MANAGE)).toBe(true);
  });

  it('everyone reads counts; operators count; only managers approve', () => {
    expect(roleHasPermission('viewer', Permission.COUNTS_READ)).toBe(true);
    expect(roleHasPermission('viewer', Permission.COUNTS_PERFORM)).toBe(false);
    expect(roleHasPermission('operator', Permission.COUNTS_PERFORM)).toBe(true);
    expect(roleHasPermission('operator', Permission.COUNTS_APPROVE)).toBe(false);
    expect(roleHasPermission('manager', Permission.COUNTS_APPROVE)).toBe(true);
  });
});

describe('LoginRequestSchema', () => {
  it('normalises the email', () => {
    const parsed = LoginRequestSchema.parse({ email: '  Admin@Acme.Example.COM ', password: 'x' });
    expect(parsed.email).toBe('admin@acme.example.com');
  });

  it('rejects bad input with field paths', () => {
    const result = LoginRequestSchema.safeParse({
      email: 'nope',
      password: '',
      organizationCode: 'acme',
    });
    expect(result.success).toBe(false);
    const paths = result.error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['email', 'password', 'organizationCode']));
  });
});
