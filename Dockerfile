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

FROM node:26.15.0-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS base

FROM base AS build
ARG PNPM_VERSION=12.26.0
RUN npm install --global --ignore-scripts pnpm@${PNPM_VERSION}
WORKDIR /repo

# Dependency layer: only manifests and the lockfile.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/browser-security/package.json packages/browser-security/package.json
COPY packages/content/package.json packages/content/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/learning/package.json packages/learning/package.json
RUN pnpm install --frozen-lockfile --filter @noetelia/server...

COPY tsconfig.base.json ./
# The server consumes the shared content package through its built output (CON-009, ARCHITECTURE.md §3).
COPY packages/content packages/content
# The application serves the knowledge UI with the header profile of this package (SECURITY.md §4.3.2).
COPY packages/browser-security packages/browser-security
COPY apps/server apps/server
RUN pnpm --filter @noetelia/server... build \
 && pnpm --filter @noetelia/server deploy --prod --legacy /out

# The knowledge UI (apps/web, D-041): built here, served by the application on the same origin as
# the API (docs/UX_REQUIREMENTS.md §1). Only static files reach the runtime image.
FROM base AS webbuild
ARG PNPM_VERSION=12.26.0
RUN npm install --global --ignore-scripts pnpm@${PNPM_VERSION}
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/content/package.json packages/content/package.json
RUN pnpm install --frozen-lockfile --filter @noetelia/web...
COPY tsconfig.base.json ./
COPY packages/content packages/content
COPY apps/web apps/web
# The build must contain the document, the nonce placeholder that the server replaces per response
# (docs/SECURITY.md §4.3.4) and the theme bootstrap.
RUN pnpm --filter @noetelia/web run build \
 && test -f apps/web/dist/index.html \
 && grep -q __CSP_NONCE__ apps/web/dist/index.html \
 && test -f apps/web/dist/theme-init.js

FROM base AS runtime
# Runtime hardening of the base image (docs/CI_CD.md §2.2 "Runtime image hardening"):
#  1. Debian security updates newer than the base image's own snapshot are applied from a FIXED
#     snapshot.debian.org timestamp, so the result is reproducible: the same DEBIAN_SNAPSHOT always
#     yields the same packages. Raise it when a fix is needed that the base image lacks (the
#     official Node image is rebuilt only every few days); drop it when the base catches up.
#  2. npm and npx are removed: the application starts with `node` only, and the npm bundled in the
#     base image carries its own copies of tar, undici, brace-expansion, glob and minimatch whose
#     findings are not part of the application. pnpm is used in the build stage only.
ARG DEBIAN_SNAPSHOT=20261211T000000Z
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    { \
      printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/debian/%s\nSuites: trixie trixie-updates\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\n\n' "$DEBIAN_SNAPSHOT"; \
      printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/debian-security/%s\nSuites: trixie-security\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\n' "$DEBIAN_SNAPSHOT"; \
    } > /tmp/snapshot.sources; \
    apt_opts='-o Dir::Etc::SourceParts=/dev/null -o Dir::Etc::SourceList=/tmp/snapshot.sources -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5'; \
    apt-get $apt_opts update; \
    apt-get $apt_opts --yes --no-install-recommends upgrade; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb /tmp/snapshot.sources; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=root:root /out/package.json ./package.json
COPY --from=build --chown=root:root /out/node_modules ./node_modules
COPY --from=build --chown=root:root /out/dist ./dist
# The built knowledge UI, read at start-up from /app/web (WEB_DIR overrides, docs/DEPLOYMENT.md §4).
COPY --from=webbuild --chown=root:root /repo/apps/web/dist ./web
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
      org.opencontainers.image.base.name="docker.io/library/node:26.15.0-slim" \
      org.opencontainers.image.base.digest="sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
