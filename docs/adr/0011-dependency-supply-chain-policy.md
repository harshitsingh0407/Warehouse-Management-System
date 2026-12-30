# ADR-0011: Dependency supply-chain policy

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

An app like ours pulls in hundreds of third-party packages. Real-world attacks hijack a popular
package and publish a malicious version that runs code on `npm install` (install scripts) or at
runtime. Such versions are usually detected and removed within hours or days.

pnpm 12 ships two protections, and both triggered during Phase 1:

1. **Install scripts are blocked** unless a package is explicitly allowed (`esbuild` needed one).
2. **Very recently published versions are refused** (`minimumReleaseAge`). We had asked for
   `@tanstack/react-query@5.108.11`, published that morning; pnpm silently added an exclusion
   to let it through.

## Decision

- Keep both protections **on**.
- Allow install scripts only for named packages in `pnpm-workspace.yaml` → `allowBuilds`, each
  with a comment saying why. Today: `esbuild` (downloads its native binary).
- **Never** add `minimumReleaseAgeExclude` entries to get a brand-new version. Choose the
  previous release instead (we pinned `^5.108.10`). The auto-added exclusion was removed and the
  lockfile rebuilt from a fresh, policy-compliant resolution.
- Commit the lockfile; CI installs with `--frozen-lockfile`, and pnpm verifies the lockfile
  against the policies.

## Consequences

- Good: a freshly hijacked release can't reach our machines or images; every package that runs
  code at install time is a reviewed, documented decision.
- Trade-off: we are typically a day or two behind the newest patch releases. For an urgent
  security fix we can make a deliberate, documented exception.
- At 1,000 clients: add automated dependency update PRs (Renovate/Dependabot) that respect the
  age policy, vulnerability scanning (`pnpm audit`, SCA) and SBOM generation in CI.
