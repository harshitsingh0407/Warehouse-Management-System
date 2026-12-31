# ADR-0032: Organization onboarding, temporary passwords and member management

- **Status:** Accepted
- **Date:** 2026-12-31
- **Builds on:** [ADR-0004](0004-auth-jwt-refresh-rotation.md) (tokens, refresh rotation),
  [ADR-0006](0006-multi-tenancy-shared-schema.md) (tenant = organization, `org_id` everywhere),
  [ADR-0012](0012-rbac-roles-as-permission-bundles.md) (roles as permission bundles)

## Context

Until now, organizations and people existed only through the demo seed (`pnpm db:seed`: the ACME
organization and four users). Onboarding a second client meant hand-written SQL. The
`users:manage` permission existed, but nothing used it; the Members page was read-only.

What was asked for:

1. **Platform admin** (us) creates a new organization and its first admin from the command line,
   with an auto-generated password shown once. The admin must change it after signing in.
2. **Each organization's admin** adds their own people (manager, operator, viewer, admin), gets a
   generated password to share, and that person changes it at first sign-in.
3. Guardrails: duplicate emails refused with clear messages, a strong-password policy, strict
   backend RBAC, and an organization can never lose its last admin.

Two things in the existing model mattered:

- **Users are global** (one email = one login across organizations); memberships hold the role.
  `users.is_active` therefore switches a person off in **every** organization at once.
- **The access token carries the role** and is checked without a database query (ADR-0004); a
  change reaches the person at their next token refresh (≤ 15 minutes).

## Options considered

**How the first password reaches a new person**

1. **Email invite link** (single-use token, expires) — the best experience, but needs an email
   service, a mail domain, bounce handling. Not available for the demo.
2. **Admin types a password for them** — the admin then knows the person's password, and it
   tends to be weak and reused ("Welcome@123").
3. **Server generates a strong temporary password, shown once; the person must replace it at
   first sign-in.** ✅ No email infrastructure, the shared secret is short-lived, and the person
   ends up with a password only they know.

**How "must change the password" is enforced**

1. **Web app only** (redirect to the form) — anyone calling the API directly could ignore it.
2. **API refuses everything else** until the password is changed. ✅ A `pwc: true` claim in the
   access token lets `authenticate` decide with no database query; only `GET /auth/me`,
   `POST /auth/change-password` and `POST /auth/logout` accept such a token.

**Deactivation**

1. Flip `users.is_active` — would lock the person out of other organizations too.
2. **`memberships.is_active`** (new column): per organization. ✅ The admin of ACME can only
   affect access to ACME. `users.is_active` stays a platform-level switch.

**An email that already has an account**

1. Silently add a membership for the existing account — supports consultants who work for
   several clients, but lets an organization admin attach someone else's account to their
   organization, and reveals that the account exists.
2. **Refuse with `EMAIL_TAKEN`** ("This email is already registered. Use a different email.")
   ✅ Matches the requirement; multi-organization accounts can still be arranged by the platform
   admin. Emails are compared case-insensitively, as at login.

**Who may create organizations**

1. A "super-admin" screen — needs a new platform-level role above organization admins, its own
   guards, and its own attack surface.
2. **CLI only** (`pnpm org:create`), like migrations. ✅ Needs server access, so it can't be
   reached from the internet.

## Decision

**Schema** (migration `0008_user_onboarding.sql`, only additions with defaults; existing rows
unchanged):

| Table         | Column / index                                                            | Purpose                         |
| ------------- | ------------------------------------------------------------------------- | ------------------------------- |
| `users`       | `must_change_password boolean NOT NULL DEFAULT false`                     | still on a temporary password   |
| `users`       | `password_changed_at timestamptz NULL`                                    | shown on My account; audit      |
| `memberships` | `is_active boolean NOT NULL DEFAULT true`                                 | per-organization deactivation   |
| `memberships` | `memberships_active_admins_idx (org_id) WHERE role='admin' AND is_active` | fast, lockable last-admin check |

**Temporary passwords** (`modules/auth/temp-password.ts`): 16 characters from a 31-character
alphabet without look-alikes (`K7QM-2XRP-9VHD-4TNC`), ~79 bits, drawn with `crypto.randomInt`.
Hashed with argon2id like every password; the plain text is returned once and never stored,
logged (redact paths) or audited. Responses that carry one are `Cache-Control: no-store`.

**Password policy** (`packages/shared/src/password-policy.ts`, used by API and web): 12–128
characters, not a known-common password, not the same few characters repeated, not containing
the email name. No forced symbols or upper-case (NIST SP 800-63B).

**Endpoints**

| Method + path                              | Guard (route)          | Notes                                                                                                             |
| ------------------------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `POST /auth/change-password`               | signed in (pending ok) | current password required; own rate limit (10 failures / 15 min / user); ends **all** sessions, returns a new one |
| `GET /org/members`                         | `users:read`           | adds `mustChangePassword`, `sharedAccount`                                                                        |
| `POST /org/members`                        | `users:manage`         | 201 `{ member, temporaryPassword }`                                                                               |
| `PATCH /org/members/:userId`               | `users:manage`         | `{ role }`                                                                                                        |
| `POST /org/members/:userId/deactivate`     | `users:manage`         | ends their sessions in this organization                                                                          |
| `POST /org/members/:userId/reactivate`     | `users:manage`         |                                                                                                                   |
| `POST /org/members/:userId/reset-password` | `users:manage`         | `{ member, temporaryPassword }`; ends all their sessions                                                          |

**Rules the service enforces** (beyond the route guard):

- **Own organization only:** `orgId` comes from the token; a user who isn't a member is **404**.
- **Caller is still an admin right now:** every change first locks the organization's active
  admin memberships (`SELECT … FOR UPDATE`, fixed order) and checks the caller is among them.
  A token issued before the caller was demoted can't be used to manage people.
- **Last admin:** a role change or deactivation that would leave zero active admins → `422
LAST_ADMIN`. The lock makes two admins demoting each other at once run one after the other.
- **Not on yourself:** no own role change, deactivation or reset here (`422 CANNOT_CHANGE_SELF`).
- **Shared accounts:** no reset for someone who also belongs to another organization (`422
SHARED_ACCOUNT`); their one password opens that organization too.

**CLI** (`apps/api/src/cli/`): `pnpm org:create --code --name --admin-email --admin-name` (one
transaction: organization + admin + membership + `org.created` audit) and the break-glass
`pnpm org:reset-admin --org --email` (active admin of that organization only;
`org.admin.password_reset` audit). Passwords are printed to the terminal directly, never via the
logger. There is no `--password` flag (shell history).

**Audit actions:** `org.created`, `org.admin.password_reset`, `org.member.created`,
`org.member.role_changed`, `org.member.deactivated`, `org.member.reactivated`,
`org.member.password_reset`, `auth.password.changed`, `auth.password.change_failed`. New audit
filter area: "Organization & members" (`org`).

## Consequences

- ✅ A new client is onboarded with one command; from then on their admin runs their own team.
- ✅ No shared password survives the first sign-in; changing or resetting a password ends every
  old session.
- ✅ Every rule is enforced by the API; the screens only explain and hide buttons.
- ⚠️ A role change reaches the person at their next refresh (≤ 15 minutes), as before. A
  deactivation is effectively immediate (their refresh tokens in that organization are revoked;
  an access token already issued lives at most 15 minutes).
- ⚠️ The admin must deliver the temporary password themselves (chat, phone, in person). This is
  the weakest link and is called out in the dialog and the CLI box.
- ⚠️ No "Forgot password?" for users: they ask their admin; an admin who is the only one asks
  the platform admin (`org:reset-admin`). Advice to clients: keep two admins.

## At 1,000 clients

- Replace "share the temporary password" with **email invites** (single-use token, 48 h); the
  `must_change_password` flag, endpoints and guardrails stay. Add self-service "Forgot password"
  on the same token mechanism.
- Large clients bring **SSO (SAML/OIDC)** and **SCIM** provisioning: their identity provider
  creates and deactivates members through the same service functions.
- Organization creation moves into a **platform-admin console** with its own role, MFA and audit
  — the CLI's `createOrganizationWithAdmin` is already the function it would call.
- Replace the built-in common-password list with a breached-password check (k-anonymity API).
