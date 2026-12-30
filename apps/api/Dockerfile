# syntax=docker/dockerfile:1
# -----------------------------------------------------------------------------
# @wms/api production image. Build from the REPO ROOT (monorepo context):
#   podman build -f apps/api/Dockerfile -t wms-api .
# Multi-stage: the final image contains only Node + compiled JS + prod dependencies.
# -----------------------------------------------------------------------------
ARG NODE_VERSION=24

# ---- base: Node + pinned pnpm ----
FROM docker.io/library/node:${NODE_VERSION}-alpine AS base
RUN npm install -g pnpm@12.31.0 && npm cache clean --force
WORKDIR /repo

# ---- build: install, compile, and assemble a self-contained deploy folder ----
FROM base AS build
# 1. Manifests first: this layer (dependency install) is cached until a manifest changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter "@wms/api..."
# 2. Sources, then build shared + api (the "..." means "and its workspace dependencies").
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter "@wms/api..." build
# 3. Copy api + production node_modules (incl. built @wms/shared) into /out.
RUN pnpm --filter @wms/api deploy --prod /out

# ---- runtime: minimal, non-root ----
FROM docker.io/library/node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
# SQL migrations, applied by `node dist/cli/migrate.js` (compose "migrate" job / Render pre-deploy)
COPY --from=build --chown=node:node /out/drizzle ./drizzle
# Demo master data CSVs, loaded by `node dist/cli/seed.js` (hosted demo only, Phase 11)
COPY --from=build --chown=node:node /out/seed-data ./seed-data
# Never run as root inside the container.
USER node
EXPOSE 3000
# Container-level liveness probe (Render uses its own HTTP check on /health/ready).
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" >/dev/null || exit 1
# Exec form: node is PID 1 and receives SIGTERM directly → graceful shutdown in server.ts.
CMD ["node", "dist/server.js"]
