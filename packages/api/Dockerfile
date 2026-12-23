# ── Stage 1: Build ──────────────────────────────────────────────────────────
FROM node:22-slim AS builder

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json ./
COPY packages/api/package.json ./packages/api/
COPY packages/web/package.json ./packages/web/
COPY packages/shared/package.json ./packages/shared/

# --ignore-scripts: better-sqlite3 13 ships prebuilt binaries, but npm would still
# compile it because the package has a binding.gyp, and this image has no Python.
RUN npm ci --ignore-scripts

# Copy source
COPY packages/ ./packages/

# Build API (tsc) + web (vite)
RUN npm run build

# ── Stage 2: Runtime ─────────────────────────────────────────────────────────
FROM node:22-slim

WORKDIR /app

# Production mode is part of the image, not only a Fly secret. Without
# NODE_ENV=production the server starts in dev mode: no auth and no /api prefix.
# Set in this stage only; the build stage above needs dev dependencies.
ENV NODE_ENV=production

# unzip: the Apple Health import (lib/health-xml-parser.ts) streams export.xml
# out of the uploaded zip with `unzip -p`. node:22-slim doesn't ship it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends unzip \
  && rm -rf /var/lib/apt/lists/*

# Install Litestream (x86_64 — Railway runs linux/amd64)
ARG LITESTREAM_VERSION=0.5.12
ADD https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz /tmp/litestream.tar.gz
RUN tar -xzf /tmp/litestream.tar.gz -C /usr/local/bin litestream && rm /tmp/litestream.tar.gz

# Copy built artifacts from builder
COPY --from=builder /app/packages/api/dist ./packages/api/dist
COPY --from=builder /app/packages/web/build ./packages/web/build
COPY --from=builder /app/packages/shared ./packages/shared

# Install production API dependencies only
# All three package.json files needed so npm can resolve the workspace graph
COPY packages/api/package.json ./packages/api/
COPY packages/web/package.json ./packages/web/
COPY packages/shared/package.json ./packages/shared/
COPY package.json package-lock.json ./
RUN npm ci --workspace=packages/api --omit=dev --ignore-scripts

# Config + entrypoint
COPY litestream.yml ./litestream.yml
COPY scripts/docker-entrypoint.sh ./scripts/docker-entrypoint.sh
RUN chmod +x ./scripts/docker-entrypoint.sh

EXPOSE 3001

ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
