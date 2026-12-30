import { describe, expect, it } from 'vitest';
import { Permission, ROLE_PERMISSIONS } from '@wms/shared';
import { accessLevel, AREAS, PERMISSION_CATALOG, permissionsOf } from './permission-catalog';

describe('permission catalog', () => {
  it('explains every permission exactly once', () => {
    const listed = PERMISSION_CATALOG.map((p) => p.permission).sort();
    expect(listed).toEqual([...Object.values(Permission)].sort());
  });

  it('puts every permission in a known area', () => {
    const areas = new Set(AREAS.map((a) => a.id));
    for (const p of PERMISSION_CATALOG) expect(areas.has(p.area)).toBe(true);
  });
});

describe('access level per area', () => {
  it('matches what each role is for', () => {
    expect(accessLevel('inbound', permissionsOf('viewer'))).toBe('view');
    expect(accessLevel('inbound', permissionsOf('operator'))).toBe('work');
    expect(accessLevel('inbound', permissionsOf('manager'))).toBe('full');
    expect(accessLevel('admin', permissionsOf('operator'))).toBe('none');
    expect(accessLevel('admin', permissionsOf('manager'))).toBe('view');
    expect(accessLevel('inventory', permissionsOf('manager'))).toBe('manage'); // no reconcile
  });

  it('gives admin full access everywhere', () => {
    const admin = new Set(ROLE_PERMISSIONS.admin);
    for (const area of AREAS) expect(accessLevel(area.id, admin)).toBe('full');
  });
});
