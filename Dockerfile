# Noetelia application image (docs/DEPLOYMENT.md §2, §3; docs/CI_CD.md §3, §6).
#
# Multi-stage, runs as the unprivileged `node` user, base image pinned by digest (D-058). The
# image contains no configuration or secrets; everything is supplied at runtime
# (docs/DEPLOYMENT.md §4, NFR-SEC-008). It builds for linux/amd64 and linux/arm64 (D-010): the
# CI builds each architecture natively on its own runner, so nothing here may assume one.
#
# Build:  docker build -t noetelia .
# CI and release builds also pass VERSION, REVISION and CREATED (derived from the commit by
# `node scripts/release-lib.js meta`) so that the OCI labels carry the application version and the
# source commit (PRC-CI-010).
#
# The base is the multi-architecture index digest. Update tag, digest and the base labels below
# together (bot PR flow). The tag is kept for readability and update tooling; the digest is
# authoritative.

FROM node:26.12.1-slim@sha256:94816674c62774da0d099a947bf4613b9e1972a2733abd0d0cd80e795f8411d0 AS base

FROM base AS build
ARG PNPM_VERSION=12.26.0
RUN npm install --global --ignore-scripts pnpm@${PNPM_VERSION}
WORKDIR /repo

# Dependency layer: only manifests and the lockfile.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/content/package.json packages/content/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/learning/package.json packages/learning/package.json
RUN pnpm install --frozen-lockfile --filter @noetelia/server...

COPY tsconfig.base.json ./
COPY apps/server apps/server
RUN pnpm --filter @noetelia/server build \
 && pnpm --filter @noetelia/server deploy --prod --legacy /out

FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=root:root /out/package.json ./package.json
COPY --from=build --chown=root:root /out/node_modules ./node_modules
COPY --from=build --chown=root:root /out/dist ./dist
# Mount points of the declared volumes (docs/DEPLOYMENT.md §3), owned by the runtime user so that
# fresh named volumes inherit writable ownership.
RUN mkdir -p /data/media /data/backups && chown node:node /data/media /data/backups
# Owner CLI (D-036): `docker compose exec app noetelia auth setup|recover`.
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/noetelia \
 && chmod 0755 /usr/local/bin/noetelia

# Build metadata is declared last so that a new commit does not invalidate the layers above.
# The defaults mark a local build; CI passes the real values.
ARG VERSION=0.0.0-local
ARG REVISION=unknown
ARG CREATED=1970-01-01T00:00:00Z
LABEL org.opencontainers.image.title="Noetelia" \
      org.opencontainers.image.description="Noetelia learning system: application server" \
      org.opencontainers.image.url="https://github.com/NicoTM77/Noetelia" \
      org.opencontainers.image.source="https://github.com/NicoTM77/Noetelia" \
      org.opencontainers.image.documentation="https://github.com/NicoTM77/Noetelia/blob/main/docs/DEPLOYMENT.md" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.vendor="Noetelia" \
      org.opencontainers.image.base.name="docker.io/library/node:26.12.1-slim" \
      org.opencontainers.image.base.digest="sha256:94816674c62774da0d099a947bf4613b9e1972a2733abd0d0cd80e795f8411d0" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
