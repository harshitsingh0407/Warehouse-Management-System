# Engineering conventions

These rules keep the codebase consistent as it grows. Tooling (TypeScript strict, ESLint,
Prettier) enforces most of them automatically; the rest are checked in review.

## 1. Naming

| Thing                      | Convention                          | Example                                  |
| -------------------------- | ----------------------------------- | ---------------------------------------- |
| Files & folders            | kebab-case                          | `inventory.service.ts`, `code-input.tsx` |
| React components           | PascalCase                          | `CodeInput`, `AsnDetailPage`             |
| Variables, functions       | camelCase                           | `postMovement`, `onHand`                 |
| Types, interfaces, classes | PascalCase                          | `Movement`, `ConflictError`              |
| Constants / enum values    | SCREAMING_SNAKE_CASE                | `ASN_INVALID_STATE`, `RECEIVING`         |
| DB tables & columns        | snake_case, plural tables           | `inventory_balances.on_hand`             |
| API paths                  | kebab-case, plural nouns, versioned | `/api/v1/asns/{id}/check-in`             |
| JSON fields in API         | camelCase                           | `expectedDate`, `trackingNo`             |
| Env vars                   | SCREAMING_SNAKE_CASE                | `DATABASE_URL`                           |
| Permissions                | `resource:action`                   | `inventory:adjust`, `count:approve`      |

Backend module files follow `<module>.<layer>.ts`: `inbound.routes.ts`, `inbound.controller.ts`,
`inbound.service.ts`, `inbound.repo.ts`, `inbound.test.ts`.

## 2. Layering rules (API)

- **Controller:** parse validated input → call one service method → send response. No SQL, no rules.
- **Service:** all business rules and state transitions; opens transactions with `withTx`.
- **Repository:** SQL only; receives `orgId` explicitly and always filters by it. Takes a
  `DbExecutor` (`db` or `tx`) as its first argument so the service chooses the transaction.
- **Services** receive plain data + a `RequestContext` (requestId, ip, log, auth), never
  `req`/`res`.
- Every protected route declares its rule next to the URL: `requirePermission(Permission.X)`.
  `orgId` comes only from `res.locals.auth` (the token), never from params/body.
- Writes that matter are audited with `recordAudit(tx, ctx, …)` **in the same transaction**.
- **Services own transactions; repositories compose.** Inside its transaction a service may call
  another module's exported repository functions (they take the `tx` it passes) or
  `postMovement()`. It never calls another module's service from inside a transaction (that would
  open a second one) and never queries another module's tables directly. _(Changed in Phase 5:
  the earlier "service only" rule could not express "complete a task and close its ASN in one
  transaction".)_
- Commands that change a workflow or stock run in `commandTx()` (transaction + idempotency
  completion). Lock order: header row (ASN or order) → task → `postMovement()` /
  `reserveStock()`.
- State changes are checked against the shared transition map **after** locking the row
  (`ASN_TRANSITIONS`, `ORDER_TRANSITIONS`; 422 `ASN_INVALID_STATE` / `ORDER_INVALID_STATE` /
  `TASK_INVALID_STATE`). 409 is for edit conflicts (`STALE_VERSION`, `TASK_NOT_ASSIGNED`).
- Only `postMovement()` writes on-hand and the ledger; only `reserveStock()` and
  `postMovement()` (via `allocatedDelta`) change `inventory_balances.allocated`.
- Run queries on a transaction client **one after another**, never with `Promise.all`: one
  Postgres connection runs one query at a time, and pg warns about (and will reject) overlap.
- A task type's permissions are checked in the task service (`WORK_PERMISSION` map), not only
  in the route: the route can't know the type before it loads the task.

## 3. Errors

- Throw typed errors (`NotFoundError`, `ConflictError`, `BusinessRuleError` …) with a stable
  `code`. Never `throw new Error('...')` for expected conditions; never `res.status(500)` by hand.
- Never swallow errors (`catch {}`) — handle, rethrow, or log with context.
- Never send stack traces, SQL or internal IDs of other tenants to clients.
- A 403 that needs its own code (e.g. `SELF_APPROVAL`) is thrown as
  `new AppError(403, ErrorCode.X, 'Forbidden', { detail })`; `ForbiddenError` is only for the
  generic `FORBIDDEN`.
- Data a role may not see is left out (set to `null`) by the service, never hidden only in the UI.
  A whole section a role may not see is omitted from the response (optional in the schema).
- A failure that passes on its own (timeout, deadlock, database restarting, overload) is a
  **503 with `Retry-After`**, never a 500 (ADR-0029). 500 means "a bug".
- Every new route is guarded (`requireAuth` + `requirePermission`); a public route must be added
  to the allow-list in `route-guards.test.ts` with a comment saying why.

## 4. Logging

- Use the injected logger (`req.log` / `logger.child({...})`), never `console.*` (ESLint enforces).
- Log events, not prose: `log.info({ asnId, lines: 1 }, 'asn.received')`.
- Levels: `error` (needs action), `warn` (unexpected but handled), `info` (business event),
  `debug` (developer detail), `trace` (very noisy).
- Never log passwords, tokens, cookies, full request bodies with personal data.

## 5. API design

- Resource URLs, HTTP verbs with correct semantics; actions on a resource as sub-paths
  (`POST /asns/{id}/check-in`).
- Status codes: 200 OK, 201 Created (+ `Location`), 204 No Content, 400 validation, 401, 403,
  404, 409 conflict / state, 422 business rule, 429 rate limit.
- List responses: `{ data: [...], page: { limit, cursor, nextCursor } }`.
- Every stock-changing POST, and every workflow step that triggers one (check-in, receipt, void,
  complete receiving, complete task), **requires** an `Idempotency-Key` header (one UUID per user action;
  400 without it). Create/edit/cancel rely on unique codes and `version` instead. New stock endpoints mount the `idempotency` middleware after permission and
  validation, and complete the key inside their transaction (ADR-0016).
- Stock changes only through `postMovement()`; no other code writes `inventory_*` tables
  (ADR-0005, ADR-0017).
- Additive changes only within `/api/v1`; breaking changes need `/api/v2`.

## 6. Database

- Schema changes only through drizzle-kit migrations; never edit a committed migration.
- Every tenant table has `org_id`, `created_at`, `updated_at`; IDs are UUIDv7.
- Money/quantities are integers (units "each" in v1); no floats.
- Invariants are enforced with `CHECK` / `UNIQUE` / FK constraints, not just in code.
- Lists of workflow records are newest first by `id DESC` (UUIDv7 is time-ordered), indexed
  `(org_id, status, id DESC)`.
- Lock order for inventory rows: `location_id`, then `item_id` (bins/items `FOR SHARE` first,
  then balances `FOR UPDATE`). Never lock in another order: it can deadlock.
- Append-only tables (`audit_log`, `inventory_transactions`) are protected by triggers; fix
  mistakes with new rows.
- Generated document numbers (CC-0001) come from `nextSequenceValue(tx, orgId, name)` inside the
  creating transaction and `formatDocumentNumber(prefix, n)`; never `MAX(number) + 1` (ADR-0023).
- A rule over rows that don't exist yet ("one open count per bin") is serialized with a
  per-org `pg_advisory_xact_lock(hashtext('<module>:<action>:' || org_id))`, never a
  session-level advisory lock.
- Making a column nullable for one row type requires a CHECK that keeps it required for the
  others.
- Reporting queries (dashboards, KPIs) are plain SQL with drizzle's `sql` template, run in one
  `REPEATABLE READ, READ ONLY` transaction, and cast counts with `::int` (ADR-0026). Calendar days
  are computed in SQL with `AT TIME ZONE <warehouse tz>` from the injected clock, never `now()`.
- `postMovement`'s `occurredAt` (back-dating a ledger row) is for seeds and tests only; real
  requests never pass it.

## 7. Frontend

- Server data via TanStack Query hooks (`useAsn(id)`), never `useEffect` + `fetch`.
- Forms: React Hook Form + the Zod schema from `@wms/shared`; map server errors by `code`.
- All API calls through `apiFetch` (adds the token, refreshes it, validates the response).
- Permission checks in the UI (`can()`, `<RequirePermission>`) only hide/explain; the API enforces.
- One feature folder per domain; shared UI only in `components/ui`.
- Every page handles loading, empty and error states.
- Task screens exist once and run in both shells: navigate with `useTaskRoutes()` /
  `useGoToNextTask()`, never a hard-coded `/tasks/…` path inside a screen.
- Touch sizes for the operator view go on the shared component as `ops:` classes
  (`ops:min-h-12`), not in a copied component.
- A screen that sends a stock command keeps its in-progress state and Idempotency-Key in
  `useTaskDraft` and shows `WaitingForConnection` while the mutation is paused (ADR-0025).
- Heavy, rarely used code (camera, decoders, label printing) is loaded with `import()` /
  `React.lazy` so the first load stays small.
- Charts: fixed colour per series in a fixed order, a legend, a keyboard-focusable tooltip and a
  table view; no number depends on colour alone (ADR-0027).
- **One `<h1>` per page**; it becomes the tab title (`"<h1> · WMS"`) and receives focus after
  navigation. Don't add a second one inside a panel; use `<h2>`.
- **Text contrast**: text no lighter than `slate-500` on white and `slate-600` on
  `slate-50`/`slate-100` (WCAG AA 4.5 : 1). On light backgrounds `slate-400` is for icons,
  borders and placeholders only (on the dark `slate-900` sidebar it is fine for text, 7 : 1).
  Text on `blue-600` is white. The axe E2E tests fail on anything lighter.
- **One accent colour** (ADR-0031): `blue` marks the main action, the current menu item, links
  and focus rings — nothing else. **One primary `<Button>` per screen area**, placed last in the
  actions; all other actions `variant="secondary"`, and row actions in tables `size="sm"`.
- **Status colours**: use `<Badge tone>` with one meaning per colour — `blue` open / to do,
  `amber` in progress or needs a look, `green` done / OK, `red` damaged / failed, `neutral`
  closed / cancelled / inactive. The word is always shown; colour is never the only signal.
- **Page tops** use `<PageHeader title description actions back>`; cards are
  `rounded-xl border border-slate-200 bg-white shadow-sm`.
- Navigation lives in `app/sidebar-nav.tsx` (one list for the sidebar and the phone drawer). A
  new section = one entry there with its `show` permission check; keep link names unique per
  screen (E2E tests find links by name).
- A page's load error is shown with `<ErrorPanel error={…} what="…" onRetry={refetch} />`, not
  a hand-made alert, so every failure gets the right words, Try again and a reference id.
- Find elements in E2E tests by role and accessible name (`getByRole`, `getByLabel`), never by CSS
  class or test id: if the test can't find it, neither can a screen reader.

## 8. Git (when we start committing)

- Branches: `feat/…`, `fix/…`, `docs/…`, `chore/…`.
- Commits: [Conventional Commits](https://www.conventionalcommits.org) — `feat(inbound): receive damaged units to quarantine`.
- Code and its docs change in the same commit.
- Never commit `.env`, dumps or client data.

## 9. Documentation

- Every phase adds `docs/build-log/phase-NN.md` (template in [`build-log/README.md`](build-log/README.md)).
- Every significant decision adds an ADR.
- New domain words go into [`glossary.md`](glossary.md).
- User-visible changes go into [`../CHANGELOG.md`](../CHANGELOG.md).
