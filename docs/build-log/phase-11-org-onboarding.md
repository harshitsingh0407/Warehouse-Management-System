# Phase 11 — Organization onboarding and member management

> **Decision record:** [ADR-0032](../adr/0032-org-onboarding-temporary-passwords-and-member-management.md).
> **Concepts:** [handbook 05 §12](../handbook/05-auth-rbac.md).
> **Rule of the phase:** nobody chooses a password for someone else, and nobody keeps working
> on a password someone else has seen.

## 1. Goal

Before this phase, the only way to get users was `pnpm db:seed`, which creates the demo
organization `ACME`. A real client needs:

1. **Platform admin (us):** create the client's organization and its first admin. The password
   is generated and shown once; the admin must replace it at first sign-in.
2. **Client admin:** add their own people (admin, manager, operator, viewer). The password is
   again generated, shown once to the admin, and must be replaced at first sign-in.
3. **Guardrails** strong enough for a client demo:
   - one email per person;
   - a real password policy;
   - the API (not just the screen) enforces the first-sign-in change;
   - an organization can never be left without an admin;
   - everything is audited.

## 2. What changed

**Database** — migration `apps/api/drizzle/0008_user_onboarding.sql`

| Column / index                                              | Purpose                                            |
| ----------------------------------------------------------- | -------------------------------------------------- |
| `users.must_change_password` (default `false`)              | Set for temporary passwords, cleared by a change   |
| `users.password_changed_at`                                 | Shown on My account ("Password last changed …")    |
| `memberships.is_active` (default `true`)                    | Deactivate one organization's access, keep history |
| `memberships_active_admins_idx` (partial, `admin` ∧ active) | Fast last-admin check                              |

Existing rows get the defaults, so seeded accounts keep working unchanged.

**Shared** (`packages/shared/src/`)

| File                 | Change                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `password-policy.ts` | **New.** 12–128 characters, ≥ 4 distinct characters, blocklist, not the email name                                                 |
| `auth.ts`            | Change-password and member schemas; session gains `mustChangePassword`, `passwordChangedAt`                                        |
| `errors.ts`          | `PASSWORD_CHANGE_REQUIRED`, `WEAK_PASSWORD`, `WRONG_PASSWORD`, `EMAIL_TAKEN`, `LAST_ADMIN`, `CANNOT_CHANGE_SELF`, `SHARED_ACCOUNT` |
| `audit.ts`           | New audit area `org`                                                                                                               |

**API** (`apps/api/src/`)

| File                                                           | Change                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `modules/auth/temp-password.ts`                                | **New.** `XXXX-XXXX-XXXX-XXXX` from an unambiguous alphabet, `crypto.randomInt`     |
| `modules/auth/tokens.ts`                                       | Access token carries `pwc: true` only while a change is pending                     |
| `middleware/authenticate.ts`                                   | Refuses `pwc` tokens with 403 `PASSWORD_CHANGE_REQUIRED` unless the route allows it |
| `modules/auth/auth.service.ts`                                 | `changePassword`: verify, check policy, save, end all sessions, issue a new one     |
| `modules/auth/auth.routes.ts`                                  | `POST /auth/change-password` (rate-limited); `/auth/me` allows pending tokens       |
| `modules/org/org.provisioning.ts`                              | **New.** Shared "create user + membership with a temporary password" logic          |
| `modules/org/org.repository.ts`                                | Member queries, `lockActiveAdmins` (`FOR UPDATE`), role/active updates              |
| `modules/org/org.service.ts`                                   | **New.** Create, change role, deactivate, reactivate, reset password + guards       |
| `modules/org/org.routes.ts`                                    | **New.** `/org/members` routes, `users:read` / `users:manage`, `no-store`           |
| `modules/org/org.bootstrap.ts`                                 | **New.** CLI-side: create organization + admin; break-glass reset                   |
| `cli/org-create.ts`, `cli/org-reset-admin.ts`, `cli/cli-io.ts` | **New.** The two commands, flag parsing, one-time password box                      |
| `cli/run-cli.ts`                                               | Readable `✖` message for refused commands, exit code 1                              |
| `lib/logger.ts`                                                | Redacts `currentPassword`, `temporaryPassword`, `passwordHash`                      |
| `org.module.ts`                                                | **Deleted** (replaced by the files above)                                           |

**Web** (`apps/web/src/features/`)

| File                                                                                                               | Change                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `account/change-password-page.tsx`                                                                                 | **New.** Forced ("Set your new password") and voluntary modes, live rule list |
| `account/account-page.tsx`                                                                                         | Security card: last change + **Change password**                              |
| `auth/require-auth.tsx`, `app/root-layout.tsx`                                                                     | Pending change → only the change-password page, no sidebar                    |
| `org/members-page.tsx`                                                                                             | Rewritten: Add member, status badges, Manage menu                             |
| `org/add-member-dialog.tsx`, `org/temp-password-dialog.tsx`, `org/member-action-dialogs.tsx`, `org/members-api.ts` | **New.**                                                                      |

**Scripts:** `pnpm org:create`, `pnpm org:reset-admin` (root and `apps/api`), plus `:prod`
variants in `apps/api` that run the built `dist/` files.

## 3. Data flow walkthrough

### 3.1 Admin adds a member

```mermaid
sequenceDiagram
  participant B as Browser (admin)
  participant R as org.routes
  participant S as org.service
  participant DB as PostgreSQL
  B->>R: POST /api/v1/org/members {email, displayName, role}
  R->>R: authenticate (no pwc) · requirePermission(users:manage) · validate
  R->>S: createMember(claims, input)
  S->>S: generate temp password + argon2 hash (outside the transaction)
  S->>DB: BEGIN · SELECT active admins FOR UPDATE (actor must be one)
  S->>DB: INSERT users (must_change_password=true) · INSERT memberships
  S->>DB: INSERT audit_log org.member.created (no password) · COMMIT
  S-->>R: {member, temporaryPassword}
  R-->>B: 201 + Cache-Control: no-store
  B->>B: One-time dialog with Copy (never stored by the app)
```

### 3.2 First sign-in

```mermaid
sequenceDiagram
  participant B as Browser (new member)
  participant A as auth
  B->>A: POST /auth/login (temporary password)
  A-->>B: access token with pwc:true + refresh cookie
  B->>B: RequireAuth sees mustChangePassword → /account/password
  B->>A: GET /inventory/... (any other route)
  A-->>B: 403 PASSWORD_CHANGE_REQUIRED
  B->>A: POST /auth/change-password {currentPassword, newPassword}
  A->>A: verify · policy · save · revoke ALL refresh tokens · new family
  A-->>B: new session without pwc → app opens
```

## 4. Key concepts

- **Temporary credential.** A password someone else has seen. The holder must replace it before
  doing anything else, and the API enforces this (handbook 05 §12.2).
- **Claim-based enforcement.** The `pwc` claim lets every API instance refuse a pending token
  without a database read. It disappears with the next token, after the change.
- **Last-admin guard with row locks.** Two admins demoting each other at the same moment would
  both see "another admin exists". Locking the organization's active admin rows makes the second
  request wait and then see the truth (handbook 05 §12.6).
- **Membership vs account.** Deactivation turns off one organization's membership. The global
  user (one email, possibly several organizations) stays.
- **Break-glass.** An emergency path, used rarely and always audited, for when the normal path
  (another admin) is impossible.

## 5. Why this design & how it scales

| Choice                                   | Alternative                   | Why this one now                                                          |
| ---------------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| Generated temporary password, shown once | Email invite link             | No email service needed for a 1–2 client demo                             |
| Organization creation from the CLI only  | Super-admin web screen        | Smallest attack surface; we onboard clients ourselves                     |
| One global email per person              | Same email in several orgs    | Matches the existing unique index and single sign-in screen               |
| Refuse reset for shared accounts         | Let any of their admins reset | One client's admin must not take over a person's access to another client |

**At 1,000 clients:**

- invitations by email with single-use links;
- SSO/SCIM, so the client's identity provider creates and removes people;
- a platform-admin console with its own audited role;
- breached-password checks (k-anonymity API);
- the same `pwc` and last-admin mechanisms carry over unchanged.

See ADR-0032.

## 6. How to run & verify

```powershell
pnpm db:migrate
```

```powershell
pnpm org:create --code BLINKIT --name "Blinkit Raebareli" --admin-email admin@blinkit.example --admin-name "Riya Admin"
```

✅ A box with the temporary password; exit code 0. Then sign in on the web app with it:
**Set your new password** opens, then the empty organization.

Automated checks:

```powershell
pnpm check
```

✅ Format, lint, typecheck and all tests pass. The new integration suite
`apps/api/src/modules/org/org.int.test.ts` covers:

- creating members;
- duplicate email in any letter case and in any organization;
- RBAC for every role;
- forced change and change-password errors;
- the concurrent-demote race;
- cross-organization 404s;
- deactivate and reactivate;
- reset password;
- shared-account refusal;
- the two CLI functions, including all-or-nothing behaviour.

The UI steps are in `END_TO_END_WALKTHROUGH.md` §1.4.

## 7. Common mistakes & debugging

| Symptom                                                  | Cause → fix                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `column "must_change_password" does not exist`           | Migration 0008 not applied → `pnpm db:migrate`                                |
| "This email is already registered…"                      | The person exists (maybe in another organization) → use another email         |
| Every page answers 403 `PASSWORD_CHANGE_REQUIRED`        | Expected until the user sets their own password                               |
| Reset password button disabled                           | The person also belongs to another organization → reset there, or break-glass |
| "Your organization must keep at least one active admin." | Promote someone else to admin first                                           |
| Lost the temporary password                              | It is never stored → **Reset password** (or `pnpm org:reset-admin`)           |

## 8. Self-check questions

1. Why is the password hashed **before** the database transaction starts?
2. What stops a pending user from calling `/inventory/balances` directly with curl?
3. Two admins demote each other at the same instant. Walk through what the row lock does.
4. Why does a password change end **every** session, including the current one, and then issue a
   new one?
5. Why can't an admin of organization A reset the password of someone who also works for B?

## 9. What's next

- Phase 10b: Row-Level Security.
- Later: email invitations, SSO/SCIM, a platform-admin console (ADR-0032 "At 1,000 clients").
