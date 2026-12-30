# ADR-0004: Short-lived JWT access token + rotating refresh token cookie

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

Users log in from desktop browsers and phones on the warehouse floor. We need sessions that are
secure against token theft (XSS, leaked logs), work behind a stateless, horizontally scaled API,
and can be revoked.

## Options considered

1. **Server sessions (session id cookie + session table / Redis)** — simple and revocable, but
   every request hits the session store.
2. **Long-lived JWT in localStorage** — stateless, but any XSS steals a token valid for days, and
   it cannot be revoked.
3. **Short-lived access JWT in memory + rotating refresh token in an httpOnly cookie** — the
   access token (15 min) is verified without a DB call; the refresh token (7 days) is unreadable
   by JavaScript, stored only as a hash, and replaced on every use.

## Decision

Option 3, with **token-family reuse detection**: if a refresh token that was already rotated is
presented again, someone has a stolen copy, so the whole family is revoked and the user must log
in again. Passwords are hashed with **argon2id**.

## Consequences

- Good: XSS cannot read the refresh token; a leaked access token expires in minutes; logout and
  "revoke all sessions" work; the API stays stateless for 99% of requests.
- Trade-off: more moving parts (refresh endpoint, silent refresh in the SPA, rotation table).
- Same-origin proxy (ADR-0007) lets the cookie be `SameSite=Strict`, which also blocks CSRF.
- At 1,000 clients: enterprise customers will ask for SSO (OIDC/SAML). The token layer stays;
  the login step is delegated to their identity provider.
