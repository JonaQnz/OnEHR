'use strict';

// CLI safety regression tests for scripts/db-upgrade.mjs.
//
// Each case runs the real CLI from a throwaway checkout: scripts/db-upgrade.mjs
// and the checked-in apps/api/prisma directory are copied, the Prisma CLI child
// is replaced by a stub that records operations and exits with a controlled
// status, and pg.Client is replaced by an in-memory stub. Nothing here needs a
// PostgreSQL server, Docker or a network connection.
//
// Stub control and call logs live only in the temp directory and are removed in
// finally blocks. Synthetic credentials never reach the test output.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'db-upgrade.mjs');
const PRISMA_DIR = path.join(ROOT, 'apps', 'api', 'prisma');

// Clearly synthetic values; never a real database or credential. The userinfo
// is joined into the URL at runtime so this file holds no literal URL
// credential (scripts/secret-scan.js rule url-credentials).
const SYNTH_USERINFO = 'onehr_synth:synth-pass';
const DATABASE_URL = `postgresql://${SYNTH_USERINFO}@127.0.0.1:5432/onehr_synth?schema=public`;

const PG_STUB = String.raw`'use strict';
const fs = require('node:fs');
const path = require('node:path');

const stubDir = process.env.ONEHR_TEST_STUB_DIR;

function control() {
  return JSON.parse(fs.readFileSync(path.join(stubDir, 'control.json'), 'utf8'));
}

function log(line) {
  fs.appendFileSync(path.join(stubDir, 'pg.log'), line + '\n');
}

class Client {
  constructor(config) {
    this.config = config;
  }

  async connect() {
    log('connect');
  }

  async query(sql) {
    const state = control();
    if (/to_regclass/.test(sql)) {
      return { rows: [{ table: state.hasMigrationTable ? '_prisma_migrations' : null }] };
    }
    if (/information_schema\.tables/.test(sql)) {
      return { rows: (state.tables || []).map(function (name) { return { table_name: name }; }) };
    }
    if (/_prisma_migrations/.test(sql)) {
      return { rows: state.migrationRows || [] };
    }
    if (/^\s*CREATE\s+DATABASE/i.test(sql)) {
      if (state.scratchCreateFails) {
        const error = new Error('permission denied to create database');
        error.code = '42501';
        throw error;
      }
      return { rows: [] };
    }
    if (/^\s*DROP\s+DATABASE/i.test(sql)) {
      if (state.scratchDropFails) throw new Error('synthetic drop database failure');
      return { rows: [] };
    }
    // Reference-replay helpers may issue additional bookkeeping queries; they
    // never need rows from this in-memory stub.
    return { rows: [] };
  }

  // The script must quote generated identifiers itself; provide the standard
  // helper in case it asks the client to do so.
  escapeIdentifier(value) {
    return '"' + String(value).replace(/"/g, '""') + '"';
  }

  async end() {
    log('end');
  }
}

module.exports = { Client: Client };
`;

const PRISMA_STUB = String.raw`'use strict';
const fs = require('node:fs');
const path = require('node:path');

const stubDir = process.env.ONEHR_TEST_STUB_DIR;
const control = JSON.parse(fs.readFileSync(path.join(stubDir, 'control.json'), 'utf8'));
const args = process.argv.slice(2);
const operation = args.slice(0, 2).join(' ');
const databaseUrl = process.env.DATABASE_URL || '';
const shownArgs = args.map(function (arg) {
  return databaseUrl && arg.indexOf(databaseUrl) !== -1 ? '<database-url>' : arg;
});
// A reference comparison plays the recorded prefix into a scratch database;
// it is recognised by the destination datasource (or --to-empty), never by a
// URL. The --from-schema-datasource flag alone is also used by the normal
// schema comparison, so it is not a reference marker.
const reference =
  args.indexOf('--to-schema-datasource') !== -1 || args.indexOf('--to-empty') !== -1;
const schemaIndex = args.indexOf('--schema');
const schemaPath = schemaIndex === -1 ? '' : args[schemaIndex + 1];
const destination = /[\\/]apps[\\/]api[\\/]prisma[\\/]schema\.prisma$/.test(schemaPath)
  ? 'target'
  : 'scratch';
fs.appendFileSync(
  path.join(stubDir, 'prisma.log'),
  JSON.stringify({
    operation: operation,
    args: shownArgs,
    reference: reference,
    destination: destination,
  }) + '\n',
);

if (operation === 'migrate diff') {
  if (control.diffFails) {
    process.stderr.write('Error: cannot connect to ' + control.fakeUrl + '\n');
    process.stderr.write('credential used: ' + control.decodedMarker + '\n');
    process.exit(1);
  }
  if (reference) {
    const equal = args.indexOf('--to-empty') !== -1
      ? control.emptyReferenceEqual !== false
      : control.referenceEqual !== false;
    process.stdout.write(equal ? '' : 'ALTER TABLE "synthetic" ADD COLUMN "drift" text;\n');
    process.exit(0);
  }
  const targetIndex = args.indexOf('--to-schema-datamodel');
  const target = targetIndex === -1 ? '' : args[targetIndex + 1];
  const isBaseline = /(^|[\/])baseline[\/]schema\.prisma$/.test(target);
  const equal = isBaseline ? control.baselineEqual !== false : control.currentEqual !== false;
  process.stdout.write(equal ? '' : 'ALTER TABLE "synthetic" ADD COLUMN "drift" text;\n');
  process.exit(0);
}

if (operation === 'migrate deploy') {
  if (destination === 'scratch' && control.scratchDeployFails) {
    process.stderr.write('Error: scratch migrate deploy failed\n');
    process.exit(1);
  }
  if (destination === 'target' && control.deployFails) {
    process.stderr.write('Error: migrate deploy failed\n');
    process.exit(1);
  }
  process.exit(0);
}

if (operation === 'migrate resolve') {
  if (control.resolveFails) {
    process.stderr.write('Error: migrate resolve failed\n');
    process.exit(1);
  }
  process.exit(0);
}

process.stderr.write('stub: unexpected operation ' + operation + '\n');
process.exit(42);
`;

// A throwaway checkout shaped like the repository (scripts/ plus the checked-in
// prisma directory) with stub `pg` and Prisma CLI modules. The control object
// drives both stubs; call logs record which operations ran.
function fixture(control) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-db-upgrade-cli-'));

  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts', 'db-upgrade.mjs'));
  fs.cpSync(PRISMA_DIR, path.join(dir, 'apps', 'api', 'prisma'), { recursive: true });

  const stubDir = path.join(dir, 'stub');
  fs.mkdirSync(stubDir);
  fs.writeFileSync(path.join(stubDir, 'control.json'), JSON.stringify(control));
  fs.writeFileSync(path.join(stubDir, 'prisma.log'), '');
  fs.writeFileSync(path.join(stubDir, 'pg.log'), '');

  const pgDir = path.join(dir, 'node_modules', 'pg');
  fs.mkdirSync(pgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pgDir, 'package.json'),
    JSON.stringify({ name: 'pg', version: '0.0.0', main: 'index.js' }),
  );
  fs.writeFileSync(path.join(pgDir, 'index.js'), PG_STUB);

  const prismaBuild = path.join(dir, 'node_modules', 'prisma', 'build');
  fs.mkdirSync(prismaBuild, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'node_modules', 'prisma', 'package.json'),
    JSON.stringify({ name: 'prisma', version: '0.0.0', main: 'build/index.js' }),
  );
  fs.writeFileSync(path.join(prismaBuild, 'index.js'), PRISMA_STUB);

  function readLog(name) {
    return fs
      .readFileSync(path.join(stubDir, name), 'utf8')
      .split('\n')
      .filter(Boolean);
  }

  return {
    dir,
    stubDir,
    run(args) {
      return spawnSync(process.execPath, [path.join(dir, 'scripts', 'db-upgrade.mjs'), ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, ONEHR_TEST_STUB_DIR: stubDir },
      });
    },
    prismaCalls() {
      return readLog('prisma.log').map((line) => JSON.parse(line));
    },
    mutatingCalls() {
      return this.prismaCalls().filter(
        (call) => call.operation === 'migrate resolve' || call.operation === 'migrate deploy',
      );
    },
    deployCalls(destination) {
      return this.prismaCalls().filter(
        (call) =>
          call.operation === 'migrate deploy' &&
          (!destination || call.destination === destination),
      );
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function output(result) {
  return `${result.stdout || ''}${result.stderr || ''}`;
}

// A legacy database that already equals the target schema is adopted by a
// plain `apply`, but startup must refuse it and point to the one-time adoption.
for (const legacy of [
  { name: 'LEGACY_CURRENT', control: { currentEqual: true, baselineEqual: false } },
  { name: 'LEGACY_BASELINE', control: { currentEqual: false, baselineEqual: true } },
]) {
  test(`apply --startup refuses a ${legacy.name} database before any Prisma write`, () => {
    const box = fixture({ hasMigrationTable: false, tables: ['forms'], ...legacy.control });
    try {
      const result = box.run(['apply', '--startup', '--database-url', DATABASE_URL]);
      assert.equal(result.status, 2, 'startup must reject a legacy state with exit 2');
      assert.match(result.stderr, /docs\/deployment\.md/, 'message points to the adoption docs');
      assert.match(result.stderr, /one[- ]time|adopt/i, 'message names the one-time adoption');
      assert.equal(box.mutatingCalls().length, 0, 'no migrate resolve/deploy before rejection');
      assert.ok(!output(result).includes('synth-pass'), 'the URL password is never printed');
    } finally {
      box.cleanup();
    }
  });
}

test('a failed schema comparison exits 1 with safe diagnostics and no URL in its arguments', () => {
  const fakeUserinfo = 'synth_user:synth%2Dsecret';
  const fakeUrl = `postgresql://${fakeUserinfo}@127.0.0.1:59999/synth_db`;
  const decodedMarker = 'synth-decoded-credential-marker';
  const box = fixture({
    hasMigrationTable: false,
    tables: ['forms'],
    diffFails: true,
    fakeUrl,
    decodedMarker,
  });
  try {
    const result = box.run(['apply', '--database-url', DATABASE_URL]);
    const text = output(result);

    assert.equal(result.status, 1, 'a pre-write tooling error must exit 1');
    assert.match(result.stderr, /migrate diff/, 'diagnostics name the fixed operation');
    assert.match(result.stderr, /(?:exit|status)[^0-9]*1\b/i, 'diagnostics carry the numeric status');

    const secrets = [DATABASE_URL, 'synth-pass', fakeUrl, 'synth%2Dsecret', decodedMarker];
    secrets.forEach((secret, index) => {
      assert.ok(!text.includes(secret), `diagnostics must not include synthetic secret #${index}`);
    });

    const diffCall = box.prismaCalls().find((call) => call.operation === 'migrate diff');
    assert.ok(diffCall, 'the schema comparison must have run');
    assert.ok(
      !diffCall.args.includes('<database-url>'),
      'failed comparison arguments must not carry the URL',
    );
    assert.ok(
      !diffCall.args.some((arg) => /postgres(?:ql)?:\/\//.test(arg)),
      'failed comparison arguments must not carry a postgres URL',
    );
    assert.equal(box.mutatingCalls().length, 0, 'a failed comparison precedes any write');
  } finally {
    box.cleanup();
  }
});

test('a mutation whose Prisma child fails is an unverified upgrade (exit 3)', () => {
  const box = fixture({ hasMigrationTable: false, tables: [], deployFails: true });
  try {
    const result = box.run(['apply', '--database-url', DATABASE_URL]);

    assert.equal(result.status, 3, 'a failed write attempt leaves the outcome unverified');
    const mutations = box.mutatingCalls();
    assert.ok(mutations.length > 0, 'a mutating Prisma operation must have been attempted');
    assert.ok(
      mutations.some((call) => call.operation === 'migrate deploy'),
      'the deploy was attempted before the failure',
    );
    assert.match(result.stderr, /inspect/i, 'message tells the reader to inspect the database');
    assert.match(result.stderr, /recover/i, 'message tells the reader to follow recovery');
    assert.ok(!output(result).includes('synth-pass'), 'the URL password is never printed');
  } finally {
    box.cleanup();
  }
});

// A table-free database without migration history is only EMPTY when its
// schema equals an empty schema: a leftover enum must be refused before any
// Prisma write, while a really empty database still receives the history.
test('a table-free database with leftover schema objects is rejected by plan and apply before any write', () => {
  const box = fixture({ hasMigrationTable: false, tables: [], emptyReferenceEqual: false });
  try {
    for (const args of [['plan'], ['apply', '--startup'], ['apply']]) {
      const result = box.run([...args, '--json', '--database-url', DATABASE_URL]);
      assert.equal(result.status, 2, output(result));
      const report = JSON.parse(result.stdout.trim().split('\n').pop());
      assert.equal(report.state, 'UNKNOWN');
      assert.match(report.reason, /no tables and no migration history/);
      assert.ok(!output(result).includes('synth-pass'), 'the URL password is never printed');
    }
    assert.ok(
      box.prismaCalls().some((call) => call.operation === 'migrate diff' && call.args.includes('--to-empty')),
      'the schema is compared with an empty schema',
    );
    assert.equal(box.mutatingCalls().length, 0, 'no migrate resolve/deploy before the rejection');
  } finally {
    box.cleanup();
  }
});

test('a really empty database is compared with an empty schema before startup deploys the history', () => {
  const box = fixture({ hasMigrationTable: false, tables: [] });
  try {
    const result = box.run(['apply', '--startup', '--json', '--database-url', DATABASE_URL]);
    assert.equal(result.status, 0, output(result));
    const report = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(report.state, 'EMPTY');
    const calls = box.prismaCalls();
    const emptyDiff = calls.findIndex(
      (call) => call.operation === 'migrate diff' && call.args.includes('--to-empty'),
    );
    const deploy = calls.findIndex(
      (call) => call.operation === 'migrate deploy' && call.destination === 'target',
    );
    assert.ok(emptyDiff !== -1, 'an empty-schema comparison must run');
    assert.ok(deploy > emptyDiff, 'the comparison runs before the deploy');
    assert.equal(box.deployCalls('target').length, 1);
  } finally {
    box.cleanup();
  }
});

test('plain apply keeps adopting a legacy current database in one shot', () => {
  const box = fixture({ hasMigrationTable: false, tables: ['forms'], currentEqual: true });
  try {
    const result = box.run(['apply', '--database-url', DATABASE_URL]);

    assert.equal(result.status, 0, 'plain apply is the deliberate adoption operation');
    const mutations = box.mutatingCalls();
    assert.ok(mutations.length > 0, 'plain apply must still mark the history applied');
    assert.ok(
      mutations.every((call) => call.operation === 'migrate resolve'),
      'the legacy current adoption only resolves, it does not deploy DDL',
    );
    assert.match(result.stdout, /verification: PASS/);
  } finally {
    box.cleanup();
  }
});

test('plan still classifies a supported legacy schema without writing', () => {
  const box = fixture({ hasMigrationTable: false, tables: ['forms'], currentEqual: true });
  try {
    const result = box.run(['plan', '--json', '--database-url', DATABASE_URL]);

    assert.equal(result.status, 0, 'plan classifies a supported schema with exit 0');
    const report = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(report.state, 'LEGACY_CURRENT');
    assert.equal(box.mutatingCalls().length, 0, 'plan never mutates');
  } finally {
    box.cleanup();
  }
});

// A checksum-verified history prefix must only be accepted after its physical
// schema equals a replay of exactly that prefix. A prefix can legitimately
// differ from schema.prisma (pending migrations), so comparing only against the
// final datamodel hides drift that a later deploy would build upon.
function trackedPrefixRows(count) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(PRISMA_DIR, 'upgrade-manifest.json'), 'utf8'),
  );
  return manifest.migrations.slice(0, count).map((entry) => ({
    migration_name: entry.name,
    checksum: entry.checksum,
    finished_at: '2026-01-01T00:00:00Z',
    rolled_back_at: null,
  }));
}

function assertNoUrlArguments(box) {
  for (const call of box.prismaCalls()) {
    assert.ok(
      !call.args.some((arg) => /postgres(?:ql)?:\/\//.test(arg)),
      `prisma ${call.operation} must not carry a database URL in its arguments`,
    );
  }
}

test('a drifted tracked prefix is rejected by plan and apply before any target migration', () => {
  const box = fixture({
    hasMigrationTable: true,
    tables: ['_prisma_migrations', 'forms'],
    migrationRows: trackedPrefixRows(2),
    // A proper prefix differs from the final datamodel because migrations are
    // still pending; that nonempty comparator diff must not hide drift.
    currentEqual: false,
    // The target differs from a replay of the two recorded migrations.
    referenceEqual: false,
  });
  try {
    const plan = box.run(['plan', '--json', '--database-url', DATABASE_URL]);
    assert.equal(plan.status, 2, output(plan));
    const planReport = JSON.parse(plan.stdout.trim().split('\n').pop());
    assert.equal(planReport.state, 'UNKNOWN');
    assert.match(planReport.reason, /drift|replay/i);

    const apply = box.run(['apply', '--json', '--database-url', DATABASE_URL]);
    assert.equal(apply.status, 2, output(apply));
    const applyReport = JSON.parse(apply.stdout.trim().split('\n').pop());
    assert.equal(applyReport.state, 'UNKNOWN');
    assert.match(applyReport.reason, /drift|replay/i);

    assert.equal(
      box.deployCalls('target').length,
      0,
      'a drifted prefix must never receive the pending migrations',
    );
    assert.equal(
      box.mutatingCalls().filter((call) => call.destination === 'target').length,
      0,
      'no migrate resolve/deploy may touch the target',
    );
    assert.ok(
      box.deployCalls('scratch').length >= 1,
      'the recorded prefix is replayed into a scratch database before deciding',
    );
    assertNoUrlArguments(box);
  } finally {
    box.cleanup();
  }
});

test('a failed scratch reference blocks the target mutation (pre-write exit 1)', () => {
  const box = fixture({
    hasMigrationTable: true,
    tables: ['_prisma_migrations', 'forms'],
    migrationRows: trackedPrefixRows(2),
    currentEqual: false,
    referenceEqual: true,
    scratchCreateFails: true,
  });
  try {
    const result = box.run(['apply', '--database-url', DATABASE_URL]);

    assert.equal(result.status, 1, output(result));
    assert.equal(
      box.deployCalls('target').length,
      0,
      'scratch tooling failure is a pre-write failure: the target is never migrated',
    );
    assert.equal(
      box.mutatingCalls().filter((call) => call.destination === 'target').length,
      0,
      'no migrate resolve/deploy may touch the target',
    );
    assert.ok(!output(result).includes('synth-pass'), 'the URL password is never printed');
  } finally {
    box.cleanup();
  }
});
