# Noetelia application image (docs/DEPLOYMENT.md §2, §3).
#
# Minimal image so that `compose.yaml` can build and run the application. Multi-architecture
# publication, image scanning and release tagging belong to the container/release workflow card
# (issue #6) and extend this file.
#
# Build:  docker build -t noetelia .
# The image contains no configuration or secrets; everything is supplied at runtime
# (docs/DEPLOYMENT.md §4, NFR-SEC-008).

ARG NODE_VERSION=26.12.1

FROM node:${NODE_VERSION}-slim AS build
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

FROM node:${NODE_VERSION}-slim AS runtime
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
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
