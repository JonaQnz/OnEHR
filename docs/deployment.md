# Deployment

OnEHR ships as **one image** built from the root `Dockerfile`. The API
serves the built SPA from `WEB_DIST_DIR`, so there is no separate web
container in TEST/PROD. Each environment is a compose project started from
the shared `compose.yaml`:

```bash
IMAGE=onehr:<sha> HOST_PORT=18114 APP_ENV=test \
  docker compose -f compose.yaml -p onehr-test up -d
```

The dev stack (`Dockerfile.api` + `docker-compose.yml`) is unchanged and unrelated to deployment.

## Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `IMAGE` | Image tag to run | `onehr:dev` |
| `HOST_PORT` | Loopback host port for the app (**required**) | - |
| `APP_ENV` | Environment label (`test`/`production`) | `test` |
| `ONEHR_DB_PASSWORD` | Postgres password for the app and db service | `onehr-internal` |
| `WEB_ORIGIN` | Allowed browser origin (CORS) | empty |
| `EHRBASE_URL` | EHRbase base URL | empty |
| `FORMS_BOOTSTRAP_ADMIN_USERNAME` | Initial admin username | `admin` |
| `FORMS_BOOTSTRAP_ADMIN_PASSWORD` | Initial admin password (secret) | empty |
| `AID_NOTIFY_TOKEN` | AI Dev Home notification token (secret) | empty |
| `OPENROUTER_API_KEY` | OpenRouter key for app LLM calls (secret) | empty |

Credentials come from the CI/CD environment only; never commit them.

## TEST/PROD isolation

TEST and PROD are separate compose projects, so their containers, networks
and named volumes cannot collide:

| | TEST | PROD |
| --- | --- | --- |
| Branch | `develop` | `main` |
| Compose project | `onehr-test` | `onehr-prod` |
| Loopback port | `18114` | `18115` |
| Volumes | `onehr-test_pgdata`, `onehr-test_app_data` | `onehr-prod_pgdata`, `onehr-prod_app_data` |

Only the app publishes a port, bound to `127.0.0.1` (the platform proxies
it). The db has no host port and is reachable only on the compose project
network, which is why the internal default password is acceptable; set
`ONEHR_DB_PASSWORD` in the CI/CD environment to override it. Production
deploys require approval (`requires_approval: true`).

## Migration policy

On start the container runs `prisma db push --skip-generate` **without**
`--accept-data-loss`. The schema is applied only if it does not require
dropping data. If the push fails, the container exits and the deployment is
considered failed: roll back to the previous image (the platform keeps the
last 3 artifacts) instead of forcing the migration.

## Versioned database upgrades

This section defines how a database moves onto the versioned Prisma history
(`apps/api/prisma/migrations`). **Startup is unchanged in this package**: the
container still runs `prisma db push` as described above. The upgrade path is
explicit, guarded and proven with a throwaway Postgres; a later change may
switch startup to `prisma migrate deploy` once every environment has been
adopted.

### Effective history and prerequisites

`apps/api/prisma/upgrade-manifest.json` (version 1) pins the effective order
and a SHA-256 checksum per `migration.sql`. Only top-level migration folders
with a direct `migration.sql` are effective. The nested duplicate
`20260901000000_integration_call_logs/20260901000000_integration_call_logs/`
is not read by Prisma and is not part of the history.

| Migration | Prerequisite / effect |
| --- | --- |
| `20260730000000_baseline` | Creates `forms`, `templates`, `composition_sessions`, `form_sessions` (with `mode`/`status` as `TEXT`) and `patients`; creates `CompositionSessionStatus` and `PatientOrigin`. Generated from `apps/api/prisma/baseline/schema.prisma`. |
| `20260731000000_form_session_enums` | Requires the baseline `form_sessions` with text `mode`/`status`; creates `FormSessionMode`/`FormSessionStatus` and converts the columns. |
| `20260801000000_aql_function_context` | Requires `form_sessions`; adds `runtime_context`, creates `aql_functions`. |
| `20260801010000_code_functions` | Creates `code_functions`. |
| `20260802000000_application_auth` | Creates the auth tables and `UserStatus`/`ApplicationRole`. |
| `20260805000000_data_widgets` | Creates `data_widgets`. |
| `20260825000000_clinical_editing_lifecycle` | Requires `form_sessions`; adds lifecycle/change columns and enums, backfills existing sessions. |
| `20260826000000_composition_version_history` | Creates `composition_version_events`. |
| `20260826010000_clinical_transactions` | Creates `clinical_transactions` and `clinical_transaction_operations`. |
| `20260827000000_clinical_transaction_atomic_fallback` | Requires `clinical_transactions`; adds the `partial` enum value and `atomic`. |
| `20260831000000_composition_repeatable_blocks` | Requires `composition_sessions`; adds `child_session_groups`. |
| `20260901000000_integration_call_logs` | Creates `integration_call_logs` and `IntegrationProtocol`. |
| `20260903000000_fhir_debug_verification` | Requires `patients` and `integration_call_logs`; adds `fhir_patient_id`, `form_id`, `session_id`. |
| `20260904000000_schema_parity` | Requires `aql_functions`, `composition_sessions`, `clinical_transactions`; guarded reconciliation of objects that only ever existed via `db push`: `aql_functions.ehrbase_version`, the `composition_sessions.mode` enum conversion and the full unique-index name. |

New migrations must be added to the manifest (name order plus
`sha256sum` checksum). `node scripts/db-upgrade.mjs manifest` fails when a
folder and the manifest disagree.

### Supported states

`node scripts/db-upgrade.mjs plan|apply --database-url <url>` recognises:

| State | Detection | Action |
| --- | --- | --- |
| `EMPTY` | No tables in `public` | Apply baseline plus every migration. |
| `LEGACY_BASELINE` | No `_prisma_migrations`; schema diff to `baseline/schema.prisma` is empty | Guard, mark the baseline applied, deploy the remaining history. |
| `LEGACY_CURRENT` | No `_prisma_migrations`; schema diff to `schema.prisma` is empty (a `db push` deployment) | Guard, then mark the whole history applied without executing DDL. |
| `TRACKED` | `_prisma_migrations` is a checksum-verified prefix of the manifest, with no unfinished or rolled-back rows | Deploy only the pending migrations; a completed history must match `schema.prisma` exactly. |
| `UNKNOWN` | Partial, divergent or reordered history, checksum drift, schema that is neither baseline nor current, or schema drift/ahead of the history | Reject with exit code 2 and change nothing. |

The baseline guard runs immediately before any `prisma migrate resolve
--applied`: it re-checks that `_prisma_migrations` is still absent and that
the schema still equals the expected target. The only credentials accepted
are the explicit `--database-url` argument; there is no fallback to
`DATABASE_URL` or an environment file, and the URL is never printed. Never
point it at `onehr-test` or `onehr-prod`.

`apps/api/prisma/baseline/schema.prisma` and the baseline migration are frozen
inputs. A legacy database that matches neither that baseline nor the current
schema is deliberately `UNKNOWN`; let the unchanged startup `db push` bring it
to the current schema first, then adopt it as `LEGACY_CURRENT`.

Exit codes: `0` supported/applied, `2` rejected (unknown state), `3`
post-upgrade verification failed, `1` usage or tooling error. After every
apply the script runs `prisma migrate diff` against `schema.prisma`; a
remaining difference is a failure, not a success.

### Reproducible proof

`tests/deploy/db-upgrade.test.js` starts a throwaway PostgreSQL cluster in a
temporary directory (never an existing database), then proves:

- an empty database applies the full history and a second run is a no-op;
- a `db push` database at the current schema is baselined with synthetic rows
  in `forms`, `templates`, `patients`, `composition_sessions`,
  `form_sessions`, `application_users`, `aql_functions` and
  `integration_call_logs` intact;
- a `db push` database at the baseline schema applies the history with rows
  intact and the expected backfill;
- an unknown extra-table schema, a divergent history entry, an unfinished
  (partial) history entry and post-upgrade schema drift are rejected.

Run it with local server binaries (or skip it when they are absent):

```bash
ONEHR_TEST_POSTGRES_BIN=/usr/lib/postgresql/16/bin \
  node --test tests/deploy/db-upgrade.test.js
```

Result on 2026-11-29 with PostgreSQL 16.15: 8 tests, 8 passed, 0 failed.
Without local `initdb`/`pg_ctl`/`postgres` the Postgres cases report
`SKIPPED`; the upgrade path is then not proven, and only the manifest check
runs.

## Backup and restore

```bash
# backup
docker compose -p onehr-test exec -T db pg_dump -U onehr onehr > backup.sql

# restore
docker compose -p onehr-test exec -T db psql -U onehr -d onehr < backup.sql
```

Swap `onehr-test` for `onehr-prod` for production.

## Smoke test

With no dependencies (`fetch` is global on Node >= 18):

```bash
SMOKE_BASE_URL=http://127.0.0.1:18114 SMOKE_WAIT_S=180 node scripts/smoke-test.mjs
```

The steps are:

- optional wait for `/api/health/ready` (up to `SMOKE_WAIT_S` seconds);
- `GET /api/health` (the version must equal `SMOKE_EXPECT_VERSION` when set);
- `GET /api/health/ready`;
- `GET /` (expects `text/html`);
- with `SMOKE_USERNAME` / `SMOKE_PASSWORD`:
  - `GET /api/forms` without a session must give 401/403;
  - `POST /api/auth/login`;
  - `GET /api/auth/me` must report `authenticated: true`;
  - `POST /api/forms` creates a synthetic form named `smoke-synthetic-<timestamp>`;
  - `GET /api/forms/:id` reads it back;
  - `POST /api/forms/:id/delete` cleans it up.

It prints one PASS/FAIL line per step, never prints the password or the
session cookie, and exits 1 on any failure.

## Host proof (test.integration)

The deploy files are `Dockerfile` + `compose.yaml` (described in this file,
`docs/deployment.md`); their tests live in `tests/deploy/` and run with the
unit test command.

`bash scripts/integration-smoke.sh` is the project's acceptance proof. The
AI Dev Home platform runs it automatically in a clean clone of the integration
head before a task closes. Nobody runs it by hand; it needs Docker and
Node >= 18.

- It builds the image of that commit with `--build-arg APP_VERSION=<sha12>`.
- It starts `compose.yaml` as the separate compose project `onehr-proof` on a
  free `127.0.0.1` port. That gives separate containers and volumes, so TEST
  (`onehr-test`) and PROD (`onehr-prod`) are never touched.
- It generates a random bootstrap admin password per run, which is never
  printed and is redacted from the report.
- It runs the smoke flow with `SMOKE_EXPECT_VERSION=<sha12>` and
  `SMOKE_WAIT_S=180`.
- It always removes the stack with `docker compose -p onehr-proof down -v`
  and the image tag.
- It writes `reports/integration-smoke.txt` (commit, result, step lines). The
  platform keeps that file, so `reports/` must never be git-ignored.
