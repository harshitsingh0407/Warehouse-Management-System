import { describe, expect, it } from 'vitest';
import { passwordProblem } from '@wms/shared';
import { generateTemporaryPassword, TEMPORARY_PASSWORD_PATTERN } from './temp-password.js';

describe('generateTemporaryPassword', () => {
  it('has the readable XXXX-XXXX-XXXX-XXXX format without look-alike characters', () => {
    for (let i = 0; i < 200; i++) {
      const p = generateTemporaryPassword();
      expect(p).toMatch(TEMPORARY_PASSWORD_PATTERN);
      expect(p).not.toMatch(/[01ILO]/);
    }
  });

  it('is different every time', () => {
    const seen = new Set(Array.from({ length: 1000 }, generateTemporaryPassword));
    expect(seen.size).toBe(1000);
  });

  it('passes the password policy itself', () => {
    expect(passwordProblem(generateTemporaryPassword())).toBeUndefined();
  });
});
