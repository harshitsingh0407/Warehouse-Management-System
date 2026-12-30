# ADR-0007: Netlify + Render + Neon, with a same-origin `/api` proxy

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

The demo must be reachable by clients on the internet at zero cost, using personal accounts only.

## Options considered

- **Frontend:** Netlify, Vercel, Cloudflare Pages — all free for static SPAs. Netlify chosen for
  simple `_redirects`/`netlify.toml` proxy rules.
- **API:** Render (free web service, runs our Docker image, sleeps when idle), Railway / Fly.io
  (free tiers changed or need a card).
- **Database:** Neon (free serverless Postgres 16 with pooling and branching), Supabase.

## Decision

Netlify serves the SPA and proxies `/api/*` to the Render API. Neon hosts Postgres 16. Images
are built in GitHub Actions and pushed to GHCR.

## Consequences

- Good: browser sees one origin → first-party `SameSite=Strict` cookie, no CORS in production.
- Trade-off: Render free tier sleeps after inactivity (first request ~30–60 s). Before a demo we
  wake it (open `/health/ready`) a few minutes early.
- At 1,000 clients: move to paid always-on instances with autoscaling, managed Postgres with
  replicas (Neon paid / AWS RDS), a CDN in front, and multiple regions if clients need it.
  Because the API is a stateless container, this is a hosting change, not a code change.
