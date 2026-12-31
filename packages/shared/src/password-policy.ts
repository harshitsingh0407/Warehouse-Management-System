import { z } from 'zod';

/**
 * Password policy for passwords people CHOOSE (change-password). One definition, used by the
 * API (the real check), and by the web form (the live checklist), so they can never disagree.
 *
 * The rules follow NIST SP 800-63B (current guidance), not the older "one upper-case letter,
 * one digit, one symbol" style:
 *  - LENGTH is what makes a password hard to guess, so we ask for at least 12 characters.
 *  - Composition rules make people write "Password1!", which is the first thing an attacker
 *    tries. Instead we reject known-common passwords and passwords built from the user's email.
 *  - A maximum length (128) protects the password hasher from huge inputs (a cheap DoS).
 * Spaces and any Unicode characters are allowed: a passphrase such as
 * "four tired forklifts at dawn" is a strong password.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Well-known passwords of 12+ characters, from public breach lists. Compared case-insensitively.
 * A short list is enough here: the length rule already removes most of the top breach lists.
 * At large scale, replace with a check against a breached-password service (k-anonymity API).
 */
const COMMON_PASSWORDS = new Set([
  '123456789012',
  '1234567890123',
  '12345678910',
  '1q2w3e4r5t6y',
  '1qaz2wsx3edc',
  'abc123456789',
  'abcdefghijkl',
  'administrator',
  'changeme1234',
  'iloveyou1234',
  'letmein12345',
  'password1234',
  'password12345',
  'password123!',
  'password@123',
  'passw0rd1234',
  'p@ssw0rd1234',
  'qwerty123456',
  'qwertyuiop12',
  'qwertyuiopas',
  'welcome12345',
  'welcome@1234',
  'warehouse123',
  'warehouse1234',
  'admin1234567',
  'admin@123456',
  'superman1234',
  'trustno11234',
  'football1234',
  'baseball1234',
  'monkey123456',
  'sunshine1234',
  'princess1234',
  'starwars1234',
  'computer1234',
  'internet1234',
  'qazwsxedcrfv',
  'zaq12wsxcde3',
  'asdfghjkl123',
  'zxcvbnm12345',
  'temppassword',
  'temporarypassword',
  'newpassword1',
  'newpassword123',
  'mypassword123',
  'secret123456',
  'default12345',
  'india1234567',
]);

export type PasswordRuleId = 'length' | 'max-length' | 'not-common' | 'not-email' | 'variety';

export interface PasswordRuleResult {
  id: PasswordRuleId;
  /** Text for the checklist on the change-password screen. */
  label: string;
  ok: boolean;
}

/** The part of the email before "@", lower-cased ("ravi.kumar" for "Ravi.Kumar@x.com"). */
function emailName(email: string | undefined): string | undefined {
  const local = email?.split('@')[0]?.trim().toLowerCase();
  return local && local.length >= 3 ? local : undefined;
}

/**
 * Check a candidate password against every rule. Returns one entry per rule, so the web app
 * can show a live checklist and the API can report exactly which rules failed.
 */
export function checkPasswordRules(
  password: string,
  context: { email?: string } = {},
): PasswordRuleResult[] {
  const lower = password.toLowerCase();
  const name = emailName(context.email);
  // "aaaaaaaaaaaa" or "abababababab": long, but trivial to guess.
  const distinct = new Set(password).size;
  return [
    {
      id: 'length',
      label: `At least ${PASSWORD_MIN_LENGTH} characters`,
      ok: password.length >= PASSWORD_MIN_LENGTH,
    },
    {
      id: 'max-length',
      label: `At most ${PASSWORD_MAX_LENGTH} characters`,
      ok: password.length <= PASSWORD_MAX_LENGTH,
    },
    {
      id: 'variety',
      label: 'Not the same few characters repeated',
      ok: password.length === 0 || distinct >= 4,
    },
    {
      id: 'not-common',
      label: 'Not a commonly used password',
      ok: password.length === 0 || !COMMON_PASSWORDS.has(lower),
    },
    {
      id: 'not-email',
      label: 'Does not contain your email name',
      ok: !name || !lower.includes(name),
    },
  ];
}

/** User-facing message for a failed rule (API error text and form error text). */
export const PASSWORD_RULE_MESSAGES: Record<PasswordRuleId, string> = {
  length: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  'max-length': `Use at most ${PASSWORD_MAX_LENGTH} characters.`,
  variety: 'Use more than a few different characters.',
  'not-common': 'This password is too common. Choose something less predictable.',
  'not-email': "Don't use your email name in your password.",
};

/** First failed rule's message, or undefined when the password passes every rule. */
export function passwordProblem(
  password: string,
  context: { email?: string } = {},
): string | undefined {
  const failed = checkPasswordRules(password, context).find((r) => !r.ok);
  return failed ? PASSWORD_RULE_MESSAGES[failed.id] : undefined;
}

/**
 * Shape-only schema for a new password (length bounds + context-free rules). The email rule
 * needs to know WHO is choosing the password, so the API applies it in the service, where the
 * user is known; the web form applies it with the signed-in user's email.
 */
export const NewPasswordSchema = z.string().superRefine((value, ctx) => {
  const problem = passwordProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});
