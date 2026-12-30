# ADR-0001: pnpm workspaces monorepo

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

We have a React frontend, an Express API and code both need (validation schemas, enums, error
codes, permission names). If the shared code is copied, the frontend and backend drift apart:
the form accepts a value the API rejects, or an error code is renamed on one side only.

## Options considered

1. **Two repos (web, api) + copy-paste shared code** — simple, but drift is guaranteed and a
   feature that touches both sides needs two coordinated PRs.
2. **Two repos + a published npm package for shared code** — correct, but every schema change
   needs publish → bump → install in both repos. Heavy for a small team.
3. **One repo, pnpm workspaces** — `apps/web`, `apps/api`, `packages/shared`. Shared code is
   linked locally (`"@wms/shared": "workspace:*"`); one PR changes schema, API and UI together.
4. **Nx / Turborepo on top** — task caching and dependency graphs; valuable with many packages,
   overkill for three.

## Decision

A single repository with **pnpm workspaces** (option 3). No Nx/Turborepo for now.

## Consequences

- Good: one source of truth for schemas and types; atomic cross-layer changes; one CI pipeline;
  pnpm's content-addressed store makes installs fast and disk-cheap, and its strict
  `node_modules` stops packages from importing dependencies they did not declare.
- Trade-off: deployment must build only the relevant app. Netlify builds `apps/web`
  (`pnpm --filter @wms/web build`); Render builds `apps/api/Dockerfile` with the repo root as
  context and `pnpm deploy --filter @wms/api` to produce a slim production bundle. CI uses path
  filters so a docs-only change does not redeploy.
- Version skew: web and API deploy independently, so API changes are made backward-compatible
  first (API deploys before web).
- At 1,000 clients: still fine — large companies run monorepos far bigger. With many more
  packages we would add Turborepo remote caching, and CODEOWNERS for ownership.
