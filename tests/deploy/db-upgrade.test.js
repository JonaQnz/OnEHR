'use strict';

// Versioned database upgrade path: manifest, guards and the isolated
// Postgres proof. The Postgres-backed cases need local server binaries
// (initdb/pg_ctl/postgres); set ONEHR_TEST_POSTGRES_BIN to their directory
// when they are not in PATH. They start a throwaway cluster in a temporary
// directory and never touch an existing database. ONEHR_TEST_POSTGRES_URL may
// instead name the admin URL of a throwaway server (a user that may CREATE
// DATABASE, never a live database); scripts/integration-smoke.sh starts one in
// Docker. ONEHR_TEST_REQUIRE_POSTGRES=1 turns a missing server into an error
// instead of skipped cases.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'db-upgrade.mjs');
const PRISMA_CLI = path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');
const SCHEMA = path.join(ROOT, 'apps', 'api', 'prisma', 'schema.prisma');
const BASELINE_SCHEMA = path.join(ROOT, 'apps', 'api', 'prisma', 'baseline', 'schema.prisma');

function run(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
  });
}

function runJson(args, expectedStatus = 0) {
  const result = run([...args, '--json']);
  assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
  const line = result.stdout.trim().split('\n').pop();
  return JSON.parse(line);
}

function prisma(args, databaseUrl) {
  return spawnSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}

function findPostgresBin() {
  const candidates = [process.env.ONEHR_TEST_POSTGRES_BIN];
  const versionRoot = '/usr/lib/postgresql';
  if (fs.existsSync(versionRoot)) {
    const versions = fs
      .readdirSync(versionRoot)
      .filter((entry) => fs.existsSync(path.join(versionRoot, entry, 'bin', 'initdb')))
      .sort()
      .reverse();
    for (const version of versions) candidates.push(path.join(versionRoot, version, 'bin'));
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    candidates.push(dir);
  }
  for (const dir of candidates) {
    if (!dir) continue;
    const required = ['initdb', 'pg_ctl', 'postgres'];
    if (required.every((bin) => fs.existsSync(path.join(dir, bin)))) return dir;
  }
  return null;
}

// An external throwaway server (scripts/integration-smoke.sh starts one in
// Docker) takes precedence over local binaries.
const POSTGRES_URL = process.env.ONEHR_TEST_POSTGRES_URL || null;
const POSTGRES_BIN = POSTGRES_URL ? null : findPostgresBin();
const NO_POSTGRES =
  POSTGRES_URL || POSTGRES_BIN
    ? false
    : 'no PostgreSQL server: set ONEHR_TEST_POSTGRES_BIN (initdb/pg_ctl/postgres) or ONEHR_TEST_POSTGRES_URL';
if (NO_POSTGRES && process.env.ONEHR_TEST_REQUIRE_POSTGRES === '1') {
  throw new Error(`ONEHR_TEST_REQUIRE_POSTGRES=1 but ${NO_POSTGRES}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(databaseUrl, timeoutMs = 15000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    const client = new Client({ connectionString: databaseUrl });
    try {
      await client.connect();
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError;
}

async function startCluster() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-pg-'));
  const data = path.join(base, 'data');
  const socket = path.join(base, 'socket');
  const log = path.join(base, 'postgres.log');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(socket, { recursive: true });

  const initdb = spawnSync(
    path.join(POSTGRES_BIN, 'initdb'),
    ['-D', data, '-U', 'postgres', '--auth=trust', '--no-locale', '--encoding=UTF8'],
    { encoding: 'utf8' },
  );
  assert.equal(initdb.status, 0, `initdb failed: ${initdb.stdout}${initdb.stderr}`);

  const port = await freePort();
  const pgCtl = path.join(POSTGRES_BIN, 'pg_ctl');
  const options = `-k ${socket} -p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off`;
  const start = spawnSync(pgCtl, ['-D', data, '-l', log, '-o', options, '-w', '-t', '30', 'start'], {
    encoding: 'utf8',
  });
  if (start.status !== 0) {
    const detail = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    fs.rmSync(base, { recursive: true, force: true });
    assert.fail(`pg_ctl start failed: ${start.stdout}${start.stderr}${detail}`);
  }

  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  await waitForServer(adminUrl);

  return {
    base,
    port,
    adminUrl,
    pgCtl,
    data,
    async stop() {
      spawnSync(pgCtl, ['-D', data, '-m', 'immediate', '-w', 'stop'], { encoding: 'utf8' });
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

let cluster;

test.before(async () => {
  if (POSTGRES_URL) {
    await waitForServer(POSTGRES_URL, 60000);
    cluster = { adminUrl: POSTGRES_URL, async stop() {} };
  } else if (POSTGRES_BIN) {
    cluster = await startCluster();
  }
});

test.after(async () => {
  if (cluster) await cluster.stop();
});

async function createDatabase(prefix) {
  const name = `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const client = new Client({ connectionString: cluster.adminUrl });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
  const url = new URL(cluster.adminUrl);
  url.pathname = `/${name}`;
  return { name, url: url.toString() };
}

async function query(databaseUrl, sql, params = []) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const result = await client.query(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

function assertSchemaMatchesCurrent(databaseUrl) {
  const result = prisma(
    ['migrate', 'diff', '--from-url', databaseUrl, '--to-schema-datamodel', SCHEMA, '--script'],
    databaseUrl,
  );
  assert.equal(result.status, 0, result.stderr);
  const statements = result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('--'));
  assert.deepEqual(statements, [], `schema must equal schema.prisma, diff was:\n${result.stdout}`);
}

function countMigrations(databaseUrl) {
  return query(databaseUrl, 'SELECT count(*)::int AS count FROM "_prisma_migrations"').then(
    (rows) => rows[0].count,
  );
}

const SEED_SQL = `
  INSERT INTO forms (id, parent_id, name, version, status, canonical_json, created_at, updated_at)
  VALUES ('form-1', NULL, 'Synthetic Admission', '1.0.0', 'published',
          '{"children":[]}'::jsonb, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  INSERT INTO templates (id, template_id, version, type, alias, parsed_registry_json, created_at)
  VALUES ('template-1', 'test_Admission', '1.0.0', 'template', 'Admission',
          '{"tree":{}}'::jsonb, '2026-01-01T00:00:00Z');

  INSERT INTO patients (id, patient_id, patient_namespace, first_name, last_name,
                        birth_date, gender, ehr_id, origin, has_person_archetype,
                        created_at, updated_at)
  VALUES ('patient-1', 'P-1', 'default', 'Ada', 'Lovelace', '1815-12-10', 'female',
          'ehr-1', 'native', true, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  INSERT INTO composition_sessions (id, composition_form_id, composition_version,
                                    patient_id, patient_namespace, ehr_id, user_id,
                                    auth_mode, mode, status, child_sessions, revision,
                                    created_at, updated_at)
  VALUES ('composition-1', 'form-1', '1.0.0', 'P-1', 'default', 'ehr-1', 'user-1',
          'basic', 'create', 'draft', '{"block-a":"session-1"}'::jsonb, 3,
          '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  INSERT INTO form_sessions (id, form_id, form_version, mode, patient_id,
                             patient_namespace, user_id, auth_mode, status, values,
                             validation, revision, provider_id, provider_reference,
                             draft_reference, created_at, updated_at)
  VALUES ('session-1', 'form-1', '1.0.0', 'create', 'P-1', 'default', 'user-1',
          'basic', 'submitted', '{"systolic":120}'::jsonb, '{"valid":true}'::jsonb,
          2, 'ehrbase', 'ehr-1::test_Admission.v1::1', 'draft-1',
          '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
`;

const EXTRA_CURRENT_SQL = `
  INSERT INTO application_users (id, username, display_name, email, password_hash,
                                 status, created_at, updated_at)
  VALUES ('user-1', 'synthetic-admin', 'Synthetic Admin', 'admin@example.invalid',
          'not-a-real-hash', 'active', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  INSERT INTO aql_functions (id, package_name, name, description, query,
                             ehrbase_version, parameters, autoload, enabled,
                             created_at, updated_at)
  VALUES ('aql-1', 'org.onehr', 'vitals', 'Synthetic query', 'SELECT 1',
          '2.7.0', '{}'::jsonb, true, true, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  INSERT INTO integration_call_logs (id, protocol, resource_type, operation, method,
                                     url, request_body, response_body, status_code,
                                     success, error_message, ehr_id, patient_id,
                                     fhir_patient_id, form_id, session_id, created_at)
  VALUES ('log-1', 'fhir', 'Patient', 'create', 'POST', 'https://fhir.invalid/Patient',
          '{"resourceType":"Patient"}'::jsonb, '{"id":"fhir-1"}'::jsonb, 201,
          true, NULL, 'ehr-1', 'P-1', 'fhir-1', 'form-1', 'session-1',
          '2026-01-01T00:00:00Z');
`;

test('upgrade manifest lists every effective migration with its checksum', () => {
  const report = runJson(['manifest']);
  assert.equal(report.version, 1);
  assert.equal(report.baseline, '20260730000000_baseline');
  assert.ok(Array.isArray(report.migrations));
  assert.ok(report.migrations.length >= 14);
  assert.equal(report.migrations[0].name, report.baseline);
  for (const entry of report.migrations) {
    assert.match(entry.checksum, /^[0-9a-f]{64}$/, `${entry.name} has a sha256 checksum`);
  }
});

test('empty database applies the full versioned history and re-runs as a no-op', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('empty');
  const manifest = runJson(['manifest']);

  const applied = runJson(['apply', '--database-url', url]);
  assert.equal(applied.state, 'EMPTY');
  assert.equal(applied.verification, 'PASS');
  assert.equal(await countMigrations(url), manifest.migrations.length);
  assertSchemaMatchesCurrent(url);

  const again = runJson(['apply', '--database-url', url]);
  assert.equal(again.state, 'TRACKED');
  assert.deepEqual(again.actions, ['no pending migrations']);
  assert.equal(await countMigrations(url), manifest.migrations.length);
});

test('legacy database at the current schema is baselined and keeps its rows', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('legacy_current');
  const push = prisma(['db', 'push', '--skip-generate', '--schema', SCHEMA], url);
  assert.equal(push.status, 0, `${push.stdout}${push.stderr}`);
  await query(url, SEED_SQL);
  await query(url, EXTRA_CURRENT_SQL);

  const startup = run(['apply', '--startup', '--database-url', url]);
  assert.equal(startup.status, 2, startup.stderr);
  assert.deepEqual(await query(url, "SELECT to_regclass('public._prisma_migrations') AS table"), [
    { table: null },
  ]);

  const applied = runJson(['apply', '--database-url', url]);
  assert.equal(applied.state, 'LEGACY_CURRENT');
  assert.equal(applied.verification, 'PASS');
  assert.equal(await countMigrations(url), runJson(['manifest']).migrations.length);
  assertSchemaMatchesCurrent(url);

  const rows = await query(url, "SELECT name, version FROM forms WHERE id = 'form-1'");
  assert.deepEqual(rows, [{ name: 'Synthetic Admission', version: '1.0.0' }]);
  const sessions = await query(
    url,
    "SELECT status::text AS status, values FROM form_sessions WHERE id = 'session-1'",
  );
  assert.deepEqual(sessions, [{ status: 'submitted', values: { systolic: 120 } }]);
  const logs = await query(url, "SELECT form_id, session_id FROM integration_call_logs WHERE id = 'log-1'");
  assert.deepEqual(logs, [{ form_id: 'form-1', session_id: 'session-1' }]);

  const again = runJson(['apply', '--startup', '--database-url', url]);
  assert.equal(again.state, 'TRACKED');
  assert.deepEqual(again.actions, ['no pending migrations']);
});

test('legacy database at the baseline schema applies the history and keeps its rows', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('legacy_baseline');
  const push = prisma(['db', 'push', '--skip-generate', '--schema', BASELINE_SCHEMA], url);
  assert.equal(push.status, 0, `${push.stdout}${push.stderr}`);
  await query(url, SEED_SQL);

  const startup = run(['apply', '--startup', '--database-url', url]);
  assert.equal(startup.status, 2, startup.stderr);
  assert.deepEqual(await query(url, "SELECT to_regclass('public._prisma_migrations') AS table"), [
    { table: null },
  ]);

  const applied = runJson(['apply', '--database-url', url]);
  assert.equal(applied.state, 'LEGACY_BASELINE');
  assert.equal(applied.verification, 'PASS');
  assert.equal(await countMigrations(url), runJson(['manifest']).migrations.length);
  assertSchemaMatchesCurrent(url);

  const rows = await query(
    url,
    "SELECT name, values, lifecycle_state::text AS lifecycle FROM form_sessions JOIN forms ON forms.id = form_sessions.form_id WHERE form_sessions.id = 'session-1'",
  );
  assert.deepEqual(rows, [
    { name: 'Synthetic Admission', values: { systolic: 120 }, lifecycle: 'complete' },
  ]);
  const composition = await query(
    url,
    "SELECT mode::text AS mode, child_session_groups FROM composition_sessions WHERE id = 'composition-1'",
  );
  assert.deepEqual(composition, [{ mode: 'create', child_session_groups: {} }]);

  const again = runJson(['apply', '--startup', '--database-url', url]);
  assert.equal(again.state, 'TRACKED');
  assert.deepEqual(again.actions, ['no pending migrations']);
});

test('unknown existing schema is rejected before any baseline is written', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('unknown');
  const push = prisma(['db', 'push', '--skip-generate', '--schema', SCHEMA], url);
  assert.equal(push.status, 0, `${push.stdout}${push.stderr}`);
  await query(url, 'CREATE TABLE "stray_table" ("id" TEXT PRIMARY KEY)');

  const result = run(['apply', '--database-url', url, '--json']);
  assert.equal(result.status, 2, result.stdout);
  const report = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(report.state, 'UNKNOWN');
  assert.match(report.reason, /neither baseline\/schema\.prisma nor schema\.prisma/);
  const history = await query(url, "SELECT to_regclass('public._prisma_migrations') AS table");
  assert.equal(history[0].table, null, 'no baseline may be marked');
});

test('partial or divergent migration history is rejected', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('divergent');
  runJson(['apply', '--database-url', url]);

  await query(
    url,
    `INSERT INTO "_prisma_migrations"
       (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES ('bogus', 'deadbeef', now(), '20990101000000_not_in_manifest', NULL, NULL, now(), 1)`,
  );

  const result = run(['apply', '--database-url', url, '--json']);
  assert.equal(result.status, 2, result.stdout);
  const report = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(report.state, 'UNKNOWN');
  assert.match(report.reason, /unknown migration: 20990101000000_not_in_manifest/);
});

test('partial migration history is rejected', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('partial');
  const manifest = runJson(['manifest']);
  runJson(['apply', '--database-url', url]);
  const last = manifest.migrations[manifest.migrations.length - 1].name;

  await query(url, 'UPDATE "_prisma_migrations" SET finished_at = NULL WHERE migration_name = $1', [
    last,
  ]);

  const result = run(['apply', '--database-url', url, '--json']);
  assert.equal(result.status, 2, result.stdout);
  const report = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(report.state, 'UNKNOWN');
  assert.match(report.reason, /unfinished \(partial\) entry/);
});

test('schema drift after a completed upgrade is rejected, not marked as success', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('drift');
  runJson(['apply', '--database-url', url]);
  await query(url, 'ALTER TABLE "forms" ADD COLUMN "drifted_column" TEXT');

  const result = run(['apply', '--database-url', url, '--json']);
  assert.equal(result.status, 2, result.stdout);
  const report = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(report.state, 'UNKNOWN');
  assert.match(report.reason, /schema drift after a completed migration history/);

  const plan = run(['plan', '--database-url', url, '--json']);
  assert.equal(plan.status, 2, plan.stdout);
});

async function seedTrackedPrefix(url) {
  const manifest = runJson(['manifest']);
  const migrations = manifest.migrations.map((entry) => entry.name);
  for (const name of migrations.slice(0, 2)) {
    const sql = fs.readFileSync(path.join(path.dirname(SCHEMA), 'migrations', name, 'migration.sql'), 'utf8');
    await query(url, sql);
    const resolve = prisma(['migrate', 'resolve', '--applied', name, '--schema', SCHEMA], url);
    assert.equal(resolve.status, 0, resolve.stderr);
  }
  return migrations;
}

const READ_HISTORY = 'SELECT * FROM "_prisma_migrations" ORDER BY migration_name';
const LIST_DATABASES = 'SELECT datname FROM pg_database ORDER BY datname';

test('a matching tracked prefix plans without changing history and startup completes it', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('tracked_prefix');
  const migrations = await seedTrackedPrefix(url);
  const before = await query(url, READ_HISTORY);

  const plan = runJson(['plan', '--database-url', url]);
  assert.equal(plan.state, 'TRACKED');
  assert.deepEqual(plan.applied, migrations.slice(0, 2));
  assert.deepEqual(plan.pending, migrations.slice(2));
  assert.deepEqual(await query(url, READ_HISTORY), before);

  const applied = runJson(['apply', '--startup', '--database-url', url]);
  assert.equal(applied.state, 'TRACKED');
  assert.equal(applied.verification, 'PASS');
  assert.deepEqual(applied.actions, [`deploy ${migrations.length - 2} pending migration(s)`]);
  const completed = await query(url, READ_HISTORY);
  assert.deepEqual(completed.map((row) => row.migration_name), migrations);
  assert.deepEqual(completed.slice(0, 2), before);
  assertSchemaMatchesCurrent(url);

  const again = runJson(['apply', '--startup', '--database-url', url]);
  assert.deepEqual(again.actions, ['no pending migrations']);
  assert.deepEqual(await query(url, READ_HISTORY), completed);
});

test('a drifted tracked prefix keeps its schema and history and leaves no reference databases', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('tracked_prefix_drift');
  await seedTrackedPrefix(url);
  await query(url, 'ALTER TABLE "forms" ADD COLUMN "drifted_column" TEXT');
  const beforeHistory = await query(url, READ_HISTORY);
  const beforeDatabases = await query(cluster.adminUrl, LIST_DATABASES);

  for (const command of ['plan', 'apply']) {
    const report = runJson([command, '--database-url', url], 2);
    assert.equal(report.state, 'UNKNOWN');
    assert.match(report.reason, /schema drift/);
    assert.deepEqual(await query(url, READ_HISTORY), beforeHistory);
    const marker = await query(
      url,
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'forms' AND column_name = 'drifted_column'`,
    );
    assert.deepEqual(marker, [{ column_name: 'drifted_column' }]);
    assert.deepEqual(await query(cluster.adminUrl, LIST_DATABASES), beforeDatabases);
  }
});

test('an empty migration history accepts Prisma metadata and rejects other schema objects', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('tracked_empty');
  const { baseline } = runJson(['manifest']);
  const resolve = prisma(['migrate', 'resolve', '--applied', baseline, '--schema', SCHEMA], url);
  assert.equal(resolve.status, 0, resolve.stderr);
  await query(url, 'TRUNCATE TABLE "_prisma_migrations"');

  const empty = runJson(['plan', '--database-url', url]);
  assert.equal(empty.state, 'TRACKED');
  assert.deepEqual(empty.applied, []);
  await query(url, 'CREATE TYPE "drifted_enum" AS ENUM (\'marker\')');

  for (const command of ['plan', 'apply']) {
    const report = runJson([command, '--database-url', url], 2);
    assert.equal(report.state, 'UNKNOWN');
    assert.match(report.reason, /schema drift/);
    assert.equal(await countMigrations(url), 0);
    assert.deepEqual(await query(url, "SELECT to_regclass('public.forms') AS table"), [
      { table: null },
    ]);
  }
});

test('a table-free database without migration history keeps a leftover enum and is rejected before any write', { skip: NO_POSTGRES }, async () => {
  const { url } = await createDatabase('enum_only');
  // A baseline enum (migrations/20260730000000_baseline/migration.sql) that the
  // full history would try to create again.
  await query(url, 'CREATE TYPE "PatientOrigin" AS ENUM (\'native\', \'imported\')');
  const readEnums = `SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                      WHERE n.nspname = 'public' AND t.typtype = 'e' ORDER BY t.typname`;

  for (const args of [['plan'], ['apply', '--startup'], ['apply']]) {
    const report = runJson([...args, '--database-url', url], 2);
    assert.equal(report.state, 'UNKNOWN');
    assert.match(report.reason, /no tables and no migration history/);
    assert.deepEqual(await query(url, "SELECT to_regclass('public._prisma_migrations') AS table"), [
      { table: null },
    ]);
    assert.deepEqual(await query(url, readEnums), [{ typname: 'PatientOrigin' }]);
    assert.deepEqual(await query(url, "SELECT to_regclass('public.forms') AS table"), [
      { table: null },
    ]);
  }
});
