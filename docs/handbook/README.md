# WMS Handbook

A guided explanation of **every technology in this project**, written for an experienced
developer who is new to this stack. Each chapter answers four questions:

1. **What is it?** — the concept, and how it works underneath.
2. **Why did we choose it?** — the alternatives and the trade-off.
3. **How is it used here?** — pointing at real files in this repo.
4. **At 1,000 clients** — what holds up, what changes, and where in our code that change goes.

Read in order the first time; afterwards use it as a reference. Chapters are written fully
when the phase that builds that part is done, so the explanations always match real code.

| #   | Chapter                                                                        | Status                                    |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------- |
| 01  | [The big picture — how a web request travels](01-big-picture.md)               | ✅ Written (Phase 0)                      |
| 02  | [Tooling — Node, pnpm, TypeScript, ESLint, Prettier, Git](02-tooling.md)       | ✅ Written (Phase 0)                      |
| 03  | [Database — PostgreSQL, Drizzle, migrations, transactions](03-database.md)     | ✅ Written (Phase 2; §12–17 Phase 3–9)    |
| 04  | [Backend — Node.js, Express, layers, errors, logging](04-backend.md)           | ✅ Written (Phase 1; §12–17 Phase 4–9)    |
| 05  | [Auth & RBAC — passwords, JWT, refresh rotation, permissions](05-auth-rbac.md) | ✅ Written (Phase 2)                      |
| 06  | [Frontend — React, Vite, Router, TanStack Query, forms](06-frontend.md)        | ✅ §1–15 written (Phase 1–9)              |
| 07  | [WMS domain — inbound, ledger, outbound, counts, KPIs](07-wms-domain.md)       | 🟢 §1–7 written (Phase 3–9)               |
| 08  | [Testing — Vitest, Supertest, Playwright, Postman](08-testing.md)              | ✅ Written (Phase 1; E2E later)           |
| 09  | [Containers — Docker / Podman, images, compose](09-containers.md)              | 🟢 Written (Phase 1); verify in Phase 0b  |
| 10  | [Deployment — CI/CD, Netlify, Render, Neon](10-deployment.md)                  | 🟡 Outline (full in Phase 11)             |
| 11  | [Scaling from 1 to 1,000 clients](11-scaling.md)                               | ✅ Written (Phase 0; §6 measured Phase 9) |

New words → [glossary](../glossary.md). Decisions → [ADRs](../adr/README.md).
