# 05 — Auth & RBAC: passwords, JWT, refresh rotation, permissions

> ✅ **Written in Phase 2.** Decisions: [ADR-0004](../adr/0004-auth-jwt-refresh-rotation.md)
> (tokens), [ADR-0006](../adr/0006-multi-tenancy-shared-schema.md) (tenancy),
> [ADR-0012](../adr/0012-rbac-roles-as-permission-bundles.md) (RBAC).

**What you will understand after this chapter:** how a password becomes a safe database value,
what a JWT is and why ours expires in 15 minutes, how the refresh cookie keeps you signed in
without exposing a long-lived secret to JavaScript, how a stolen token is detected, and how
"may this user do this?" is answered on every request.

---

## 1. Authentication vs authorization

| Question             | Name                   | Where in our code                             | Failure                   |
| -------------------- | ---------------------- | --------------------------------------------- | ------------------------- |
| **Who are you?**     | Authentication (authn) | `POST /auth/login`, `authenticate` middleware | 401                       |
| **What may you do?** | Authorization (authz)  | `requirePermission(...)` middleware           | 403                       |
| **Whose data?**      | Tenant scope           | `orgId` from the token → every repository     | (data simply isn't there) |

## 2. Password storage

We never store passwords, not even encrypted (encryption is reversible: whoever has the key
has every password). We store a **hash**: a one-way fingerprint. At login we hash what the
user typed and compare.

But plain fast hashes (SHA-256) are a trap: a GPU computes billions per second, so a leaked
table falls to dictionary attacks in hours. Password hashes must be **slow** and
**memory-hard**. We use **argon2id** (winner of the Password Hashing Competition, OWASP's first
choice) via [`@node-rs/argon2`](../../apps/api/src/modules/auth/password.ts):

```
$argon2id$v=19$m=19456,t=2,p=1$<random salt>$<hash>
 algorithm  ver  19 MiB, 2 passes, 1 lane  salt   result
```

- The **salt** is random per password, so two users with the same password get different
  hashes and precomputed "rainbow tables" are useless.
- Parameters live _inside_ the string: we can raise them later and old hashes still verify.
- `@node-rs/argon2` ships prebuilt native binaries (no install script, see
  [ADR-0011](../adr/0011-dependency-supply-chain-policy.md)) and hashes off the main thread, so
  one login doesn't freeze other requests.

**Login hardening in [`auth.service.ts`](../../apps/api/src/modules/auth/auth.service.ts):**

- One message for every failure: _"Invalid email or password."_ — never "no such user".
- **Timing equalisation:** for an unknown email we still verify against a dummy hash, so
  response time doesn't reveal which emails have accounts.
- Deactivated users get the same generic 401 (the audit log records the real reason).
- **Rate limit:** at most 10 _failed_ attempts per **IP + email** per 15 minutes
  ([`loginRateLimit`](../../apps/api/src/middleware/security.ts)). Keyed on both, so an attacker
  can't lock a victim out from elsewhere and one office IP doesn't block colleagues. IPv6
  addresses are grouped by network so rotating addresses doesn't bypass it.

## 3. JWT anatomy

A **JSON Web Token** is three base64url parts joined by dots: `header.payload.signature`.

```json
// header                 // payload (claims)
{ "alg": "HS256",         { "sub": "0190…user",   ← who (subject)
  "typ": "JWT" }            "org": "0190…org",    ← which tenant
                            "role": "manager",    ← role in that tenant
                            "sid": "0190…family", ← session id (refresh-token family)
                            "iss": "wms-api", "aud": "wms-web",
                            "iat": 1798390000, "exp": 1798390900 }  ← issued / expires (15 min)
```

The **signature** is an HMAC-SHA256 of header + payload with `JWT_ACCESS_SECRET`. Anyone can
_read_ a JWT (it's not encrypted — never put secrets in it), but nobody without the secret can
_change_ it: altering `"role":"viewer"` to `"admin"` breaks the signature.

Verification ([`tokens.ts`](../../apps/api/src/modules/auth/tokens.ts)) checks signature,
expiry, issuer, audience, and **pins the algorithm** to HS256 — the classic attack sends
`"alg":"none"` with no signature; a unit test proves we reject it.

**Why it scales:** verifying is pure CPU (microseconds), no database lookup. 1 or 100 API
instances, no shared session store.
**The catch:** a JWT can't be revoked before `exp`. That's why it lives only 15 minutes.

## 4. Our token design ([ADR-0004](../adr/0004-auth-jwt-refresh-rotation.md))

|                  | Access token                     | Refresh token                                          |
| ---------------- | -------------------------------- | ------------------------------------------------------ |
| What             | Signed JWT                       | 256 random bits (`base64url`)                          |
| Lifetime         | 15 min (`ACCESS_TOKEN_TTL`)      | 7 days, renewed on each use (`REFRESH_TOKEN_TTL_DAYS`) |
| Where in browser | **JS memory only**               | **httpOnly cookie** `wms_rt`                           |
| Sent how         | `Authorization: Bearer …` header | Automatically by the browser, only to `/api/v1/auth/*` |
| Stored on server | Nowhere                          | `refresh_tokens.token_hash` (SHA-256 of it)            |
| Revocable        | No (expires fast)                | Yes                                                    |

**Cookie attributes and the attack each one blocks**

| Attribute             | Blocks                                                                    |
| --------------------- | ------------------------------------------------------------------------- |
| `HttpOnly`            | XSS stealing it — `document.cookie` can't see it (verified in browser)    |
| `Secure` (production) | Sending it over plain HTTP where it could be sniffed                      |
| `SameSite=Strict`     | CSRF — another site can't make the browser send it                        |
| `Path=/api/v1/auth`   | It riding along on every other API call (less exposure, smaller requests) |

**Why the refresh hash is SHA-256, not argon2:** the input is 256 random bits — there's nothing
to guess, so slowness buys nothing, and a deterministic hash can be found with a unique index.

**Why not localStorage for the access token?** Any script on the page (an XSS bug, a
compromised npm package) can read localStorage, and it persists to disk. Memory dies with the
tab; a reload simply calls `/auth/refresh` (verified: zero keys in localStorage/sessionStorage).

## 5. Refresh rotation & reuse detection

Each sign-in creates a **family** (= session). Every refresh **replaces** the token: the old row
is marked `revoked_reason='rotated'`, a new row is inserted in the same family.

```mermaid
sequenceDiagram
  participant U as Real user's browser
  participant A as Attacker (stole token R1)
  participant API
  participant DB as refresh_tokens
  U->>API: POST /auth/login
  API->>DB: insert R1 (family F)
  API-->>U: access JWT + cookie R1
  U->>API: POST /auth/refresh (R1)
  API->>DB: FOR UPDATE R1 · mark rotated · insert R2
  API-->>U: new JWT + cookie R2
  A->>API: POST /auth/refresh (R1)  — already rotated!
  API->>DB: revoke every token of family F (reuse_detected) + audit row
  API-->>A: 401 SESSION_EXPIRED
  U->>API: POST /auth/refresh (R2)
  API-->>U: 401 — revoked too; user signs in again
```

Presenting a rotated token proves a copy exists. We can't tell who is legitimate, so the whole
session ends — a short annoyance for the user, a dead end for the attacker. Every refresh also
re-checks that the user is still active and still a member of the organization, so removing
someone's access takes effect within one access-token lifetime (≤ 15 min).

**Two subtleties this design needs**

1. **The rollback trap.** Revocation must survive the 401 that follows. See
   [chapter 03 §7](03-database.md#7-transactions--acid).
2. **Two tabs, one cookie.** All tabs share the cookie. If two tabs refreshed at the same
   instant with the same token, the second would look like theft and log everyone out.
   The web client takes a **Web Locks API** lock (`navigator.locks`) so tabs refresh one at a
   time, and within a tab refreshes are **single-flight** (concurrent callers share one
   request — verified: one `/auth/refresh` after a reload despite React StrictMode mounting twice).

## 6. The request lifecycle, end to end

```mermaid
sequenceDiagram
  participant B as Browser (React)
  participant P as Vite / Netlify proxy
  participant E as Express
  participant S as Service
  participant D as PostgreSQL
  B->>P: GET /api/v1/org/members  Authorization: Bearer JWT
  P->>E: same request (same origin → no CORS, cookie path-scoped)
  E->>E: requestId · helmet · rate limit
  E->>E: authenticate: verify JWT → res.locals.auth {userId, orgId, role, permissions}
  E->>E: requirePermission(users:read) → 403 if missing
  E->>S: listMembers(orgId from token)
  S->>D: SELECT … WHERE memberships.org_id = $1
  D-->>B: rows → JSON → validated by shared schema in the browser
  Note over B,E: Token expired? API answers 401 TOKEN_EXPIRED →<br/>client refreshes once → retries → user notices nothing
```

The distinct 401 codes drive the client: `TOKEN_EXPIRED` → silent refresh + retry;
`SESSION_EXPIRED` / `UNAUTHENTICATED` → back to `/login?returnTo=…&expired=1`.

## 7. Browser security summary

| Threat              | Defence in this codebase                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| XSS                 | React escapes output; helmet CSP; refresh token httpOnly; access token memory-only                 |
| CSRF                | `SameSite=Strict` cookie; state-changing calls need the Bearer header, which other sites can't add |
| Open redirect       | `safeReturnTo()` accepts only same-app paths (`//evil.com`, `/\evil.com` rejected, tested)         |
| Credential stuffing | Rate limit per IP+email; generic errors; timing equalisation                                       |
| Token in logs       | pino redaction + minimal serializers; verified the log contains no token/cookie/password           |
| Cached tokens       | `Cache-Control: no-store` on token responses                                                       |
| CORS abuse          | Allow-list only; same-origin proxy means CORS is rarely even exercised                             |

## 8. RBAC: roles → permissions ([ADR-0012](../adr/0012-rbac-roles-as-permission-bundles.md))

Code never checks roles; it checks **permissions** (`resource:action`). Roles are bundles,
defined once in [`packages/shared/src/rbac.ts`](../../packages/shared/src/rbac.ts):

| Permission           | admin | manager | operator | viewer |
| -------------------- | :---: | :-----: | :------: | :----: |
| `users:manage`       |  ✅   |         |          |        |
| `users:read`         |  ✅   |   ✅    |          |        |
| `master-data:manage` |  ✅   |   ✅    |          |        |
| `master-data:read`   |  ✅   |   ✅    |    ✅    |   ✅   |
| `inventory:read`     |  ✅   |   ✅    |    ✅    |   ✅   |
| `inventory:adjust`   |  ✅   |   ✅    |          |        |
| `inbound:receive`    |  ✅   |   ✅    |    ✅    |        |
| `outbound:fulfil`    |  ✅   |   ✅    |    ✅    |        |
| `counts:perform`     |  ✅   |   ✅    |    ✅    |        |
| `counts:approve`     |  ✅   |   ✅    |          |        |
| `audit:read`         |  ✅   |   ✅    |          |        |

On the server (the only real enforcement):

```ts
router.get('/members', requirePermission(Permission.USERS_READ), list);
```

In the browser (convenience only — hides what you can't use):

```tsx
{
  can(Permission.USERS_READ) && <NavLink to="/members">Members</NavLink>;
}
<RequirePermission permission={Permission.USERS_READ}>
  <MembersPage />
</RequirePermission>;
```

Same list on both sides because it's in `@wms/shared`. A role is **per organization**
(`memberships.role`): the same person can be admin at ACME and viewer at GLOBEX (tested).

## 9. Tenant scope

`orgId` comes **only** from the verified token. No endpoint accepts an org id in the URL or
body for scoping, so editing a request can't reach another tenant. Repositories take `orgId` as
a required argument ([`org.repository.ts`](../../apps/api/src/modules/org/org.repository.ts)).
An integration test signs in to GLOBEX and proves ACME's members are invisible.

Multiple organizations: if a user belongs to several, login answers **422
`ORGANIZATION_REQUIRED`** listing the codes, and the login form reveals an "Organization code"
field. Switching organization = signing in again (a new session with a new token).

## 10. Phase 10 security review: what was found and fixed

A reviewer read the whole API looking for ways one user could see or change what they shouldn't.
No high-severity issue. Every existing route was guarded, the cross-tenant test passed, input
limits were complete, and `pnpm audit --prod` found no known vulnerabilities. Three medium and
five low findings, each checked in the code and either fixed or accepted:

| #   | Finding                                                                                                                        | Fix                                                                                                                                             | Test                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| M1  | **Blind-count bypass.** A counter could open Stock or the Ledger and read the expected quantity of the bin they were counting. | Balances and ledger hide bins with an open count from anyone without `counts:approve` (`NOT EXISTS` an OPEN/IN_PROGRESS COUNT task on that bin) | `count.int.test.ts` "hides a bin being counted…"    |
| M2  | **Password spraying / CPU exhaustion.** Sign-in was limited per account only; each try costs an argon2 hash.                   | Second limit per IP (30 failures / 15 min); argon2 behind the concurrency gate (handbook 04 §18.3), 503 when full                               | `auth.int.test.ts` "rate-limits password spraying"  |
| M3  | **Idempotency replay across users.** User B sending user A's key and body got A's stored response.                             | The request hash includes the user id → 422 `IDEMPOTENCY_KEY_REUSED`                                                                            | `inventory.int.test.ts` "never replays one user's…" |
| L1  | Access tokens stay valid until expiry (≤15 min) after logout or a role change.                                                 | **Accepted** by design (ADR-0004: stateless tokens). `me()` now also rejects a deactivated organization                                         | —                                                   |
| L2  | Any receiver could void anyone's receipt line.                                                                                 | Only the person who received it, or someone with `inbound:manage`                                                                               | `inbound.int.test.ts` "lets only the receiver…"     |
| L3  | One operator could claim every open task (hoarding).                                                                           | At most 5 tasks in progress per person (`MAX_TASKS_IN_PROGRESS`)                                                                                | `count.int.test.ts` "caps how many tasks…"          |
| L4  | A huge number overflowed an `int` and returned 500.                                                                            | `22003` → 422 `NUMBER_OUT_OF_RANGE`. Moving sums to `bigint` is a scale item (handbook 11 §7)                                                   | `error-handler.test.ts`                             |
| L5  | Database errors in logs carried SQL parameters (emails, notes).                                                                | Error serializer redacts `params` (handbook 04 §18.4)                                                                                           | `logger.test.ts`                                    |

**Why not lock an account after N failed sign-ins?** Because then anyone who knows a colleague's
email can lock them out by typing a wrong password ten times: an easy denial of service. We limit
per IP + email (10) and per IP (30) instead. A distributed attack from many IPs is stopped at the
edge (a WAF / gateway) at scale, and MFA makes a guessed password useless (§11).

Other Phase 10 security changes: per-user rate limit after authentication, strict security
headers and CSP on the web app ([ADR-0028](../adr/0028-per-user-rate-limits-and-web-csp.md)),
CI jobs for secrets in files and history, a licence allow-list and `pnpm audit`.

**Accepted, documented:** one moderate advisory in `esbuild` reached only through `drizzle-kit`
(a dev tool for generating migrations; never in the production image).

## 11. At 1,000 clients

| Today                                                                 | At 1,000 clients                                                                                                  |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Email + password per user                                             | **SSO** (OIDC/SAML) per tenant via their identity provider (Entra ID, Okta); our token layer stays the same       |
| `org:create` CLI + admin adds members with a temporary password (§12) | **SCIM** provisioning from the customer's directory; email invite links + self-service password reset             |
| No MFA                                                                | **MFA** (TOTP / WebAuthn passkeys), enforceable per tenant                                                        |
| One HS256 secret                                                      | Asymmetric keys (EdDSA/RS256) with a `kid` header and **key rotation**; other services verify with the public key |
| Roles fixed in code                                                   | Per-tenant **custom roles** stored in the DB (the permission strings stay the same)                               |
| Rate limit in memory per instance                                     | Shared Redis store; per-tenant quotas                                                                             |
| Sessions visible only in the DB                                       | "Active sessions" screen with "sign out everywhere" (revoke families)                                             |
| Token table grows                                                     | Nightly cleanup of expired/revoked tokens; partition if huge                                                      |
| Role change applies at next refresh (≤15 min)                         | Optional short-TTL permission cache invalidated by events, for instant revocation                                 |

## 12. Onboarding organizations and members ([ADR-0032](../adr/0032-org-onboarding-temporary-passwords-and-member-management.md))

### 12.1 Who creates whom

```
Platform admin (you, on the server)
  pnpm org:create --code BLINKIT --name "Blinkit Raebareli" \
                  --admin-email admin@blinkit.example --admin-name "Ravi Admin"
     → organization + first admin, temporary password printed ONCE
        │  shared privately
        ▼
Organization admin (browser)                       New member (browser)
  Members → Add member (name, email, role)            signs in with the temporary password
     → temporary password shown ONCE  ── shared ──►   → "Set your new password" (forced)
                                                      → the app opens
```

A person's first password is always **generated by the server** (~79 bits, e.g.
`K7QM-2XRP-9VHD-4TNC`) and shown once. Only its argon2id hash is stored. Until the person sets
their own, their account is marked `must_change_password`.

### 12.2 How "must change password" is enforced

The access token of such a person carries `pwc: true`. `authenticate`
([`authenticate.ts`](../../apps/api/src/middleware/authenticate.ts)) answers **403
`PASSWORD_CHANGE_REQUIRED`** on every route except the three that accept it
(`allowPendingPasswordChange`): `GET /auth/me`, `POST /auth/change-password`, `POST /auth/logout`.
No database query is needed: the decision comes from the signed token.

The web app shows only the "Set your new password" page (and no sidebar) while
`session.mustChangePassword` is true.

### 12.3 Changing a password

`POST /auth/change-password { currentPassword, newPassword }`:

1. the current password is verified (argon2, through the same concurrency gate as login), with its
   own rate limit (10 failures per 15 minutes per user);
2. the policy is checked, including "not your email name" (needs to know the user);
3. one transaction: new hash, flag cleared, `password_changed_at` set, **every** refresh token of
   the user revoked (`password_changed`), a fresh session issued for this tab, audit row;
4. the response is a new session (body + cookie), exactly like login.

Why end every session? If someone else had a session (a shared temporary password, a forgotten
browser), a password change is when they must lose it.

### 12.4 Password policy

[`password-policy.ts`](../../packages/shared/src/password-policy.ts), shared by API and web:
12–128 characters; not a well-known password; not the same few characters repeated; must not
contain the email name. No "one upper-case, one symbol" rule: NIST SP 800-63B found that such
rules produce `Password1!`, while length and a blocklist actually resist guessing. Passphrases with
spaces are welcome.

### 12.5 Member management rules

| Rule                               | Where                                      | Error                            |
| ---------------------------------- | ------------------------------------------ | -------------------------------- |
| Only admins                        | route: `requirePermission(users:manage)`   | 403 `FORBIDDEN`                  |
| Caller is still an admin right now | service: locked admin list includes them   | 403 `FORBIDDEN`                  |
| Own organization only              | `orgId` from the token; `WHERE org_id`     | 404 `NOT_FOUND`                  |
| Email not registered anywhere      | SELECT + `users_email_lower_uq`            | 409 `EMAIL_TAKEN` (`body.email`) |
| At least one active admin remains  | `SELECT … FOR UPDATE` on admin memberships | 422 `LAST_ADMIN`                 |
| Not on yourself                    | service                                    | 422 `CANNOT_CHANGE_SELF`         |
| No reset of a shared account       | service (member of 2+ organizations)       | 422 `SHARED_ACCOUNT`             |

**Deactivation is per organization** (`memberships.is_active`). A deactivated member can't sign
in to that organization; their refresh tokens there are revoked at once, so access ends within one
access-token lifetime at most. Their name stays on history (audit log, ledger, tasks).

### 12.6 The last-admin race

Two admins, A and B. At the same moment A demotes B and B demotes A. Without locks, each request
counts "2 admins", both succeed, and the organization has none. With `SELECT … FOR UPDATE` on the
active-admin memberships (always in user-id order, so no deadlock), the second request waits for
the first, then finds its caller is no longer an admin → 403. Tested in `org.int.test.ts`.

### 12.7 Break-glass

`pnpm org:reset-admin --org BLINKIT --email admin@blinkit.example`: when an organization's only
admin forgot their password. Works only for an active admin of that organization, prints a new
temporary password once, ends their sessions, writes `org.admin.password_reset` to that
organization's audit log. It needs server access, like migrations.
