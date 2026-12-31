/** "Set your new password" (forced after a temporary password) and "Change password". */
export const CHANGE_PASSWORD_PATH = '/account/password';

/**
 * Only same-app paths are accepted as a post-login destination. "//evil.com",
 * "/\\evil.com" or "https://evil.com" would turn our login page into an open redirect that
 * phishing links could abuse ("sign in here" → lands on an attacker's site).
 */
export function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/';
  }
  return value;
}

/**
 * Where to go after signing in. A page the user was sent away from (?returnTo=) wins; otherwise
 * operators land in the operator view (/ops, Phase 8) — the floor app is their main tool — and
 * everyone else on the home page. Operators can still open the full app from /ops.
 */
export function landingPath(returnTo: string | null, role: string | undefined): string {
  if (returnTo) return safeReturnTo(returnTo);
  return role === 'operator' ? '/ops' : '/';
}
