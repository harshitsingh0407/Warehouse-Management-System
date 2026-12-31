# Architecture Decision Records (ADRs)

An ADR is a short document that records **one significant decision**: the context, the options
considered, what we chose and the consequences. Code shows _what_ we did; ADRs show _why_, so a
future developer (or you, in six months) does not undo a decision without knowing its reasons.

Rules:

- One decision per file, numbered, never renumbered.
- An accepted ADR is not edited to change the decision. Write a new ADR that **supersedes** it
  and mark the old one `Superseded by ADR-00NN`.
- Use [`template.md`](template.md).

| #    | Decision                                                                                                                                  | Status   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 0001 | [pnpm workspaces monorepo](0001-pnpm-monorepo.md)                                                                                         | Accepted |
| 0002 | [Modular monolith, layered modules](0002-modular-monolith.md)                                                                             | Accepted |
| 0003 | [PostgreSQL 16 + Drizzle ORM + SQL migrations](0003-postgres-and-drizzle.md)                                                              | Accepted |
| 0004 | [JWT access token + rotating refresh cookie](0004-auth-jwt-refresh-rotation.md)                                                           | Accepted |
| 0005 | [Append-only inventory ledger with a single write path](0005-append-only-inventory-ledger.md)                                             | Accepted |
| 0006 | [Multi-tenancy: shared schema with `org_id`](0006-multi-tenancy-shared-schema.md)                                                         | Accepted |
| 0007 | [Hosting: Netlify + Render + Neon with same-origin proxy](0007-hosting-and-same-origin-proxy.md)                                          | Accepted |
| 0008 | [Manual "Scan or enter" input instead of scanner hardware](0008-manual-code-entry-instead-of-scanner.md)                                  | Accepted |
| 0009 | [Errors as RFC 9457 problem+json with stable codes](0009-error-handling-problem-json.md)                                                  | Accepted |
| 0010 | [Node 24 target, pnpm 12 pinned](0010-node-and-pnpm-versions.md)                                                                          | Accepted |
| 0011 | [Dependency supply-chain policy](0011-dependency-supply-chain-policy.md)                                                                  | Accepted |
| 0012 | [RBAC: code-defined roles bundling permissions](0012-rbac-roles-as-permission-bundles.md)                                                 | Accepted |
| 0013 | [Optimistic concurrency with a `version` column](0013-optimistic-concurrency-version-column.md)                                           | Accepted |
| 0014 | [Keyset (cursor) pagination for every list](0014-keyset-pagination.md)                                                                    | Accepted |
| 0015 | [CSV import: one transaction, savepoint per row, real dry run](0015-csv-import-transaction-savepoints.md)                                 | Accepted |
| 0016 | [Idempotency keys for every stock-changing request](0016-idempotency-keys-for-stock-changes.md)                                           | Accepted |
| 0017 | [Stock posting: double entry, fixed lock order, checks before CHECKs](0017-stock-posting-lock-order-and-double-entry.md)                  | Accepted |
| 0018 | [Inbound: ASN state machine, check-in on the ASN, receipt lines tied to the ledger](0018-inbound-asn-receipts-model.md)                   | Accepted |
| 0019 | [One generic `tasks` table; claim/release; suggested bin with override reason](0019-generic-tasks-and-putaway.md)                         | Accepted |
| 0020 | [Allocations as reservations on the balance row; home bin first](0020-reservations-and-allocation-strategy.md)                            | Accepted |
| 0021 | [Order lifecycle, PICK tasks with scan checks, `SKIP LOCKED` queue](0021-order-lifecycle-pick-tasks-and-shipping.md)                      | Accepted |
| 0022 | [Blind cycle counts, snapshot at submit, stale check, separation of duties](0022-blind-cycle-counts-snapshot-and-stale-check.md)          | Accepted |
| 0023 | [Generated numbers from a per-organization counter table](0023-org-sequences-generated-numbers.md)                                        | Accepted |
| 0024 | [Camera scanning on the device: BarcodeDetector, lazy jsQR fallback](0024-camera-scanning-on-device.md)                                   | Accepted |
| 0025 | [Operator screens tolerate connection drops; no offline mode](0025-connection-tolerant-not-offline-first.md)                              | Accepted |
| 0026 | [Dashboard: live aggregates in one snapshot now, rollups later](0026-dashboard-live-aggregates-one-snapshot.md)                           | Accepted |
| 0027 | [Hand-made SVG chart instead of a chart library](0027-hand-made-svg-chart.md)                                                             | Accepted |
| 0028 | [Per-user rate limits, login spraying limits and a strict web CSP](0028-per-user-rate-limits-and-web-csp.md)                              | Accepted |
| 0029 | [Transient failures answer 503 + Retry-After; the browser reports its own errors](0029-transient-errors-and-client-error-reports.md)      | Accepted |
| 0030 | [E2E and accessibility tests with Playwright + axe; API contract with Postman CLI](0030-e2e-and-accessibility-with-playwright-and-axe.md) | Accepted |
| 0031 | [UI refresh: sidebar shell, one accent colour, quiet secondary actions](0031-ui-refresh-sidebar-shell-and-one-accent-colour.md)           | Accepted |
| 0032 | [Organization onboarding, temporary passwords and member management](0032-org-onboarding-temporary-passwords-and-member-management.md)    | Accepted |
