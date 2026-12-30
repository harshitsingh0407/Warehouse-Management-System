import { describe, expect, it } from 'vitest';
import { landingPath } from './return-to';

describe('landingPath (where sign-in leads)', () => {
  it('sends operators to the operator view and everyone else home', () => {
    expect(landingPath(null, 'operator')).toBe('/ops');
    expect(landingPath(null, 'manager')).toBe('/');
    expect(landingPath(null, 'viewer')).toBe('/');
    expect(landingPath(null, undefined)).toBe('/');
  });

  it('lets a remembered page win, for operators too', () => {
    expect(landingPath('/inventory/stock', 'operator')).toBe('/inventory/stock');
  });

  it('still refuses open redirects', () => {
    expect(landingPath('//evil.example', 'operator')).toBe('/');
  });
});
