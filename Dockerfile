# syntax=docker/dockerfile:1

# ── build ────────────────────────────────────────────────────────────────
# Runs on the machine's own platform, once for every target platform: what it
# produces is JavaScript and static files, the same everywhere, and Node.js
# under emulation is slow and can crash (spec 017).
FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
COPY packages/content/package.json packages/content/
RUN pnpm install --frozen-lockfile

COPY . .
# Reported as `service.version` when telemetry is on (spec 015).
ARG KRITZEL_VERSION=0.0.0
ENV KRITZEL_VERSION=${KRITZEL_VERSION}
RUN pnpm build

# ── runtime ──────────────────────────────────────────────────────────────
# The server is one bundled file; the image carries no node_modules.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# Apply Alpine OS security patches (e.g. busybox/openssl/zlib) even before
# upstream Node base-image rebuilds catch up, without running Node.js under emulation.
# Two passes handle apk-tools self-upgrade under QEMU arm64, where the first pass
# may exit after upgrading apk-tools without applying remaining package updates.
RUN apk upgrade --no-cache && apk upgrade --no-cache

# The server is `node main.js` and nothing else. The package managers of the
# base image are never run here, and their modules are where the image scan
# finds vulnerabilities (spec 017), so they do not ship.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=build /app/apps/server/dist ./
COPY --from=build /app/apps/web/dist ./web

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" || exit 1
CMD ["node", "main.js"]
