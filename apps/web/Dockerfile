# syntax=docker/dockerfile:1
# -----------------------------------------------------------------------------
# @wms/web image for LOCAL PARITY (compose on the personal laptop). In production
# the static files are served by Netlify instead (Phase 11). Build from the REPO ROOT:
#   podman build -f apps/web/Dockerfile -t wms-web .
# nginx serves the SPA and proxies /api to the API — same shape as Vite dev and Netlify.
# -----------------------------------------------------------------------------
ARG NODE_VERSION=24

FROM docker.io/library/node:${NODE_VERSION}-alpine AS build
RUN npm install -g pnpm@12.31.0 && npm cache clean --force
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter "@wms/web..."
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter "@wms/web..." build

# Unprivileged nginx: runs as non-root, listens on 8080.
FROM docker.io/nginxinc/nginx-unprivileged:1.29-alpine AS runtime
# Files in /etc/nginx/templates get ${VARS} substituted from the environment at startup.
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY apps/web/nginx-security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
ENV API_UPSTREAM=http://api:3000
EXPOSE 8080
