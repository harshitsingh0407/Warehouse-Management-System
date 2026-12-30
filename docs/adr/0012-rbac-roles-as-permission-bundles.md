# ADR-0012: RBAC as code-defined roles that bundle permissions

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

Different people need different powers: an operator receives and picks, a manager also approves
count variances and adjusts stock, a client's viewer only reads. Checks appear in many routes
and in the UI. We need a model that is simple for a 1–2 client demo but doesn't need rewriting
when customers ask for custom roles.

## Options considered

1. **Role checks in code** (`if (role === 'admin')`) — simplest, but every new role means
   finding and editing every check; checks drift between API and UI.
2. **Roles and permissions in database tables** (roles, permissions, role_permissions) —
   fully dynamic, but needs an admin UI, caching and migrations for a demo with four roles.
3. **Permission checks in code; roles defined as permission bundles in one shared module** —
   routes check `requirePermission('inventory:adjust')`; `ROLE_PERMISSIONS` maps
   admin/manager/operator/viewer to permission lists in `@wms/shared`.

## Decision

Option 3. Permissions are `resource:action` strings. The role is stored per organization in
`memberships.role` (text + CHECK). The access token carries the role; permissions are derived
from it on each request (not embedded in the token, keeping it small). The same module drives
the API guards and the web app's show/hide logic.

## Consequences

- Good: one source of truth; reviewers see each endpoint's rule next to its route; adding a
  role is one map entry + one CHECK update; UI and API can't disagree.
- Trade-off: a role change takes effect at the next token refresh (≤ 15 minutes); roles can't
  be customised per tenant yet.
- At 1,000 clients: move the bundles into tables (per-tenant custom roles) behind the same
  `requirePermission` API. Route code doesn't change, because it never knew about roles.
