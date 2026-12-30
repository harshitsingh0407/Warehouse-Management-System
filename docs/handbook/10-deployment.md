# 10 — Deployment: CI/CD, Netlify, Render, Neon

> 🟡 **Outline.** The CI workflow exists since Phase 1 ([`ci.yml`](../../.github/workflows/ci.yml):
> format, lint, typecheck, tests with Postgres 16, build, Docker image builds); it runs once the
> repo is on GitHub. This chapter is completed in Phase 11.
> All accounts are **personal** (GitHub `harshitsingh0407`, Neon, Render, Netlify).

## Planned sections

1. **CI/CD concepts:** pipelines, jobs, artifacts, environments, secrets.
2. **Our GitHub Actions workflow:** install (frozen lockfile) → format/lint/typecheck → tests
   with a Postgres service → build → Playwright → build & push API image to GHCR.
   Path filters so docs-only changes don't deploy.
3. **Netlify:** base dir `apps/web`, build command, `/api/*` proxy rule, SPA fallback.
4. **Render:** Docker service from `apps/api/Dockerfile`, env vars, health check path, free-tier
   sleep and wake-up before demos.
5. **Neon:** project, database, pooled connection string, running migrations on deploy,
   branching for previews.
6. **Release order:** migrate → deploy API (backward compatible) → deploy web.
7. **Rollback** and incident basics.
8. **At 1,000 clients:** staging environment, preview deployments, blue/green or canary,
   infrastructure as code, SLOs and on-call.
