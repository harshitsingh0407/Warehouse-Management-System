# 02 — Tooling: Node.js, pnpm, TypeScript, ESLint, Prettier, Git

> Goal: understand every file at the repo root — what each tool does, why it is configured the
> way it is, and what problem it prevents. These are the files created in Phase 0.

---

## 1. Node.js — JavaScript outside the browser

### What it is

JavaScript was born inside browsers. **Node.js** takes Chrome's JavaScript engine (V8) and
wraps it with APIs for files, network sockets and processes, so JavaScript can run as a server.

### How it works underneath: the event loop

Node runs your JavaScript on **one main thread** with an **event loop**:

```mermaid
flowchart LR
  Q[Incoming requests / events] --> EL{Event loop}
  EL -->|run JS callback| JS[Your code<br/>e.g. route handler]
  JS -->|"await db.query()"| IO[OS / libuv<br/>network, files, DB sockets]
  IO -->|result ready| EL
```

When our code does `await db.query(...)`, Node does **not** block waiting for Postgres. It
hands the socket to the operating system, goes on serving other requests, and resumes our
function when the answer arrives. That is why one Node process can handle thousands of
concurrent connections for I/O-heavy work like an API (most of the time is spent waiting on the
database, not computing).

**The catch:** CPU-heavy work (e.g. hashing a password, generating a big PDF) _does_ block the
loop and stalls every other request. Libraries like argon2 run that work on a background thread
pool; very heavy jobs go to a separate worker (see chapter 11).

### Why Node for this project

- One language (TypeScript) for frontend, backend and shared validation → shared types and
  schemas across the network boundary (impossible with Java/Python backends).
- Excellent at I/O-bound APIs, huge ecosystem (npm), first-class on every host.
- Alternatives: Java/Spring (heavier, very enterprise, separate language), .NET, Go (fast, but
  no type-sharing with the React app), Python/FastAPI.

### Versions: LTS and our setup

Node releases a new major every 6 months. **Even** numbers become **LTS** (Long-Term Support,
~30 months of fixes) — that is what production should run. Odd numbers (like 23) are
short-lived "current" releases.

| Machine                             | Node     | Why                         |
| ----------------------------------- | -------- | --------------------------- |
| This laptop                         | 23.6.1   | Company machine, kept as is |
| Personal laptop, CI, Docker, Render | 24 (LTS) | Production standard         |

Files that encode this ([ADR-0010](../adr/0010-node-and-pnpm-versions.md)):

- [`.nvmrc`](../../.nvmrc) — `24`. Version managers (nvm, fnm) and CI read it.
- [`package.json`](../../package.json) `"engines": { "node": ">=22.12.0" }` — the minimum we
  support. 23.6.1 satisfies it; we simply avoid Node-24-only APIs.
- [`.npmrc`](../../.npmrc) `engine-strict=true` — makes `pnpm install` **fail** on an
  unsupported Node instead of warning, so problems surface immediately.

---

## 2. Packages, npm and pnpm

### Packages and `package.json`

A **package** is a folder with a `package.json` describing it: name, version, scripts, and
**dependencies** (other packages it needs, from the public npm registry).

```jsonc
{
  "name": "wms",
  "private": true,                 // never publish this to npm by accident
  "type": "module",                // .js files use modern `import`/`export` (ES modules)
  "packageManager": "pnpm@12.31.0",// exact package-manager version for everyone
  "scripts": { "lint": "eslint ." },// `pnpm lint` runs this
  "devDependencies": { ... }        // tools needed to develop, not to run in production
}
```

- **dependencies** ship to production (express, pg). **devDependencies** are build/test tools
  (typescript, eslint). Production images install only `dependencies` → smaller and safer.
- Versions use **semver** `MAJOR.MINOR.PATCH`: major = breaking, minor = feature, patch = fix.
  `^9.1.0` means "≥ 9.1.0 but < 10".

### The lockfile

`package.json` says "eslint ^9". The **lockfile** (`pnpm-lock.yaml`) records the _exact_
version of every package and sub-dependency that was installed (often 500+). Committing it
means your laptop, CI and production install **byte-identical** trees. CI runs
`pnpm install --frozen-lockfile`, which fails if the lockfile is out of date rather than
silently resolving new versions. Never edit it by hand.

### Why pnpm instead of npm or Yarn

|            | npm                                                                                      | Yarn                  | **pnpm**                                                                        |
| ---------- | ---------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| Disk       | Copies every package into every project                                                  | Similar (or PnP mode) | One global **content-addressed store**; projects get hard links → fast, tiny    |
| Strictness | Flat `node_modules`: code can import packages it never declared ("phantom dependencies") | Varies                | Strict: you can only import what you declared → bugs found locally, not in prod |
| Monorepo   | Workspaces (basic)                                                                       | Workspaces            | Workspaces + `--filter` + `pnpm deploy` (used for our Docker build)             |

### Workspaces = our monorepo

[`pnpm-workspace.yaml`](../../pnpm-workspace.yaml) lists folders that are packages:

```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

From Phase 1, `apps/api/package.json` will declare `"@wms/shared": "workspace:*"`. pnpm then
**symlinks** `packages/shared` into the API's `node_modules` — edits to shared code are seen by
both apps instantly, no publishing. Useful commands:

```powershell
pnpm install                       # install everything for all packages
pnpm --filter @wms/api dev         # run a script in one package only
pnpm -r test                       # run "test" in every package (-r = recursive)
pnpm --filter @wms/api add express # add a dependency to one package
```

The root `package.json` scripts (`lint`, `typecheck`, `test`, `check`) fan out across
packages, so `pnpm check` is the single command that tells you "is the repo healthy?" — the
same command CI runs.

### Corepack note (this laptop)

Node ships a tool called **Corepack** that reads `packageManager` and downloads that pnpm
automatically. The Corepack bundled with Node 23.6.1 has an outdated signing key and fails
("Cannot find matching keyid"), so on this laptop pnpm was installed globally with npm instead.
The `packageManager` field still documents the exact version for every other machine.

---

## 3. TypeScript

### What it is

**TypeScript** is JavaScript plus a **static type system**. You write `.ts` files; the
TypeScript compiler (`tsc`) checks types and then _erases_ them to plain JavaScript that Node or
the browser runs. Types exist only at development time — zero runtime cost.

```ts
function allocate(onHand: number, allocated: number, qty: number): number {
  return onHand - allocated - qty;
}
allocate('9', 2, 1); // ❌ compile error: string is not a number — caught before running
```

### Why it matters for an enterprise codebase

- Refactoring is safe: rename a field in the shared schema and the compiler lists every place in
  the API **and** the React app that must change.
- The editor autocompletes and documents everything.
- Whole classes of bugs (`undefined is not a function`, misspelled properties) disappear.

**Important limit:** types are erased at runtime. Data arriving from outside (HTTP bodies, env
vars, CSV files, DB rows) is _not_ checked by TypeScript. That is why we pair it with **Zod**,
which validates at runtime and _produces_ the TypeScript type (chapter 04).

### Our `tsconfig.base.json`, flag by flag

[`tsconfig.base.json`](../../tsconfig.base.json) is shared; each app's `tsconfig.json` will
`extends` it and add its own bits (e.g. DOM types for the web app).

| Flag                                                                    | What it does                                                             | Bug it prevents                                          |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- |
| `target: ES2023`, `lib: ES2023`                                         | Emit and allow modern JavaScript                                         | Unneeded down-compilation                                |
| `module/moduleResolution: NodeNext`                                     | Follow Node's real ES-module rules                                       | Imports that work in the editor but fail at runtime      |
| `verbatimModuleSyntax`                                                  | Type-only imports must say `import type`                                 | Accidental runtime imports / circular loads              |
| `isolatedModules`                                                       | Each file compilable alone                                               | Breakage with fast transpilers (Vite, tsx, esbuild)      |
| `strict`                                                                | Turns on the full strict family (`strictNullChecks`, `noImplicitAny`, …) | `null`/`undefined` crashes, untyped values               |
| `noUncheckedIndexedAccess`                                              | `arr[0]` is typed `T \| undefined`                                       | Reading a missing array element / map key                |
| `exactOptionalPropertyTypes`                                            | `{ a?: string }` cannot be explicitly `undefined`                        | Subtle "missing vs undefined" bugs in PATCH bodies       |
| `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` | Explicitness                                                             | Forgotten return / switch case — vital in state machines |
| `noUnusedLocals/Parameters`                                             | Unused code is an error                                                  | Dead code piling up                                      |
| `useUnknownInCatchVariables`                                            | `catch (e)` is `unknown`                                                 | Assuming every thrown thing is an `Error`                |
| `declaration`, `sourceMap`                                              | Emit `.d.ts` + maps                                                      | Shared package types; readable stack traces              |

These are stricter than a default project on purpose: they are cheap to adopt on day one and
very expensive to retrofit into 100k lines later.

---

## 4. ESLint — finding bugs and enforcing rules

### What it is

**ESLint** parses code and runs **rules** over it. TypeScript checks _types_; ESLint checks
_patterns_ — things that type-check but are bugs or violate team rules.

### Our config: [`eslint.config.js`](../../eslint.config.js)

ESLint 9 uses a **flat config**: an array of objects applied in order.

1. `ignores` — generated output (dist, coverage, migrations) is never linted.
2. `js.configs.recommended` — core JavaScript bug rules.
3. `tseslint.configs.recommended` — TypeScript-aware rules.
4. Our rules:
   - `no-console: error` → app code must use the structured logger (pino). `console.log` lines
     are unsearchable, unleveled, and can leak data.
   - `@typescript-eslint/consistent-type-imports` → pairs with `verbatimModuleSyntax`.
   - `no-unused-vars` (with `_` escape hatch), `eqeqeq` (`===` only), `prefer-const`.
5. `eslint-config-prettier` last → disables formatting rules so ESLint and Prettier never fight.

In Phase 1 the web app adds React-specific rules (hooks rules, refresh) to this same file.

---

## 5. Prettier and EditorConfig — formatting

**Prettier** reformats code to one canonical style. Nobody argues about commas or quotes in
code review; diffs only show real changes. Config: [`.prettierrc.json`](../../.prettierrc.json)
(single quotes, semicolons, trailing commas, 100-char lines, LF line endings).
[`.prettierignore`](../../.prettierignore) skips generated files and the lockfile.

**EditorConfig** ([`.editorconfig`](../../.editorconfig)) is a cross-editor standard for the
basics (UTF-8, LF, 2-space indent, final newline) so even files Prettier doesn't handle are
consistent.

**VS Code** ([`.vscode/settings.json`](../../.vscode/settings.json)) formats on save and applies
ESLint fixes on save; [`.vscode/extensions.json`](../../.vscode/extensions.json) prompts you to
install the recommended extensions (ESLint, Prettier, Tailwind, Mermaid preview for these docs,
Vitest, Playwright, Postman).

Commands:

```powershell
pnpm format         # rewrite files
pnpm format:check   # CI: fail if anything is unformatted
pnpm lint           # CI: fail on rule violations
pnpm lint:fix       # auto-fix what can be fixed
```

---

## 6. Git — and line endings

### Repo-local identity

Git stamps each commit with `user.name`/`user.email`. Config has levels: **system → global
(your user) → local (this repo)**; the most specific wins. On this laptop the **global**
identity is the company account, and this repo has a **local** override with the personal
account:

```powershell
git config --show-origin user.email   # inside wms-demo → file:.git/config  (personal)
git config --global user.email        # everywhere else → company (unchanged)
```

Only `.git/config` of this repo was changed; nothing global.

### `.gitattributes` and why LF matters

Windows traditionally ends lines with `CRLF` (`\r\n`), Linux/macOS with `LF` (`\n`). Our code
runs on Linux in containers, CI and Render. Mixed endings cause noisy diffs and real failures
(e.g. a shell script with `\r` won't run in a Linux container). [`.gitattributes`](../../.gitattributes)
`* text=auto eol=lf` stores and checks out every text file with LF on every OS.

### `.gitignore` — what must never be committed

[`.gitignore`](../../.gitignore) excludes `node_modules`, build output, logs and — most
importantly — **`.env` files** (secrets) and **database dumps** (may contain client data).
Only `*.env.example` templates, with placeholder values, are committed. A leaked secret in Git
history is permanent: even after deletion it remains in old commits and must be rotated.

---

## 7. Environment templates

- [`apps/api/.env.example`](../../apps/api/.env.example) — every variable the API needs,
  documented, with placeholders. Each machine copies it to `apps/api/.env` and fills real values.
- [`.env.example`](../../.env.example) — variables for `docker-compose.yml` (personal laptop).

From Phase 1, the API validates these at startup with Zod and **refuses to start** if one is
missing or malformed ("fail fast"). Finding a typo in `DATABASE_URL` at boot is far better than
finding it at the first customer request.

---

## At 1,000 clients

| Concern                    | What holds up                                                                               | What changes                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Node                       | Stateless API processes scale horizontally; use all CPU cores by running several containers | Move CPU-heavy work (PDF, CSV import, reports) to background workers so the event loop stays free |
| pnpm monorepo              | Scales to hundreds of packages                                                              | Add Turborepo/Nx for task caching; CODEOWNERS for team ownership                                  |
| TypeScript strictness      | Becomes _more_ valuable with more developers                                                | Nothing — this is why we start strict                                                             |
| Lint/format                | Same                                                                                        | Add custom lint rules for our own patterns (e.g. "repo functions must take `orgId`")              |
| Lockfile + version pinning | Essential for reproducible builds                                                           | Automated dependency updates (Renovate/Dependabot) + security scanning in CI                      |
| Secrets in `.env`          | Fine for dev                                                                                | Production secrets in a secret manager (Render/Doppler/AWS Secrets Manager) with rotation         |

---

### Self-check

1. Why can one Node process serve many requests at once, and what kind of code breaks that?
2. What is the difference between `package.json` and `pnpm-lock.yaml`, and why commit both?
3. TypeScript says a request body is `{ qty: number }`. Why can't we trust that at runtime?
4. Which file would you change to forbid `any` across the whole repo?
5. Why does the repo force LF line endings when you develop on Windows?
