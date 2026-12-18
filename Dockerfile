# syntax=docker/dockerfile:1.7

# Single production image for OnEHR: the API serves the built SPA from
# WEB_DIST_DIR, so one image backs both apps. The dev stack uses
# Dockerfile.api and docker-compose.yml.

# Base stage: shared Node 22 + openssl for Prisma.
FROM node:22-slim AS base
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Build stage: every workspace, the Prisma client, apps/api and apps/web.
FROM base AS build
COPY . .
RUN npm ci --no-audit --no-fund
RUN npx prisma generate --schema=apps/api/prisma/schema.prisma
RUN npm run build --workspace=core
RUN npm run build:lib --workspace=react-form-builder2
RUN npm run build:packages
RUN npm run build --workspace=openehr-architect-mcp && npm run build --workspace=formbuilder-mcp-server
RUN cd apps/api && npm run build
RUN VITE_API_URL=/ npm run build --workspace=web

# Runtime stage: full /app tree (node_modules, built packages, api, web).
FROM base AS runtime
COPY --from=build /app /app
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION \
    NODE_ENV=production \
    PORT=3001 \
    WEB_DIST_DIR=/app/apps/web/dist \
    DATA_DIR=/app/data
RUN mkdir -p /app/data
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "const port = process.env.PORT || 3001; fetch('http://127.0.0.1:' + port + '/api/health/ready', { redirect: 'manual' }).then(response => process.exit(response.status === 200 ? 0 : 1), () => process.exit(1))"]
# Startup applies the versioned upgrade path (scripts/db-upgrade.mjs apply,
# manifest-checked and guarded) before the API starts. A migration that is
# rejected or does not verify aborts the container before the API starts, so
# the platform rolls back to the previous image instead of running against a
# half-migrated database. Schema pushes are gone from startup.
CMD ["sh", "scripts/start-app.sh"]
