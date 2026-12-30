# ADR-0010: Node 24 target, pnpm 12 pinned

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

This (company) laptop has Node 23.6.1 and must keep it. The personal laptop, CI and production
will run Node 24 (the current LTS line). Mismatched tool versions are a classic "works on my
machine" source.

## Decision

- `.nvmrc` = `24`; CI and Docker images use Node 24.
- `package.json` `engines.node` = `>=22.12.0`, so Node 23 here is allowed. We avoid APIs that
  exist only in Node 24.
- `packageManager: "pnpm@12.31.0"` pins pnpm; `.npmrc` `engine-strict=true` fails installs on an
  unsupported Node.
- The lockfile (`pnpm-lock.yaml`) is committed; CI installs with `--frozen-lockfile`.

### Tool pins found during Phase 0

- **TypeScript `~6.0.x`** (6.0.3), not the newest 7.x: `typescript-eslint` 8.x supports
  `typescript >=4.8.4 <6.1.0`. TypeScript 7 is the new native (Go) compiler and the lint
  ecosystem has not caught up yet. Revisit when `typescript-eslint` widens its range.
- **ESLint 10** lists Node `^20.19 || ^22.13 || >=24` — Node 23 (end-of-life) is not on the list.
  It runs correctly on this laptop's 23.6.1 (`pnpm lint` passes), and CI/production use Node 24
  where it is fully supported, so we keep the current major rather than downgrading the project
  for one dev machine. `pnpm install` prints an engines warning here; that is expected.

## Consequences

- Good: everyone installs identical dependency trees; tool upgrades are explicit, reviewed changes.
- Trade-off: Node 23 is not an LTS release; if a dependency later requires Node 24, this laptop
  must be upgraded (or work moves to the personal laptop).
