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
//
// Exit codes: 0 supported/applied, 2 rejected (unknown state), 3 verification
// failed, 1 usage or tooling error.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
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

function prisma(args, databaseUrl) {
  if (!fs.existsSync(PRISMA_CLI)) {
    throw new Rejected(`Prisma CLI not found at ${path.relative(ROOT, PRISMA_CLI)}`, 1);
  }
  const env = { ...process.env };
  if (databaseUrl) env.DATABASE_URL = databaseUrl;
  const result = spawnSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  if (result.error) throw new Rejected(`could not run Prisma: ${result.error.message}`, 1);
  if (result.status !== 0) {
    const detail = `${result.stdout || ''}${result.stderr || ''}`.trim();
    throw new Rejected(
      `prisma ${args.join(' ')} failed (exit ${result.status}): ${redact(detail, databaseUrl)}`,
      1,
    );
  }
  return result.stdout || '';
}

function redact(text, databaseUrl) {
  return databaseUrl ? String(text).split(databaseUrl).join('<database-url>') : String(text);
}

function schemaDiff(databaseUrl, targetSchemaPath) {
  const script = prisma(
    [
      'migrate',
      'diff',
      '--from-url',
      databaseUrl,
      '--to-schema-datamodel',
      targetSchemaPath,
      '--script',
    ],
    databaseUrl,
  );
  const statements = script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('--'));
  return { equal: statements.length === 0, script };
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
      const history = describeHistory(await migrationRows(client), manifest);
      if (history.state === 'TRACKED') {
        const current = schemaDiff(databaseUrl, SCHEMA_PATH);
        if (history.pending.length === 0 && !current.equal) {
          return {
            ...history,
            state: 'UNKNOWN',
            hasHistory: true,
            tables,
            reason:
              'schema drift after a completed migration history: database still differs from schema.prisma',
            pending: [],
          };
        }
        // A schema that already equals schema.prisma while migrations are
        // still pending cannot be a valid prefix position. This is the
        // "db push after a partial history" drift case; never deploy over it.
        if (history.pending.length > 0 && current.equal) {
          return {
            ...history,
            state: 'UNKNOWN',
            hasHistory: true,
            tables,
            reason:
              'schema is ahead of the recorded migration history (drift): ' +
              `${history.pending.length} migration(s) are still pending`,
            pending: [],
          };
        }
      }
      return { ...history, hasHistory: true, tables };
    }

    if (tables.length === 0) {
      return {
        state: 'EMPTY',
        hasHistory: false,
        tables,
        applied: [],
        pending: manifest.migrations.map((entry) => entry.name),
      };
    }

    const current = schemaDiff(databaseUrl, SCHEMA_PATH);
    if (current.equal) {
      return {
        state: 'LEGACY_CURRENT',
        hasHistory: false,
        tables,
        applied: [],
        pending: manifest.migrations.map((entry) => entry.name),
      };
    }

    const baseline = schemaDiff(databaseUrl, BASELINE_SCHEMA_PATH);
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
      throw new Rejected('database became empty while planning; re-run plan', EXIT_VERIFY_FAILED);
    }
  } finally {
    await client.end();
  }

  if (!schemaDiff(databaseUrl, expectedSchema).equal) {
    throw new Rejected(
      `schema changed while planning; refusing to mark ${label} (guard before baseline)`,
    );
  }
}

function resolveApplied(databaseUrl, name) {
  prisma(
    ['migrate', 'resolve', '--applied', name, '--schema', SCHEMA_PATH],
    databaseUrl,
  );
}

function deploy(databaseUrl) {
  return prisma(['migrate', 'deploy', '--schema', SCHEMA_PATH], databaseUrl);
}

async function apply(databaseUrl, manifest, inspection) {
  const actions = [];

  if (inspection.state === 'UNKNOWN') {
    throw new Rejected(`unknown database state, refusing to change anything: ${inspection.reason}`);
  }

  if (inspection.state === 'EMPTY') {
    actions.push('apply full versioned history');
    deploy(databaseUrl);
  } else if (inspection.state === 'LEGACY_BASELINE') {
    actions.push(`guard baseline state, mark ${manifest.baseline} applied, deploy the rest`);
    await guardLegacy(databaseUrl, BASELINE_SCHEMA_PATH, 'baseline');
    resolveApplied(databaseUrl, manifest.baseline);
    deploy(databaseUrl);
  } else if (inspection.state === 'LEGACY_CURRENT') {
    actions.push('guard current legacy schema, mark the whole versioned history applied');
    await guardLegacy(databaseUrl, SCHEMA_PATH, 'the versioned history');
    for (const entry of manifest.migrations) {
      resolveApplied(databaseUrl, entry.name);
    }
  } else if (inspection.state === 'TRACKED') {
    if (inspection.pending.length === 0) {
      actions.push('no pending migrations');
    } else {
      actions.push(`deploy ${inspection.pending.length} pending migration(s)`);
      deploy(databaseUrl);
    }
  } else {
    throw new Rejected(`unsupported state: ${inspection.state}`, 1);
  }

  if (!schemaDiff(databaseUrl, SCHEMA_PATH).equal) {
    throw new Rejected(
      'verification failed: database schema still differs from schema.prisma after the upgrade',
      EXIT_VERIFY_FAILED,
    );
  }

  return actions;
}

function parseArgs(argv) {
  const options = { command: argv[0], json: false, databaseUrl: undefined };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--database-url') {
      options.databaseUrl = argv[index + 1];
      index += 1;
    } else if (arg.startsWith('--database-url=')) {
      options.databaseUrl = arg.slice('--database-url='.length);
    } else {
      throw new Rejected(`unknown argument: ${arg}`, 1);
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

  const actions = await apply(databaseUrl, manifest, inspection);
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
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`db-upgrade: ${message}\n`);
  process.exit(error && error.exitCode ? error.exitCode : 1);
});
