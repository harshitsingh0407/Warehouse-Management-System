# Phase 0 — Repository foundation

- **Date:** 2026-12-27
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16.4 service)
- **Commits:** none yet (by decision: nothing is committed until explicitly approved)

---

## 1. Goal

Create an empty-but-professional repository that every later phase builds on:

- a **pnpm workspace** (monorepo) ready to hold `apps/api`, `apps/web`, `packages/shared`;
- **quality gates** (strict TypeScript, ESLint, Prettier) that run with one command, `pnpm check`;
- **consistent files on every OS** (EditorConfig, LF line endings);
- **safe secret handling** from day one (`.env` ignored, `.env.example` templates);
- the **documentation system** (architecture, ADRs, handbook, build log, glossary, conventions).

Why first? Retrofitting strictness, conventions and secret hygiene into existing code is slow and
risky. Starting with them costs an hour.

**No application code yet** — no server, no React, no database tables. That is Phase 1+.

---

## 2. What changed

### Git

| Action                                    | Result                                                            |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `git init -b main` in `wms-demo/`         | New repository, default branch `main`                             |
| `git config --local user.name/user.email` | Personal identity **for this repo only**, stored in `.git/config` |
| Global config                             | **Unchanged** (company identity still global)                     |

Proof (run in the repo):

```text
$ git config --show-origin user.email
file:.git/config        harshitdefine@gmail.com      ← this repo
$ git config --global --show-origin user.email
file:C:/Users/singhh14/.gitconfig   …@legal.regn.net ← everywhere else
```

### Workspace & tooling (repo root)

| File                                               | Purpose                                                                                                                                     | Handbook                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `package.json`                                     | Root package: scripts (`lint`, `format`, `typecheck`, `test`, `check`), `packageManager: pnpm@12.31.0`, `engines.node >=22.12.0`, dev tools | [02 §2](../handbook/02-tooling.md#2-packages-npm-and-pnpm) |
| `pnpm-workspace.yaml`                              | Declares `apps/*` and `packages/*` as workspace packages                                                                                    | 02 §2                                                      |
| `pnpm-lock.yaml`                                   | Exact dependency tree (generated; never edit by hand)                                                                                       | 02 §2                                                      |
| `.npmrc`                                           | `engine-strict=true`                                                                                                                        | 02 §1                                                      |
| `.nvmrc`                                           | `24` — target Node version for CI/Docker/personal laptop                                                                                    | 02 §1                                                      |
| `tsconfig.base.json`                               | Shared strict compiler settings                                                                                                             | [02 §3](../handbook/02-tooling.md#3-typescript)            |
| `eslint.config.js`                                 | ESLint flat config: JS + TS rules, `no-console`, type-imports, Prettier compat                                                              | 02 §4                                                      |
| `.prettierrc.json`, `.prettierignore`              | Formatting rules                                                                                                                            | 02 §5                                                      |
| `.editorconfig`                                    | Cross-editor basics (UTF-8, LF, 2 spaces)                                                                                                   | 02 §5                                                      |
| `.gitattributes`                                   | Force LF line endings in Git on every OS                                                                                                    | 02 §6                                                      |
| `.gitignore`                                       | Ignore deps, builds, logs, **`.env`**, **DB dumps**                                                                                         | 02 §6                                                      |
| `.vscode/extensions.json`, `.vscode/settings.json` | Recommended extensions; format + lint-fix on save                                                                                           | 02 §5                                                      |

Installed dev tools: TypeScript **6.0.3**, ESLint **10.17.0** (+ `@eslint/js`,
`typescript-eslint` 8.77, `eslint-config-prettier`, `globals`), Prettier **3.10.3**.

### Environment & containers

| File                    | Purpose                                                                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/.env.example` | Every API variable documented with placeholders (`DATABASE_URL`, `JWT_ACCESS_SECRET`, …)                                                                                                                          |
| `.env.example`          | Variables for `docker-compose.yml`                                                                                                                                                                                |
| `docker-compose.yml`    | `db` service: `postgres:16-alpine`, localhost-only port, volume, healthcheck. **Written, not run here** (Phase 0b on the personal laptop). `api`/`web` services are added in Phase 1 when their Dockerfiles exist |

### Placeholders

`apps/api/README.md`, `apps/web/README.md`, `packages/shared/README.md` describe each package's
planned structure (the packages themselves are created in Phase 1).

### Documentation

| File                            | Content                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------- |
| `README.md`, `CHANGELOG.md`     | Project entry point; change history                                                             |
| `docs/architecture.md`          | The full v3 design: context, layers, data model, state machines, security, environments, phases |
| `docs/adr/0001–0010` + template | Ten decisions with alternatives and consequences                                                |
| `docs/conventions.md`           | Naming, layering, errors, logging, API, DB, frontend, Git, docs rules                           |
| `docs/glossary.md`              | Warehouse and technology terms                                                                  |
| `docs/demo-script.md`           | Demo scenario outline (finalised Phase 12)                                                      |
| `docs/handbook/01, 02, 11`      | Written in depth: big picture, tooling, scaling to 1,000 clients                                |
| `docs/handbook/03–10`           | Outlines (03 already contains the database-portability rules)                                   |
| `docs/build-log/`               | This entry + template                                                                           |

---

## 3. Data flow walkthrough

There is no runtime data flow yet. The flow in Phase 0 is the **developer workflow** — how a
change travels from your editor to a verified state:

```mermaid
flowchart LR
  E[Edit file in VS Code] -->|on save| F[Prettier formats<br/>ESLint auto-fixes]
  F --> C["pnpm check"]
  C --> C1[prettier --check<br/>style]
  C1 --> C2[eslint<br/>bug patterns, rules]
  C2 --> C3[tsc per package<br/>types — from Phase 1]
  C3 --> C4[vitest per package<br/>tests — from Phase 1]
  C4 -->|all green| G[Ready to commit]
  G -.later.-> CI[GitHub Actions runs<br/>the same pnpm check on Node 24]
```

And how a dependency gets onto your machine:

```mermaid
flowchart LR
  P[package.json<br/>&quot;eslint: ^10.17.0&quot;] --> I[pnpm install]
  L[pnpm-lock.yaml<br/>exact versions] --> I
  I --> S[(pnpm store<br/>%LOCALAPPDATA%\pnpm\store)]
  S -->|hard links| N[node_modules/.pnpm]
  N -->|symlinks| T[node_modules/eslint]
```

The same `package.json` + lockfile produce the same tree on this laptop, the personal laptop,
CI and Docker — the basis of "works on my machine" never happening.

---

## 4. Key concepts introduced

- **Monorepo / workspaces** — one repo, several packages, linked locally ([ADR-0001](../adr/0001-pnpm-monorepo.md)).
- **Lockfile & semver** — reproducible installs.
- **Static types vs runtime validation** — TypeScript checks your code; Zod (Phase 1) checks
  incoming data.
- **Lint vs format** — ESLint finds bugs/rule breaks; Prettier only fixes layout.
- **Config levels in Git** — system → global → local; most specific wins.
- **Twelve-factor config** — secrets and per-machine settings come from environment variables,
  never from committed files.
- **ADRs** — recording _why_, not just _what_.

---

## 5. Why this design & how it scales

| Choice                     | Alternative              | Why ours                                                           |
| -------------------------- | ------------------------ | ------------------------------------------------------------------ |
| pnpm workspaces            | npm/Yarn, separate repos | Strict deps, fast installs, shared schemas without publishing      |
| Strict TS from day one     | Default TS settings      | Retrofitting strictness into a big codebase is painful             |
| ESLint flat config at root | Per-package configs      | One rule set for the whole repo; packages add only framework rules |
| `no-console`               | Allow console            | Forces structured logging (Phase 1) → searchable, redacted logs    |
| LF everywhere              | Git autocrlf             | Linux containers/CI see identical files; no `\r` surprises         |
| Docs in the repo           | Wiki / Confluence        | Docs change in the same commit as code, reviewed together          |

**At 1,000 clients:** none of these need to change. With many teams we would add Turborepo
caching, CODEOWNERS, automated dependency updates, and security scanning in CI
(see [handbook 02 — At 1,000 clients](../handbook/02-tooling.md#at-1000-clients)).

---

## 6. How to run & verify

From `C:\Users\singhh14\Web Application\wms-demo` in PowerShell:

```powershell
pnpm install
```

Expected: `Done … using pnpm v12.31.0`, plus a Node engines warning for ESLint on Node 23 (see §7).

```powershell
pnpm check
```

Expected: `All matched files use Prettier code style!`, ESLint prints nothing (= no problems),
typecheck/test report `No projects matched` (no packages exist yet). Exit code 0.

```powershell
git config --show-origin user.email
```

Expected: `file:.git/config  harshitdefine@gmail.com`.

```powershell
git check-ignore -v apps/api/.env
```

Expected: `.gitignore:15:.env  apps/api/.env` → secrets file is ignored.

```powershell
& "C:\Program Files\PostgreSQL\16\bin\pg_isready.exe" -h localhost -p 5432
```

Expected: `localhost:5432 - accepting connections` (read-only check; no role/database created).

**Results on 2026-12-27:** all five checks passed as expected.

---

## 7. Common mistakes & debugging

| Symptom                                                                              | Cause                                                            | Fix                                                                                                              |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `✗ 10 packages want Node.js ^20.19.0 \|\| ^22.13.0 \|\| >=24, not 23.6.1` on install | ESLint 10 doesn't list Node 23 (EOL)                             | Expected on this laptop; ESLint works. Disappears on Node 24 ([ADR-0010](../adr/0010-node-and-pnpm-versions.md)) |
| `unmet peer typescript … wanted >=4.8.4 <6.1.0`                                      | Someone ran `pnpm add -D typescript` (installs 7.x)              | Keep `typescript@~6.0.0` until typescript-eslint supports 7                                                      |
| `corepack pnpm` → "Cannot find matching keyid"                                       | Old Corepack signing keys in Node 23.6.1                         | Use the globally installed `pnpm`                                                                                |
| `prettier --check` fails after editing                                               | File saved without format-on-save                                | `pnpm format`, or install the Prettier extension                                                                 |
| Commit shows company email                                                           | Committing from a different repo/folder, or local config missing | `git config --show-origin user.email` inside `wms-demo`                                                          |
| Every line shows as changed in a diff                                                | CRLF endings introduced                                          | `.gitattributes` normalises on add; run `git add --renormalize .`                                                |
| `pnpm` not recognised in a new terminal                                              | npm global bin not on PATH in that shell                         | Open a new terminal; check `%APPDATA%\npm` is on PATH                                                            |

---

## 8. Self-check questions

1. What would happen if `pnpm-lock.yaml` were in `.gitignore`?
2. Why is `.env.example` committed but `.env` is not — and what goes in each?
3. A teammate writes `console.log(user)` in the API. What stops it, and why do we care?
4. Which file makes `arr[0]` have type `T | undefined`, and what bug does that prevent?
5. If you run `git commit` inside `wms-demo`, which email is used and why? And in another folder?
6. Why is `docker-compose.yml` binding Postgres to `127.0.0.1` rather than `0.0.0.0`?

---

## 9. What's next

**Your action items (only when convenient — not needed for Phase 1 to start the code):**

- In **pgAdmin**, create a login role `wms_app` with a strong password, and databases `wms_dev`
  and `wms_test` owned by it. Then copy `apps/api/.env.example` to `apps/api/.env` and put the
  real password in the two `DATABASE_URL…` lines. (Claude never handles these passwords.)
- Install the VS Code extensions it recommends when you open the folder (especially
  _Markdown Preview Mermaid Support_ to see the diagrams in these docs).

**Phase 1 — walking skeleton:**

- `packages/shared` (first Zod schema), `apps/api` (Express 5: env validation, pino logger,
  requestId, error handler, `/health/live` + `/health/ready` with a real DB query, graceful
  shutdown), `apps/web` (Vite + React status page calling `/api/v1/health` through the proxy).
- First Vitest + Supertest tests; `.github/workflows/ci.yml` written; Dockerfiles; `api`/`web`
  added to compose.
- Handbook 04 (backend), 06 (frontend basics), 08 (testing) written in full.
