#!/bin/sh
# Production start for OnEHR (Dockerfile CMD).
#
# The container applies the verified versioned upgrade path
# (scripts/db-upgrade.mjs apply) before the API starts. The script exits when
# the upgrade fails, so the API is never started against a database in an
# unknown or half-migrated state; the platform then treats the deployment as
# failed and keeps the previous image.
#
# Exit codes are the ones of scripts/db-upgrade.mjs: 0 applied/no-op,
# 2 rejected (unknown state), 3 post-upgrade verification failed,
# 1 usage or tooling error.

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"

: "${DATABASE_URL:?DATABASE_URL is required to upgrade the database before startup}"

node scripts/db-upgrade.mjs apply --database-url "$DATABASE_URL"

cd apps/api
exec node dist/index.js
