# 09 — Containers: Docker / Podman, images, compose

> Sections 1–4 written in Phase 1 (files exist, **not yet run** — this laptop has no container
> runtime). Verified on the personal laptop in Phase 0b; that run's results get added here.

---

## 1. What a container is

A **container** is a normal process that the OS isolates: it sees its own filesystem, network
and process list. An **image** is the read-only template the container starts from: a minimal
Linux filesystem + Node + our compiled code + its dependencies, built in **layers**.

Why bother?

- **"Works on my machine" disappears:** the image is identical on the personal laptop, CI and
  Render. Windows vs Linux differences (paths, line endings, native binaries) stop mattering.
- **Deployable unit:** Render runs our image as-is; scaling = running more copies.

**Docker vs Podman:** same image format (OCI) and nearly identical commands. Podman is
daemonless and rootless by default; `podman compose` reads the same `docker-compose.yml`.

---

## 2. The API image — [`apps/api/Dockerfile`](../../apps/api/Dockerfile)

**Multi-stage build:**

```mermaid
flowchart LR
  subgraph build["stage: build (big, thrown away)"]
    M[copy manifests] --> I["pnpm install --frozen-lockfile<br/>(cached layer)"]
    I --> S[copy sources] --> B["pnpm build<br/>shared + api"] --> D["pnpm deploy --prod /out<br/>api + prod deps + built shared"]
  end
  subgraph runtime["stage: runtime (small, shipped)"]
    R["node:24-alpine<br/>+ /out<br/>USER node"]
  end
  D --> R
```

| Technique                                    | Why                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------- |
| Build context = repo root                    | The API needs `packages/shared` and the root lockfile (monorepo)     |
| Copy manifests before sources                | Dependency layer is reused until a `package.json`/lockfile changes   |
| `--frozen-lockfile`                          | Exactly the versions tested in CI                                    |
| `pnpm deploy --prod`                         | Self-contained folder with only runtime deps (no TypeScript, Vitest) |
| Separate runtime stage                       | Compilers and dev deps never ship → smaller, fewer vulnerabilities   |
| `USER node`                                  | A compromise of the app doesn't get root inside the container        |
| `CMD ["node", "dist/server.js"]` (exec form) | Node is PID 1 and receives `SIGTERM` → our graceful shutdown runs    |
| `HEALTHCHECK` on `/health/live`              | The runtime can restart a hung container                             |
| `.dockerignore`                              | Never sends `node_modules`, `.env` secrets or `.git` into the build  |

`pnpm deploy` was tested on this laptop: the output folder contains `dist/` and exactly the 10
runtime packages (+ built `@wms/shared`), and `node dist/server.js` serves `/health/*`.

## 3. The web image — [`apps/web/Dockerfile`](../../apps/web/Dockerfile)

Builds the static SPA, then serves it from **unprivileged nginx** with
[`nginx.conf.template`](../../apps/web/nginx.conf.template): `/api/*` proxied to the API
container, hashed `/assets/*` cached for a year, `index.html` never cached, and unknown paths
fall back to `index.html` (client-side routing). Production uses Netlify for this instead; the
image exists for local parity.

## 4. Compose — [`docker-compose.yml`](../../docker-compose.yml)

```mermaid
flowchart LR
  B[Browser] -->|":8080"| W[web nginx]
  W -->|"/api → api:3000"| A[api]
  A -->|"db:5432"| D[(db postgres:16)]
```

- Services find each other by **name** (`db`, `api`) via compose's internal DNS.
- `depends_on: condition: service_healthy` — the API starts only after Postgres answers.
- A one-shot **`migrate`** service (same image, command `node dist/cli/migrate.js`) applies
  migrations and exits; `api` waits for `service_completed_successfully`. That's the same
  "migrate, then roll out" order Render uses with a pre-deploy command. The image contains
  `drizzle/` (SQL files) next to `dist/`.
- Seed once: `podman compose run --rm api node dist/cli/seed.js` (uses `SEED_USER_PASSWORD`).
- Ports bound to `127.0.0.1` — nothing exposed to the network.
- Postgres data lives in the named volume `wms-pgdata` (survives `compose down`; removed by
  `compose down -v`).
- Secrets come from a git-ignored `.env` next to the compose file.

## 5. Phase 0b checklist (personal laptop)

1. Install Podman Desktop (or Podman + podman-compose) and Node 24, pnpm 12.31.0.
2. Clone the repo from GitHub (personal account).
3. `cp .env.example .env`, set `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `SEED_USER_PASSWORD`.
4. `podman compose up -d --build` → `migrate` exits 0 → seed once (above) → open
   `http://localhost:8080/status` (API Reachable, Database Up) → sign in at `/login`.
5. `podman compose stop api` → status page shows Unreachable; `start` → recovers.
6. `podman compose logs api` → JSON logs; confirm graceful shutdown lines on stop.

## 6–7. Later

6. Image hygiene: pinned digests, vulnerability scanning in CI, SBOM (Phase 10).
7. Push to GHCR and deploy on Render (Phase 11).

---

## At 1,000 clients

Containers are the unit of scale: an orchestrator (Render autoscaling, AWS ECS, Kubernetes)
runs N copies of the same API image behind a load balancer, uses `/health/ready` to route
traffic and `/health/live` to restart, and rolls out new versions gradually. Add image signing
and provenance (supply-chain security) and run background workers from the **same image** with
a different command.

### Self-check

1. Why is the build context the repo root instead of `apps/api`?
2. What would be wrong with `CMD npm start` (shell form) for graceful shutdown?
3. Why copy `package.json` files before the source code?
4. Why does the runtime stage not contain TypeScript?
