#!/usr/bin/env node
// Versioned database upgrade path for OnEHR.
//
// The application started life with `prisma db push`, so deployed databases
// exist in two shapes: fresh/empty and "legacy" (created by db push, no
// _prisma_migrations table). This script inventories the effective migration
// history, recognises those shapes, refuses unknown shapes and only then
// marks a baseline. It never reads database credentials from .env files and
// never prints the connection URL.
//
// Usage:
//   node scripts/db-upgrade.mjs manifest [--json]
//   node scripts/db-upgrade.mjs plan  --database-url <url> [--json]
//   node scripts/db-upgrade.mjs apply --database-url <url> [--json]
//   node scripts/db-upgrade.mjs apply --startup --database-url <url> [--json]
//
// `apply` without --startup is the deliberate one-time adoption operation for
// a legacy (db push) database. `apply --startup` runs from the application
// start script and refuses legacy states, pointing at that adoption step in
// docs/deployment.md instead.
//
// Exit codes: 0 supported/applied, 2 rejected (unknown or legacy-in-startup
// state), 3 upgrade outcome unverified after a write was attempted or the
// final schema check failed, 1 usage or pre-write tooling error.

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRISMA_DIR = path.join(ROOT, 'apps', 'api', 'prisma');
const MIGRATIONS_DIR = path.join(PRISMA_DIR, 'migrations');
const MANIFEST_PATH = path.join(PRISMA_DIR, 'upgrade-manifest.json');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const BASELINE_SCHEMA_PATH = path.join(PRISMA_DIR, 'baseline', 'schema.prisma');
const PRISMA_CLI = path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');

const EXIT_REJECTED = 2;
const EXIT_VERIFY_FAILED = 3;

class Rejected extends Error {
  constructor(message, exitCode = EXIT_REJECTED) {
    super(message);
    this.exitCode = exitCode;
  }
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function migrationFile(name) {
  return path.join(MIGRATIONS_DIR, name, 'migration.sql');
}

function effectiveMigrationDirs() {
  return fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(migrationFile(entry.name)))
    .map((entry) => entry.name)
    .sort();
}

function loadManifest() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

  if (manifest.version !== 1) {
    throw new Rejected(`unsupported upgrade manifest version: ${manifest.version}`, 1);
  }
  if (!Array.isArray(manifest.migrations) || manifest.migrations.length === 0) {
    throw new Rejected('upgrade manifest has no migrations', 1);
  }
  if (manifest.migrations[0].name !== manifest.baseline) {
    throw new Rejected('upgrade manifest baseline must be the first migration', 1);
  }
  for (const entry of manifest.migrations) {
    const file = migrationFile(entry.name);
    if (!fs.existsSync(file)) {
      throw new Rejected(`manifest lists a missing migration: ${entry.name}`, 1);
    }
    const actual = sha256(file);
    if (actual !== entry.checksum) {
      throw new Rejected(
        `checksum drift in migration ${entry.name}: manifest ${entry.checksum}, on disk ${actual}`,
        1,
      );
    }
  }

  const onDisk = effectiveMigrationDirs();
  const listed = manifest.migrations.map((entry) => entry.name);
  if (JSON.stringify(onDisk) !== JSON.stringify(listed)) {
    throw new Rejected(
      `migration folder and manifest differ: on disk [${onDisk.join(', ')}], ` +
        `manifest [${listed.join(', ')}]`,
      1,
    );
  }

  return manifest;
}

const PRISMA_OPERATIONS = ['migrate diff', 'migrate deploy', 'migrate resolve'];

// Fixed label for diagnostics: only the known command words, never argument
// values (a connection URL or a migration name may carry a secret).
function operationLabel(args) {
  const candidate = args.slice(0, 2).join(' ');
  return PRISMA_OPERATIONS.includes(candidate) ? candidate : 'unknown operation';
}

// Run the Prisma CLI. `failureExitCode` is the typed disposition of a spawn or
// exit failure: 1 for read-only/pre-write tooling, 3 for a command that can
// have changed the target. Diagnostics carry the fixed operation label and a
// numeric status only; child output, argv and spawn errors are withheld.
function prisma(args, databaseUrl, { failureExitCode = 1, extraEnv } = {}) {
  const operation = operationLabel(args);
  if (!fs.existsSync(PRISMA_CLI)) {
    throw new Rejected(`Prisma CLI not found at ${path.relative(ROOT, PRISMA_CLI)}`, failureExitCode);
  }
  const result = spawnSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: databaseUrl, ...extraEnv },
  });
  if (result.error) {
    throw new Rejected(`prisma ${operation} could not be started`, failureExitCode);
  }
  if (result.status !== 0) {
    const status = Number.isInteger(result.status) ? result.status : -1;
    const message = `prisma ${operation} failed (exit ${status})`;
    if (failureExitCode === EXIT_VERIFY_FAILED) {
      throw new Rejected(
        `${message}: the upgrade outcome is unverified - inspect the database and follow ` +
          'the recovery steps in docs/deployment.md before restarting',
        failureExitCode,
      );
    }
    throw new Rejected(message, failureExitCode);
  }
  return result.stdout || '';
}

function schemaDiff(
  databaseUrl,
  { destination = ['--to-schema-datamodel', SCHEMA_PATH], failureExitCode = 1, extraEnv } = {},
) {
  // The comparison reads the connection URL from DATABASE_URL through
  // schema.prisma; the URL never appears in the child's arguments.
  const script = prisma(
    ['migrate', 'diff', '--from-schema-datasource', SCHEMA_PATH, ...destination, '--script'],
    databaseUrl,
    { failureExitCode, extraEnv },
  );
  const statements = script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('--'));
  return { equal: statements.length === 0, script };
}

async function replayPrefix(client, databaseUrl, applied) {
  const name = `onehr_upgrade_ref_${randomUUID().replaceAll('-', '')}`;
  const identifier = client.escapeIdentifier(name);
  const referenceUrl = new URL(databaseUrl);
  referenceUrl.pathname = `/${name}`;

  let dir;
  let created = false;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-upgrade-ref-'));
    const migrations = path.join(dir, 'migrations');
    fs.mkdirSync(migrations);
    fs.copyFileSync(
      path.join(MIGRATIONS_DIR, 'migration_lock.toml'),
      path.join(migrations, 'migration_lock.toml'),
    );
    for (const migration of applied) {
      fs.cpSync(path.join(MIGRATIONS_DIR, migration), path.join(migrations, migration), {
        recursive: true,
      });
    }

    const schema = path.join(dir, 'schema.prisma');
    const comparisonSchema = path.join(dir, 'reference.prisma');
    const datasource = `datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
`;
    fs.writeFileSync(schema, datasource);
    fs.writeFileSync(comparisonSchema, datasource.replace('DATABASE_URL', 'ONEHR_UPGRADE_REFERENCE_URL'));

    try {
      await client.query(`CREATE DATABASE ${identifier} TEMPLATE template0`);
    } catch (error) {
      const reason = error.code === '42501' ? 'permission denied for CREATE DATABASE' : 'CREATE DATABASE failed';
      throw new Rejected(reason, 1);
    }
    created = true;

    prisma(['migrate', 'deploy', '--schema', schema], referenceUrl.href);
    return schemaDiff(databaseUrl, {
      destination: ['--to-schema-datasource', comparisonSchema],
      extraEnv: { ONEHR_UPGRADE_REFERENCE_URL: referenceUrl.href },
    });
  } catch (error) {
    const reason = error instanceof Rejected ? error.message : 'could not prepare migration files';
    throw new Rejected(`scratch reference: ${reason}`, 1);
  } finally {
    try {
      if (created) await client.query(`DROP DATABASE ${identifier}`);
    } catch {
      throw new Rejected(`scratch reference: could not drop database ${name}`, 1);
    } finally {
      if (dir) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          throw new Rejected('scratch reference: could not remove temporary migration files', 1);
        }
      }
    }
  }
}

async function connect(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Rejected('--database-url must be a valid postgres URL', 1);
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Rejected('--database-url must use postgres:// or postgresql://', 1);
  }
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

async function hasMigrationTable(client) {
  const result = await client.query("SELECT to_regclass('public._prisma_migrations') AS table");
  return result.rows[0].table !== null;
}

async function publicTables(client) {
  const result = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

async function migrationRows(client) {
  const result = await client.query(
    `SELECT migration_name, checksum, finished_at, rolled_back_at
       FROM "_prisma_migrations"
      ORDER BY started_at ASC, migration_name ASC`,
  );
  return result.rows;
}

function describeHistory(rows, manifest) {
  if (rows.length === 0) {
    return { state: 'TRACKED', applied: [], pending: manifest.migrations.map((m) => m.name) };
  }

  const problems = [];
  if (rows.some((row) => row.rolled_back_at !== null)) {
    problems.push('migration history contains a rolled-back entry');
  }
  if (rows.some((row) => row.finished_at === null)) {
    problems.push('migration history contains an unfinished (partial) entry');
  }

  const byName = new Map(manifest.migrations.map((entry) => [entry.name, entry]));
  const applied = rows
    .filter((row) => row.rolled_back_at === null && row.finished_at !== null)
    .map((row) => row.migration_name);

  const duplicates = applied.filter((name, index) => applied.indexOf(name) !== index);
  if (duplicates.length > 0) {
    problems.push(`migration history contains duplicates: ${[...new Set(duplicates)].join(', ')}`);
  }

  for (const row of rows) {
    const entry = byName.get(row.migration_name);
    if (!entry) {
      problems.push(`migration history contains unknown migration: ${row.migration_name}`);
      continue;
    }
    if (row.finished_at !== null && row.checksum !== entry.checksum) {
      problems.push(
        `checksum drift for applied migration ${row.migration_name}: ` +
          `history ${row.checksum}, manifest ${entry.checksum}`,
      );
    }
  }

  if (problems.length === 0) {
    const expectedPrefix = manifest.migrations.slice(0, applied.length).map((entry) => entry.name);
    if (JSON.stringify(applied) !== JSON.stringify(expectedPrefix)) {
      problems.push(
        'migration history is not a prefix of the versioned path ' +
          `(applied: ${applied.join(', ') || 'none'})`,
      );
    }
  }

  if (problems.length > 0) {
    return { state: 'UNKNOWN', reason: problems.join('; '), applied, pending: [] };
  }

  const pending = manifest.migrations.slice(applied.length).map((entry) => entry.name);
  return { state: 'TRACKED', applied, pending };
}

async function inspect(databaseUrl, manifest) {
  const client = await connect(databaseUrl);
  try {
    const tables = await publicTables(client);
    const tracked = await hasMigrationTable(client);

    if (tracked) {
      const history = { ...describeHistory(await migrationRows(client), manifest), hasHistory: true, tables };
      if (history.state === 'UNKNOWN') return history;

      const complete = history.pending.length === 0;
      let comparison;
      if (complete) {
        comparison = schemaDiff(databaseUrl);
      } else if (history.applied.length === 0) {
        // Prisma omits its own migration metadata from schema diffs.
        comparison = schemaDiff(databaseUrl, { destination: ['--to-empty'] });
      } else {
        comparison = await replayPrefix(client, databaseUrl, history.applied);
      }
      if (comparison.equal) return history;

      return {
        ...history,
        state: 'UNKNOWN',
        reason: complete
          ? 'schema drift after a completed migration history: database still differs from schema.prisma'
          : 'schema drift for the recorded migration history: database differs from the applied migration prefix',
        pending: [],
      };
    }

    if (tables.length === 0) {
      // No tables does not mean empty: a leftover enum (the baseline migration
      // creates enums) would collide with the history after a write. Only a
      // schema that equals an empty one receives the full history.
      if (!schemaDiff(databaseUrl, { destination: ['--to-empty'] }).equal) {
        return {
          state: 'UNKNOWN',
          hasHistory: false,
          tables,
          reason:
            'no tables and no migration history, but the schema is not empty ' +
            '(it differs from an empty schema, for example a leftover enum)',
          applied: [],
          pending: [],
        };
      }
      return {
        state: 'EMPTY',
        hasHistory: false,
        tables,
        applied: [],
        pending: manifest.migrations.map((entry) => entry.name),
      };
    }

    const current = schemaDiff(databaseUrl);
    if (current.equal) {
      return {
        state: 'LEGACY_CURRENT',
        hasHistory: false,
        tables,
        applied: [],
        pending: manifest.migrations.map((entry) => entry.name),
      };
    }

    const baseline = schemaDiff(databaseUrl, { destination: ['--to-schema-datamodel', BASELINE_SCHEMA_PATH] });
    if (baseline.equal) {
      return {
        state: 'LEGACY_BASELINE',
        hasHistory: false,
        tables,
        applied: [],
        pending: manifest.migrations.map((entry) => entry.name),
      };
    }

    return {
      state: 'UNKNOWN',
      hasHistory: false,
      tables,
      reason:
        'existing schema matches neither baseline/schema.prisma nor schema.prisma ' +
        '(partial or drifted schema)',
      applied: [],
      pending: [],
    };
  } finally {
    await client.end();
  }
}

async function guardLegacy(databaseUrl, expectedSchema, label) {
  const client = await connect(databaseUrl);
  try {
    if (await hasMigrationTable(client)) {
      throw new Rejected(
        '_prisma_migrations appeared while planning; refusing to mark a baseline over an existing history',
      );
    }
    if ((await publicTables(client)).length === 0) {
      throw new Rejected('database became empty while planning; re-run plan');
    }
  } finally {
    await client.end();
  }

  if (!schemaDiff(databaseUrl, { destination: ['--to-schema-datamodel', expectedSchema] }).equal) {
    throw new Rejected(
      `schema changed while planning; refusing to mark ${label} (guard before baseline)`,
    );
  }
}

function resolveApplied(databaseUrl, name) {
  prisma(
    ['migrate', 'resolve', '--applied', name, '--schema', SCHEMA_PATH],
    databaseUrl,
    { failureExitCode: EXIT_VERIFY_FAILED },
  );
}

function deploy(databaseUrl) {
  return prisma(['migrate', 'deploy', '--schema', SCHEMA_PATH], databaseUrl, {
    failureExitCode: EXIT_VERIFY_FAILED,
  });
}

async function apply(databaseUrl, manifest, inspection, { startup = false } = {}) {
  const actions = [];

  // A legacy database is only ever adopted by the deliberate one-shot
  // `apply --database-url <url>` documented in docs/deployment.md. Startup must
  // refuse it before the baseline guard runs and before any Prisma write.
  if (
    startup &&
    (inspection.state === 'LEGACY_CURRENT' || inspection.state === 'LEGACY_BASELINE')
  ) {
    throw new Rejected(
      `database is in legacy state ${inspection.state}: startup never adopts a legacy schema. ` +
        'Run the one-time adoption first: node scripts/db-upgrade.mjs apply --database-url <url> ' +
        '(see docs/deployment.md), then restart',
    );
  }

  if (inspection.state === 'UNKNOWN') {
    throw new Rejected(`unknown database state, refusing to change anything: ${inspection.reason}`);
  }

  let writeAttempted = false;

  if (inspection.state === 'EMPTY') {
    actions.push('apply full versioned history');
    writeAttempted = true;
    deploy(databaseUrl);
  } else if (inspection.state === 'LEGACY_BASELINE') {
    actions.push(`guard baseline state, mark ${manifest.baseline} applied, deploy the rest`);
    await guardLegacy(databaseUrl, BASELINE_SCHEMA_PATH, 'baseline');
    writeAttempted = true;
    resolveApplied(databaseUrl, manifest.baseline);
    deploy(databaseUrl);
  } else if (inspection.state === 'LEGACY_CURRENT') {
    actions.push('guard current legacy schema, mark the whole versioned history applied');
    await guardLegacy(databaseUrl, SCHEMA_PATH, 'the versioned history');
    writeAttempted = true;
    for (const entry of manifest.migrations) {
      resolveApplied(databaseUrl, entry.name);
    }
  } else if (inspection.state === 'TRACKED') {
    if (inspection.pending.length === 0) {
      actions.push('no pending migrations');
    } else {
      actions.push(`deploy ${inspection.pending.length} pending migration(s)`);
      writeAttempted = true;
      deploy(databaseUrl);
    }
  } else {
    throw new Rejected(`unsupported state: ${inspection.state}`, 1);
  }

  // A failed comparison after a write attempt is an unverified outcome (3); a
  // failed equality check always is (3). Never restore or retry automatically.
  if (!schemaDiff(databaseUrl, { failureExitCode: EXIT_VERIFY_FAILED }).equal) {
    throw new Rejected(
      'verification failed: database schema still differs from schema.prisma after the upgrade' +
        (writeAttempted
          ? ' - inspect the database and follow the recovery steps in docs/deployment.md before restarting'
          : ''),
      EXIT_VERIFY_FAILED,
    );
  }

  return actions;
}

function parseArgs(argv) {
  const options = { command: argv[0], json: false, startup: false, databaseUrl: undefined };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--startup') {
      options.startup = true;
    } else if (arg === '--database-url') {
      options.databaseUrl = argv[index + 1];
      index += 1;
    } else if (arg.startsWith('--database-url=')) {
      options.databaseUrl = arg.slice('--database-url='.length);
    } else {
      // Never echo the token: an unknown argument may itself be a credential.
      throw new Rejected(
        'unknown argument; supported: --json, --startup, --database-url <url>',
        1,
      );
    }
  }
  return options;
}

function requireDatabaseUrl(options) {
  const url = options.databaseUrl;
  if (!url) {
    throw new Rejected(
      'missing --database-url (explicit throwaway/test database only; never a live environment)',
      1,
    );
  }
  return url;
}

function printInspection(inspection, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(inspection)}\n`);
    return;
  }
  process.stdout.write(`state: ${inspection.state}\n`);
  process.stdout.write(`supported: ${inspection.state === 'UNKNOWN' ? 'no' : 'yes'}\n`);
  if (inspection.reason) process.stdout.write(`reason: ${inspection.reason}\n`);
  process.stdout.write(`applied: ${inspection.applied.length}\n`);
  process.stdout.write(`pending: ${inspection.pending.length}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.startup && options.command !== 'apply') {
    throw new Rejected('--startup is only valid with apply', 1);
  }
  const manifest = loadManifest();

  if (options.command === 'manifest') {
    const report = {
      version: manifest.version,
      baseline: manifest.baseline,
      migrations: manifest.migrations,
    };
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      process.stdout.write(
        `manifest: OK (version ${manifest.version}, ${manifest.migrations.length} migrations)\n`,
      );
    }
    return;
  }

  if (!['plan', 'apply'].includes(options.command)) {
    throw new Rejected(`usage: db-upgrade.mjs <manifest|plan|apply> --database-url <url>`, 1);
  }

  const databaseUrl = requireDatabaseUrl(options);
  const inspection = await inspect(databaseUrl, manifest);

  if (options.command === 'plan') {
    printInspection(inspection, options.json);
    if (inspection.state === 'UNKNOWN') process.exitCode = EXIT_REJECTED;
    return;
  }

  if (inspection.state === 'UNKNOWN') {
    printInspection(inspection, options.json);
    throw new Rejected(`unknown database state, refusing to change anything: ${inspection.reason}`);
  }

  const actions = await apply(databaseUrl, manifest, inspection, { startup: options.startup });
  const report = {
    ...inspection,
    verification: 'PASS',
    actions,
  };

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    printInspection(inspection, false);
    for (const action of actions) process.stdout.write(`action: ${action}\n`);
    process.stdout.write('verification: PASS (schema matches schema.prisma)\n');
  }
}

main().catch((error) => {
  if (error instanceof Rejected) {
    process.stderr.write(`db-upgrade: ${error.message}\n`);
    process.exit(error.exitCode);
  }
  // Unexpected errors (a raw pg error, for example) may carry the connection
  // URL or a credential; keep the diagnostic generic and actionable.
  process.stderr.write(
    'db-upgrade: unexpected internal error (details withheld); ' +
      'run plan again and inspect the database before restarting\n',
  );
  process.exit(1);
});
