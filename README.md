# WMS — Warehouse Management System

Multi-tenant warehouse management system: inbound (ASN → receive → putaway), append-only
inventory ledger, outbound (allocate → pick → ship), cycle counts, a mobile operator view and a
manager dashboard.

**Stack:** React 19 · Vite · TanStack Query · Node.js · Express 5 · TypeScript · PostgreSQL 16 ·
Drizzle ORM · Zod · pnpm workspaces.

> Status: **Phase 10 — hardening.** Security review fixes, per-user and sign-in rate limits, a
> strict CSP, honest error screens (503 + retry, reference ids, connection banner, browser error
> reports), accessibility (titles, focus, skip link, contrast), an Audit log page, and the demo
> flow proven by Playwright + axe, Postman CLI and a load test. Built on the Phase 9 dashboard
> (live KPIs with 14 days of generated demo history) and the Phase 8 phone-first `/ops` operator view (one-button Next task, camera
> QR scanning, work kept through Wi-Fi drops), Phase 7 cycle
> counts (blind counts, review, approval with stale and self-approval checks), Phase 6
> outbound (orders, reservations, scan-to-confirm picks, shipping), Phase 5 inbound (ASN →
> receive → putaway), the Phase 4 append-only stock ledger, Phase 3 master data and Phase 2
> sign-in and permissions. Next: Phase 10b (Row-Level Security).

## Repository

```
apps/api         @wms/api     REST API (Express 5)
apps/web         @wms/web     Web app (React + Vite)
packages/shared  @wms/shared  Schemas, enums, error codes shared by both
docs/            Architecture, ADRs, handbook, build log
postman/         API contract smoke tests (Postman CLI)
scripts/         Security checks, load test
```

## Prerequisites

| Tool       | Version                        |
| ---------- | ------------------------------ |
| Node.js    | 24 (`.nvmrc`); ≥ 22.12 allowed |
| pnpm       | 12.31.0 (pinned)               |
| PostgreSQL | 16                             |

## Getting started

New machine? Follow [docs/local-setup.md](docs/local-setup.md): every step from a clean computer
to the running app with demo data.

```powershell
pnpm install
```

```powershell
pnpm check
```

Prepare the database and run the API and web app (needs `apps/api/.env` — see
[Phase 2 build log](docs/build-log/phase-02.md#6-how-to-run--verify)). `pnpm db:reset` builds the
schema and seeds the demo users, master data, opening stock (from `apps/api/seed-data/`) and
14 days of generated demo history for the dashboard (`--no-history` to skip it);
`pnpm db:migrate` + `pnpm db:seed` apply only what is new (see the
[Phase 4 build log](docs/build-log/phase-04.md#6-how-to-run--verify)). `pnpm db:seed:volume`
adds a large separate test tenant to measure query speed (dev/test databases only; see the
[Phase 9 build log](docs/build-log/phase-09.md#6-how-to-run--verify)):

```powershell
pnpm dev
```

Then open http://localhost:5173.

Onboarding a new client organization: `pnpm org:create` creates it with its first admin and
prints a one-time password; that admin then adds people on **Members** (see
[docs/local-setup.md](docs/local-setup.md) and the
[Phase 11 build log](docs/build-log/phase-11-org-onboarding.md)).

Other checks (see the [Phase 10 build log](docs/build-log/phase-10.md#6-how-to-run--verify)):
`pnpm security` (secrets, licences, known vulnerabilities); `pnpm --filter @wms/web e2e`
(Playwright + axe), the Postman collection in [`postman/`](postman/README.md) and
`pnpm load-test`. These last three **change data**: run them only against a freshly reset
disposable database, never your dev data.

## Documentation

| Read this                                                                | For                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------- |
| [PROJECT_FEATURES_AND_DEMO_GUIDE.md](PROJECT_FEATURES_AND_DEMO_GUIDE.md) | Every feature, and the live client demo script       |
| [TECH_STACK_DEEP_DIVE.md](TECH_STACK_DEEP_DIVE.md)                       | Every technology, explained for beginners            |
| [ENTERPRISE_DATA_FLOW.md](ENTERPRISE_DATA_FLOW.md)                       | How data flows UI → API → database → UI, with traces |
| [docs/local-setup.md](docs/local-setup.md)                               | Step-by-step local setup on a new machine            |
| [END_TO_END_WALKTHROUGH.md](END_TO_END_WALKTHROUGH.md)                   | Hands-on test of every feature, as every role        |
| [docs/architecture.md](docs/architecture.md)                             | How the system is designed                           |
| [docs/handbook/](docs/handbook/README.md)                                | Learning the stack, chapter by chapter               |
| [docs/build-log/](docs/build-log/README.md)                              | What each phase built and how data flows             |
| [docs/adr/](docs/adr/README.md)                                          | Why each major decision was made                     |
| [docs/conventions.md](docs/conventions.md)                               | Coding rules                                         |
| [docs/glossary.md](docs/glossary.md)                                     | Warehouse + technology terms                         |
| [docs/demo-script.md](docs/demo-script.md)                               | The client demo scenario                             |
