import { describe, expect, it } from 'vitest';
import { ChangePasswordRequestSchema, CreateMemberRequestSchema } from './auth.js';
import {
  checkPasswordRules,
  NewPasswordSchema,
  PASSWORD_MAX_LENGTH,
  passwordProblem,
} from './password-policy.js';

describe('password policy', () => {
  it('accepts a long passphrase with spaces', () => {
    expect(passwordProblem('four tired forklifts at dawn')).toBeUndefined();
    expect(NewPasswordSchema.safeParse('four tired forklifts at dawn').success).toBe(true);
  });

  it('accepts the generated temporary-password format', () => {
    expect(passwordProblem('K7QM-2XRP-9VHD-4TNC')).toBeUndefined();
  });

  it('requires at least 12 characters', () => {
    expect(passwordProblem('Short1!')).toMatch(/at least 12/);
  });

  it('caps the length so the hasher is not fed huge inputs', () => {
    expect(passwordProblem('a1b2c3d4'.repeat(20))).toMatch(new RegExp(`${PASSWORD_MAX_LENGTH}`));
  });

  it('rejects well-known passwords regardless of case', () => {
    expect(passwordProblem('Password1234')).toMatch(/too common/);
    expect(passwordProblem('QWERTY123456')).toMatch(/too common/);
  });

  it('rejects the same few characters repeated', () => {
    expect(passwordProblem('aaaaaaaaaaaaaaa')).toMatch(/different characters/);
    expect(passwordProblem('abababababab')).toMatch(/different characters/);
  });

  it('rejects passwords that contain the email name', () => {
    const email = 'Ravi.Kumar@blinkit.example';
    expect(passwordProblem('my-ravi.kumar-2026!', { email })).toMatch(/email name/);
    expect(passwordProblem('blue forklift river', { email })).toBeUndefined();
  });

  it('reports every rule for the live checklist', () => {
    const rules = checkPasswordRules('', { email: 'a@b.c' });
    expect(rules.map((r) => r.id)).toEqual([
      'length',
      'max-length',
      'variety',
      'not-common',
      'not-email',
    ]);
    expect(rules.find((r) => r.id === 'length')?.ok).toBe(false);
  });

  it('change-password needs the current password and a policy-compliant new one', () => {
    expect(
      ChangePasswordRequestSchema.safeParse({ currentPassword: '', newPassword: 'x' }).success,
    ).toBe(false);
    expect(
      ChangePasswordRequestSchema.safeParse({
        currentPassword: 'K7QM-2XRP-9VHD-4TNC',
        newPassword: 'four tired forklifts at dawn',
      }).success,
    ).toBe(true);
  });

  it('create-member normalises the email and refuses unknown roles', () => {
    const ok = CreateMemberRequestSchema.parse({
      email: '  Ravi@Blinkit.Example ',
      displayName: ' Ravi ',
      role: 'manager',
    });
    expect(ok).toEqual({ email: 'ravi@blinkit.example', displayName: 'Ravi', role: 'manager' });
    expect(
      CreateMemberRequestSchema.safeParse({ email: 'a@b.co', displayName: 'A', role: 'owner' })
        .success,
    ).toBe(false);
  });
});
