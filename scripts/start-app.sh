#!/bin/sh
# Production start for OnEHR (Dockerfile CMD).
#
# The container applies the verified versioned upgrade path
# (scripts/db-upgrade.mjs apply --startup) before the API starts. The script
# exits when the upgrade fails, so the API is never started against a database
# in an unknown or half-migrated state; the platform then treats the deployment
# as failed and keeps the previous image.
#
# --startup rejects a legacy (db push) database with exit 2 before any migrate
# resolve/deploy: adoption of a legacy database is a deliberate one-shot
# `apply --database-url <url>` operation, never an implicit side effect of a
# deploy.
#
# Exit codes are the ones of scripts/db-upgrade.mjs: 0 applied/no-op,
# 1 usage or tooling error, 2 rejected (legacy or unknown state, nothing was
# changed), 3 unverified upgrade outcome after a mutation was attempted or
# final schema verification failed.

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"

: "${DATABASE_URL:?DATABASE_URL is required to upgrade the database before startup}"

node scripts/db-upgrade.mjs apply --startup --database-url "$DATABASE_URL"

cd apps/api
exec node dist/index.js
