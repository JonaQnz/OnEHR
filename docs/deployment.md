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

The app image checks `GET /api/health/ready` on its internal `PORT`. The probe requires HTTP 200, which means the API is accepting requests and can query PostgreSQL. Docker allows a 60-second startup grace period for database upgrades.

## Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `IMAGE` | Image tag to run | `onehr:dev` |
| `HOST_PORT` | Loopback host port for the app (**required**) | - |
| `APP_ENV` | Environment (`test`/`production`, **required**). `test` creates the known account `admin`/`admin` on an empty database and uses the TEST EHRbase | - |
| `ONEHR_DB_PASSWORD` | Postgres password for the app and db service | `onehr-internal` |
| `WEB_ORIGIN` | Allowed browser origin (CORS) | empty |
| `TRUST_PROXY` | Number of reverse proxies in front of the app. The login brake counts the visitor's address, which only the proxies know | `1` |
| `SESSION_COOKIE_SECURE` | `true`: the session cookie always requires HTTPS. `false`: never | empty: required as soon as the browser signs in over HTTPS |
| `SESSION_LIFETIME_MINUTES` | Minutes without activity until a session ends, see [authentication.md](authentication.md) | empty (480) |
| `USER_AUTH_MODE` | `local`, or `platform` for the accounts of the connected platform, see [authentication.md](authentication.md#modes) | empty (`local`) |
| `FORMS_PLATFORM_ADMIN_EMAILS` | Who is always administrator when signing in through a system-connection plugin, see [authentication.md](authentication.md#administrators-from-a-connected-platform) | empty |
| `EHRBASE_URL` | EHRbase base URL | empty |
| `EHRBASE_USER`, `EHRBASE_PASS` | Account for EHRbase (the password is a secret) | empty |
| `FORMS_BOOTSTRAP_ADMIN_USERNAME` | Initial admin username | `admin` |
| `FORMS_BOOTSTRAP_ADMIN_PASSWORD` | Initial admin password (secret) | empty (TEST only: `admin`; PROD requires 12+ characters) |
| `FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME`, `FORMS_BOOTSTRAP_ADMIN_EMAIL` | Name and contact address of the initial admin | empty |
| `FORM_BUILDER_PLUGINS` | Plugin packages that are on after every start, comma-separated | empty |
| `TERMINOLOGY_SERVER_URL` | FHIR terminology server, unless set in the plugin's settings | empty |
| `FORM_SCRIPT_AI_BASE_URL`, `FORM_SCRIPT_AI_MODEL`, `FORM_SCRIPT_AI_API_KEY` | AI assistant for form scripts (the key is a secret) | empty |
| `AID_NOTIFY_TOKEN` | AI Dev Home notification token (secret) | empty |
| `OPENROUTER_API_KEY` | OpenRouter key for app LLM calls (secret) | empty |

Credentials come from the CI/CD environment only; never commit them.

Values saved in **Einstellungen** win over the variables for the session
length, the sign-in method, the EHRbase connection and the AI assistant's
address and model.

The interface starts in English. Another language is chosen in the settings, see
[languages.md](languages.md).

In production, put HTTPS in front of the app. If someone signs in over plain
HTTP, the session cookie cannot be protected and the app writes a warning to
its log.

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

On start the container runs `scripts/start-app.sh`: it first applies the
versioned upgrade
(`node scripts/db-upgrade.mjs apply --startup --database-url "$DATABASE_URL"`)
and only then starts the API (`node dist/index.js`). The
upgrade is manifest-checked, guarded and verified against `schema.prisma`
after every apply (see below). Schema pushes are no longer part of startup.

The script uses `set -e`, so every upgrade failure ends the container before
the API starts: a rejected state (exit `2`), a failed verification (exit `3`),
a tooling error (exit `1`) or a missing `DATABASE_URL`. Compose therefore never
serves traffic from a container whose database state is unknown or
half-migrated; the deployment fails and the platform keeps the previous image
(the last 3 artifacts are kept for a rollback). Compose restarts the container
(`restart: unless-stopped`), but it fails at the same point every time until the
state is fixed or the platform rolls back - the API never starts in that loop.

When the container is stopped (`SIGTERM`, on every rollout), the API takes no new
connections, answers the requests that are already running for up to 7 seconds,
and then stops the plugins and closes the database. That fits into the 10
seconds Docker waits by default. For more time, raise `DRAIN_MS` in
`apps/api/src/services/gracefulShutdown.ts` together with `stop_grace_period` in
`compose.yaml`; a test compares the two.

## Versioned database upgrades

This section defines how a database moves onto the versioned Prisma history
(`apps/api/prisma/migrations`). Startup uses this path in every environment;
existing `db push` instances need the one-time rollout described at the end of
this section. The upgrade path is explicit, guarded and proven with a
throwaway Postgres.

The dev split stack (`Dockerfile.api` + `docker-compose.yml`) keeps its
`prisma db push` startup: it runs against a disposable local database and is
not the platform deployment. Only the production image (`Dockerfile` +
`compose.yaml`) takes the versioned start.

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
| `20261219000000_prepared_session_revisions` | Records composition and form session revisions and operation order. Prepare outstanding unsent transactions again. Check already accepted contributions with missing local revision history manually before reconciliation. |
| `20261222000000_post_commit_steps` | Creates `post_commit_steps` and `PostCommitStepStatus` for work that follows a stored document, such as filing it in an EHR folder. |
| `20261222010000_save_plan` | Requires `form_sessions` and `clinical_transactions`; adds `base_values` (what a session started from) and `skipped` (sections a save left out). Empty for existing rows. |
| `20261222020000_take_over_source` | Requires `form_sessions`; adds `source_reference`, the document version whose values a widget took over. Empty for existing rows. |
| `20261224000000_mapping_probe` | Creates `mapping_test_patients`, `mapping_probe_runs` and `mapping_target_plans` for the [FHIR mappings](features/fhir-mappings.md). |
| `20261231000000_form_uid` | Requires `forms`; adds `form_uid`, the same in every installation. Existing rows get it when the API starts. |
| `20261231000100_form_checksum` | Requires `forms`; adds `content_checksum`. Published and archived forms get it when the API starts. |
| `20261231000200_form_instance` | Requires `composition_sessions`, `form_sessions` and `clinical_transactions`; adds the version of the form instance and, for each section, the form and block it belongs to. Empty for existing rows. |
| `20261231000300_form_instance_index` | Creates `form_instances`, the list of filled-in forms per EHR. onEHR fills it from EHRbase when a record is opened. |

New migrations must be added to the manifest (name order plus
`sha256sum` checksum). `node scripts/db-upgrade.mjs manifest` fails when a
folder and the manifest disagree.

### Supported states

The script has three entry points, all with an explicit `--database-url <url>`:

| Entry point | Purpose |
| --- | --- |
| `node scripts/db-upgrade.mjs plan --database-url <url>` | Classification only: reports the state and pending migrations and changes nothing. |
| `node scripts/db-upgrade.mjs apply --startup --database-url <url>` | Normal container startup: deploys pending migrations of a supported `TRACKED`/`EMPTY` database and verifies the target schema. A legacy database is refused with exit `2` before any `prisma migrate resolve` or deploy. |
| `node scripts/db-upgrade.mjs apply --database-url <url>` | Deliberate one-shot adoption of a legacy database, used only as the manual step in the rollout below - never as a routine start. |

`plan` and `apply` recognise:

| State | Detection | Action |
| --- | --- | --- |
| `EMPTY` | No `_prisma_migrations`, no tables in `public`, and the schema diff to an empty schema is empty (no leftover enum) | Apply baseline plus every migration. |
| `LEGACY_BASELINE` | No `_prisma_migrations`; schema diff to `baseline/schema.prisma` is empty | One-shot `apply` only: guard, mark the baseline applied, deploy the remaining history. `apply --startup` rejects with exit `2`. |
| `LEGACY_CURRENT` | No `_prisma_migrations`; schema diff to `schema.prisma` is empty (a `db push` deployment) | One-shot `apply` only: guard, then mark the whole history applied without executing DDL. `apply --startup` rejects with exit `2`. |
| `TRACKED` | `_prisma_migrations` is an exact, checksum-verified prefix of the manifest, with no unfinished or rolled-back rows | Deploy only the pending migrations; a completed history must match `schema.prisma` exactly. |
| `UNKNOWN` | Partial, divergent or reordered history, checksum drift, schema that is neither baseline nor current, or schema drift/ahead of the history, or a table-free schema without history that still holds objects such as an enum | Reject with exit code 2 and change nothing. |

Before deploying pending migrations of a nonempty `TRACKED` prefix, the
preflight verifies that history: the reference replays only the applied prefix
into a temporary reference database and compares the result with the expected
history and target schema. The reference is discarded afterwards, and the
target schema and `_prisma_migrations` stay untouched during preflight. That
check needs permission to `CREATE DATABASE` on the instance (plus working
reference tooling). If the permission or the tooling is unavailable, the
script stops before any target write; fix the cause before retrying.

The baseline guard runs immediately before any `prisma migrate resolve
--applied`: it re-checks that `_prisma_migrations` is still absent and that
the schema still equals the expected target. The only credentials accepted
are the explicit `--database-url` argument; there is no fallback to
`DATABASE_URL` or an environment file, and the URL is never printed. The start
script passes the container's `DATABASE_URL` as that explicit argument, and
the one-shot rollout command does the same inside the app container. Never
connect `plan`/`apply` from an operator shell to a live `onehr-test` or
`onehr-prod` database - use a restored copy or the documented in-container
one-shot.

`apps/api/prisma/baseline/schema.prisma` and the baseline migration are frozen
inputs. A legacy database that matches neither that baseline nor the current
schema is deliberately `UNKNOWN`; startup refuses it with exit `2` and changes
nothing. That is the state of an instance whose last `db push` came from an
older image than the one being rolled out: follow the one-time rollout below
(bridge, then one-shot adoption). A routine startup on either legacy shape
(`LEGACY_BASELINE` or `LEGACY_CURRENT`) also exits `2`; it does not adopt the
database and instead directs the reader to that rollout procedure.

Exit codes: `0` supported/applied; `1` usage error or tooling failure before
any write to the target; `2` state refusal before any target write (nothing
changed); `3` the target upgrade outcome is unverified after a mutating
command was attempted, or the final schema verification failed - a partial
change may already be present. After every apply the script runs
`prisma migrate diff` against `schema.prisma`; a remaining difference is a
failure, not a success.

### Reproducible proof

`tests/deploy/db-upgrade.test.js` runs against a throwaway PostgreSQL server
only, never an existing database: a cluster it starts from local server
binaries in a temporary directory, or the server named by
`ONEHR_TEST_POSTGRES_URL` (an admin URL whose user may `CREATE DATABASE`).
It proves:

- an empty database applies the full history and a second run is a no-op;
- a `db push` database at the current schema is refused by `apply --startup`,
  then adopted by the one-shot `apply` with synthetic rows in `forms`,
  `templates`, `patients`, `composition_sessions`, `form_sessions`,
  `application_users`, `aql_functions` and `integration_call_logs` intact;
- a `db push` database at the baseline schema is refused by `apply --startup`,
  then applies the history with rows intact and the expected backfill;
- a matching tracked prefix plans without changing history and startup
  deploys the rest; a drifted prefix is rejected before any target write and
  leaves no reference database behind;
- an unknown extra-table schema, a divergent history entry, an unfinished (partial) history entry, schema objects next to an empty history, an enum in a table-free database without history (plan, `apply --startup` and `apply` exit `2` and leave the enum and the missing history untouched) and post-upgrade schema drift are rejected.

The host proof (see "Host proof (test.integration)" below) runs these cases
on every integration head inside the freshly built image against a throwaway
`postgres:15-alpine` container, the `db` image of `compose.yaml`, with
`ONEHR_TEST_REQUIRE_POSTGRES=1`. A missing server or a skipped case fails
the proof, and the TAP result is kept under `== db upgrade proof` in
`reports/integration-smoke.txt`.

To run them yourself against local server binaries or a throwaway server:

```bash
ONEHR_TEST_POSTGRES_BIN=/usr/lib/postgresql/16/bin \
  node --test tests/deploy/db-upgrade.test.js
ONEHR_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/postgres \
  ONEHR_TEST_REQUIRE_POSTGRES=1 node --test tests/deploy/db-upgrade.test.js
```

Without either variable the Postgres cases report `SKIPPED` and only the
manifest check runs; the upgrade path is then not proven.

Drift detection compares what `prisma migrate diff` models: tables, columns,
enums, indexes, primary, unique and foreign keys. Objects outside the Prisma
schema (triggers, functions, views, check constraints, row-level policies)
are not compared. The versioned migrations create none of them; a migration
that adds one must first extend the check in `scripts/db-upgrade.mjs`.

### One-time rollout for existing instances

A database created by `db push` has no `_prisma_migrations` history. It is
adopted exactly once, deliberately, with the manual one-shot `apply` in step 4
- not by starting the new image. A normal startup (`apply --startup`) on
`LEGACY_BASELINE` or `LEGACY_CURRENT` exits `2` and points here. Do this once
per instance (TEST and PROD separately), in a maintenance window: only the app
is stopped, and the `db` service keeps running from the stop in step 1 until
the rollout completes.

#### Prerequisites

1. The image of this commit is built and its tag is known.
2. The previously deployed image tag is known; the platform keeps the last 3
   artifacts for a rollback.
3. A verified backup exists from step 1. Without it, stop.
4. The database state was validated on a restored copy (step 2), never guessed
   on the live database. The one-shot adoption in step 4 is required after
   this validation and before the API is brought up.
5. PROD only: the release is approved (`requires_approval: true`).

#### Step 1 - Stop the app, then back up

```bash
# same project and parameters as step 4; only app stops, db keeps running
IMAGE=onehr:<sha> HOST_PORT=18115 APP_ENV=production \
  docker compose -f compose.yaml -p onehr-prod stop app

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
docker compose -p onehr-prod exec -T db pg_dump -U onehr onehr > "onehr-prod-${STAMP}.sql"
test -s "onehr-prod-${STAMP}.sql"

# connections, settings and plugin data, see Backup and restore
docker run --rm -v onehr-prod_app_data:/data:ro postgres:15-alpine tar -C /data -czf - . > "onehr-prod-${STAMP}-app-data.tgz"
```

Swap `onehr-prod` for `onehr-test` in TEST. Keep both files outside the
repository; they contain patient data and credentials. Keep the app stopped and the database
running until step 4 finishes.

#### Step 2 - Validate on a restored copy

Never point the upgrade script at the live `onehr-test` or `onehr-prod`
database from an operator shell. The copy runs in a throwaway container with a
placeholder password (`changeme`) that only exists for this local validation
and is never a production credential.

```bash
# throwaway PostgreSQL with the backup loaded, loopback only
docker run --rm -d --name onehr-adoption-check \
  -e POSTGRES_PASSWORD=changeme -e POSTGRES_DB=onehr \
  -p 127.0.0.1:55432:5432 postgres:15-alpine
docker exec -i onehr-adoption-check psql -U postgres -d onehr < "onehr-prod-${STAMP}.sql"

# classify the copy (repository checkout, dependencies installed with npm ci)
node scripts/db-upgrade.mjs plan \
  --database-url 'postgresql://postgres:changeme@127.0.0.1:55432/onehr'

# optional rehearsal: apply against the copy, then throw it away
node scripts/db-upgrade.mjs apply \
  --database-url 'postgresql://postgres:changeme@127.0.0.1:55432/onehr'
docker rm -f onehr-adoption-check
```

Expected for an instance that is current: `state: LEGACY_CURRENT`,
`supported: yes`, and after the rehearsal `verification: PASS`. `LEGACY_BASELINE`
(the very first deployed schema) is also supported. `UNKNOWN` means stop and
follow the error path in step 5. After this backup and copy validation, the
one-shot adoption in step 4 is required before the API is brought up.

#### Step 3 - Bridge an older db-push schema (only if `UNKNOWN`)

Only a confirmed older `db push` schema is bridged. An instance whose last
`db push` came from an older image matches neither the baseline nor the current
schema. Bring it to the current schema once with a one-shot command from the
new image (never part of startup, never with `--accept-data-loss`):

```bash
IMAGE=onehr:<sha> HOST_PORT=18115 APP_ENV=production \
  docker compose -f compose.yaml -p onehr-prod run --rm --no-deps app \
  sh -c 'cd apps/api && npx prisma db push --skip-generate --schema=prisma/schema.prisma'
```

The push fails instead of dropping data; that is the intended error path. The
stack's `db` service must be running (the app is still stopped). Take a fresh
backup afterwards and repeat step 2 on the copy - it must now report
`LEGACY_CURRENT`.

#### Step 4 - Adopt once, then start and verify

Run the deliberate one-shot adoption inside the app container with the same
compose project, parameters and image tag as the stop in step 1:

```bash
IMAGE=onehr:<sha> HOST_PORT=18115 APP_ENV=production \
  docker compose -f compose.yaml -p onehr-prod run --rm --no-deps app \
  sh -c 'node scripts/db-upgrade.mjs apply --database-url "$DATABASE_URL"'
```

The command prints the detected state and the applied actions and ends with
`verification: PASS (schema matches schema.prisma)`; it never prints the URL.
Only then start the stack:

```bash
IMAGE=onehr:<sha> HOST_PORT=18115 APP_ENV=production \
  docker compose -f compose.yaml -p onehr-prod up -d

docker compose -p onehr-prod logs --tail=50 app
```

The startup log reports `state: TRACKED` and `action: no pending migrations`,
then the API starts. Check the adopted history:

```bash
docker compose -p onehr-prod exec -T db psql -U onehr -d onehr \
  -c 'SELECT count(*) FROM "_prisma_migrations";'
```

The count equals the number of migrations listed by
`node scripts/db-upgrade.mjs manifest`. `/api/health/ready` answers `200`
(the platform healthcheck).

#### Step 5 - Error path and restart

- Exit `1`: usage error or a tooling failure before any write to the target
  (for example a missing `DATABASE_URL`, `psql` or reference tooling). Fix the
  CI/CD environment or the missing tool before retrying; no database change is
  attempted.
- Exit `2` (state refusal before target writes): the script changed nothing
  and the API never started. Fix the classification (bridge in step 3, or
  investigate the drift), re-validate on a fresh backup copy, then start
  again.
- Exit `3`: a mutating command or the final verification failed. The target
  upgrade outcome is unverified and a partial change may already be present.
  Stop; do not run `compose up`. Preserve the pre-rollout backup from step 1
  unchanged (never overwrite it) and capture the failed state separately with
  the existing backup command:

  ```bash
  docker compose -p onehr-prod exec -T db pg_dump -U onehr onehr > "onehr-prod-${STAMP}-failed.sql"
  test -s "onehr-prod-${STAMP}-failed.sql"
  ```

  Inspect the failed state only on an isolated restore of that snapshot, never
  on the live database:

  ```bash
  docker run --rm -d --name onehr-failed-check \
    -e POSTGRES_PASSWORD=changeme -e POSTGRES_DB=onehr \
    -p 127.0.0.1:55433:5432 postgres:15-alpine
  docker exec -i onehr-failed-check psql -U postgres -d onehr \
    < "onehr-prod-${STAMP}-failed.sql"
  docker exec -i onehr-failed-check psql -U postgres -d onehr \
    -c 'SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at;'
  docker rm -f onehr-failed-check
  ```

  Then follow the recovery guidance below: restore the pre-rollout backup
  (see Backup and restore), or roll back to the previous image when the old
  schema state is needed. Re-validate the restored copy (step 2) before
  retrying the one-shot adoption.
- A migration that fails while running leaves an unfinished (partial) entry;
  `plan` then rejects it with `unfinished (partial) entry`. Restore the backup
  and start again - never resolve it by hand.
- Restart after a fixed state: start the image again. Startup `apply` is
  idempotent (`no pending migrations`) and verifies the schema on every start.
- Rolling back the image: the platform keeps the last 3 artifacts. If the
  database was already adopted, roll back the image **and** restore the
  pre-rollout backup when the old schema state is needed.

## Backup and restore

onEHR keeps its data in two volumes, and a backup needs both of the same moment:

| Volume | Holds |
| --- | --- |
| `<project>_pgdata` | Users, forms, form sessions, drafts, audit log |
| `<project>_app_data` | System connections, settings, plugin settings, what plugins store (such as patient links and waiting messages), plugins and packages of the local hub |

Without `app_data` a restored system has no connection to EHRbase, and links
already handed to patients stop working.

The documents themselves are in EHRbase and in neither volume. In PROD that is a
separate system with a backup of its own. TEST runs its own EHRbase next to the
app; its database is the third volume, `onehr-test_ehrbase_pgdata`. A backup of
EHRbase should be from the same time, otherwise onEHR lists documents that
EHRbase does not know, or the other way round.

**Both files contain patient data and credentials.** Keep them outside the
repository, encrypted, and readable only by those who may restore them.

```bash
P=onehr-test                      # onehr-prod for production
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
umask 077                         # the files are for you alone

# backup: the app is stopped, so the two halves belong together
docker compose -p "$P" stop app
docker compose -p "$P" exec -T db pg_dump -U onehr onehr > "$P-$STAMP.sql"
docker run --rm -v "${P}_app_data:/data:ro" postgres:15-alpine tar -C /data -czf - . > "$P-$STAMP-app-data.tgz"
docker compose -p "$P" start app

# both must succeed before the backup counts
tail -n 5 "$P-$STAMP.sql" | grep 'PostgreSQL database dump complete'
tar -tzf "$P-$STAMP-app-data.tgz" > /dev/null && echo 'archive is readable'
```

### Try the restore

A backup that was never restored is only a hope. Load it into throwaway
containers now and then, at the latest before the first real patient:

```bash
docker run --rm -d --name onehr-restore-check -e POSTGRES_USER=onehr \
  -e POSTGRES_PASSWORD=changeme -e POSTGRES_DB=onehr postgres:15-alpine
until docker exec onehr-restore-check pg_isready -h 127.0.0.1 -U onehr -d onehr; do sleep 1; done
docker exec -i onehr-restore-check psql -q -U onehr -d onehr -v ON_ERROR_STOP=1 < "$P-$STAMP.sql"
docker exec onehr-restore-check psql -U onehr -d onehr -c 'select (select count(*) from forms) as forms, (select count(*) from form_sessions) as sessions'
docker rm -f onehr-restore-check
tar -tzf "$P-$STAMP-app-data.tgz" | grep config.json
```

### Restore

This **replaces everything** in the environment with the state of the backup.
Back up the current state first, even if it is broken.

```bash
docker compose -p "$P" stop app
docker compose -p "$P" exec -T db dropdb -U onehr --force onehr
docker compose -p "$P" exec -T db createdb -U onehr onehr
docker compose -p "$P" exec -T db psql -q -U onehr -d onehr -v ON_ERROR_STOP=1 < "$P-$STAMP.sql"
docker run --rm -i -v "${P}_app_data:/data" postgres:15-alpine \
  sh -c 'find /data -mindepth 1 -delete && tar -C /data -xzf -' < "$P-$STAMP-app-data.tgz"
docker compose -p "$P" start app
```

Everyone whose session was not in the backup signs in again. Links to patients
created after the backup are gone, and links withdrawn after it work again:
withdraw those once more.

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
- It then runs `tests/deploy/db-upgrade.test.js` inside that image against a
  throwaway `postgres:15-alpine` container (`onehr-proof-upgrade-db`) without
  network and with its data on tmpfs. The test container shares its loopback
  only, and no port is published. `ONEHR_TEST_REQUIRE_POSTGRES=1` is set and
  the step fails when a case is skipped, so every Postgres case must run and
  pass.
- It always removes the stack with `docker compose -p onehr-proof down -v`,
  the throwaway database container with its volumes (`docker rm -f -v`) and
  the image tag.
- It writes `reports/integration-smoke.txt` (commit, result, step lines). The
  platform keeps that file, so `reports/` must never be git-ignored.
