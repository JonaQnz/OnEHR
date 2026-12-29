'use strict';

// Platform startup tests.
//
// The production image must run the verified versioned upgrade
// (scripts/start-app.sh -> scripts/db-upgrade.mjs apply) before the API, and
// must never start the API when that upgrade fails. The Dockerfile CMD is
// executed here with a stubbed `node` in a temporary sandbox, so these checks
// need no database, image build or Docker daemon and never touch a host
// service.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const START_SCRIPT = path.join(ROOT, 'scripts', 'start-app.sh');
// Synthetic userinfo, joined into the URL at runtime so this file holds no
// literal URL credential (scripts/secret-scan.js rule url-credentials). It is
// deliberately not the compose.yaml default.
const FIXTURE_USERINFO = 'onehr:synthetic-startup-fixture';
const DATABASE_URL = `postgresql://${FIXTURE_USERINFO}@db:5432/onehr?schema=public`;
// The one upgrade invocation the image's start script may use: --startup keeps
// a legacy database a deployment failure instead of an implicit adoption.
const UPGRADE_COMMAND = `scripts/db-upgrade.mjs apply --startup --database-url ${DATABASE_URL}`;

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function loadYaml(relativePath) {
  return require('js-yaml').load(read(relativePath));
}

// The exec-form CMD of the production Dockerfile, e.g. ["sh", "scripts/start-app.sh"].
function dockerfileStartup() {
  const match = read('Dockerfile').match(/^CMD (\[.*\])\s*$/m);
  assert.ok(match, 'Dockerfile must define an exec-form CMD');
  return JSON.parse(match[1]);
}

// A throwaway directory that looks like the image: scripts/start-app.sh plus
// an empty apps/api. `node` is a stub that records its arguments and exits with
// a controllable status, so the test sees exactly which command ran and when.
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-startup-'));
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps', 'api'), { recursive: true });
  fs.copyFileSync(START_SCRIPT, path.join(dir, 'scripts', 'start-app.sh'));

  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const stubLog = path.join(dir, 'node.log');
  fs.writeFileSync(
    path.join(bin, 'node'),
    [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$ONEHR_STUB_LOG"',
      'case "$*" in',
      '  *db-upgrade.mjs*) exit "${ONEHR_STUB_UPGRADE_EXIT:-0}" ;;',
      '  *dist/index.js*) exit "${ONEHR_STUB_API_EXIT:-0}" ;;',
      'esac',
      'exit 1',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  return {
    dir,
    bin,
    stubLog,
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      ONEHR_STUB_LOG: stubLog,
    },
    calls() {
      if (!fs.existsSync(stubLog)) return [];
      return fs.readFileSync(stubLog, 'utf8').split('\n').filter(Boolean);
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Run the image's start command (as the Docker CMD would) inside the sandbox.
function start(extraEnv = {}) {
  const box = sandbox();
  const [command, ...args] = dockerfileStartup();
  assert.equal(command, 'sh', 'startup must run through sh in the image');
  const result = spawnSync(command, args, {
    cwd: box.dir,
    encoding: 'utf8',
    env: { ...process.env, ...box.env, ...extraEnv },
  });
  return { result, calls: box.calls(), cleanup: () => box.cleanup() };
}

test('the production image starts the API through scripts/start-app.sh', () => {
  const dockerfile = read('Dockerfile');

  assert.deepEqual(dockerfileStartup(), ['sh', 'scripts/start-app.sh']);
  assert.doesNotMatch(dockerfile, /prisma db push/, 'startup must not use db push any more');
  assert.doesNotMatch(dockerfile, /accept-data-loss/);
  assert.ok(fs.existsSync(START_SCRIPT), 'scripts/start-app.sh must exist');
});

test('a failed upgrade stops the start before the API starts', () => {
  for (const exitCode of [1, 2, 3]) {
    const run = start({ DATABASE_URL, ONEHR_STUB_UPGRADE_EXIT: String(exitCode) });
    try {
      assert.equal(run.result.status, exitCode, run.result.stderr);
      assert.deepEqual(run.calls, [UPGRADE_COMMAND]);
      assert.doesNotMatch(
        run.calls.join('\n'),
        /dist\/index\.js/,
        `the API must not start after an upgrade exit ${exitCode}`,
      );
    } finally {
      run.cleanup();
    }
  }
});

// Startup must go through the --startup path: plain `apply` is the deliberate
// one-shot adoption of a legacy (db push) database and would silently mark the
// versioned history applied. The image must instead get exit 2 from startup.
test('the upgrade runs in --startup mode so legacy adoption is never implicit', () => {
  const run = start({ DATABASE_URL });
  try {
    assert.equal(run.result.status, 0, run.result.stderr);
    assert.match(
      run.calls[0] ?? '',
      /^scripts\/db-upgrade\.mjs apply --startup --database-url \S+$/,
      'startup must run apply with --startup before --database-url',
    );
  } finally {
    run.cleanup();
  }
});

test('the versioned upgrade runs first and the API starts after it', () => {
  const run = start({ DATABASE_URL });
  try {
    assert.equal(run.result.status, 0, run.result.stderr);
    assert.deepEqual(run.calls, [UPGRADE_COMMAND, 'dist/index.js']);
  } finally {
    run.cleanup();
  }
});

// Docker sends SIGTERM to the start script only. A shell left in front of the
// API would keep it, and running requests would be killed after 10 seconds.
test('the signal to stop reaches the API through the start script', { timeout: 20_000 }, async (t) => {
  const box = sandbox();
  t.after(() => box.cleanup());
  fs.writeFileSync(
    path.join(box.bin, 'node'),
    [
      '#!/bin/sh',
      'case "$*" in *dist/index.js*) ;; *) exit 0 ;; esac',
      "trap 'echo stopped; exit 7' TERM",
      'echo started',
      'while :; do sleep 0.1; done',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const [command, ...args] = dockerfileStartup();
  const child = spawn(command, args, { cwd: box.dir, env: { ...process.env, ...box.env, DATABASE_URL }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', (part) => {
    output += part;
    if (output === 'started\n') child.kill('SIGTERM');
  });
  assert.deepEqual(await once(child, 'exit'), [7, null]);
  assert.equal(output, 'started\nstopped\n');
});

test('startup requires DATABASE_URL and does nothing without it', () => {
  const run = start({ DATABASE_URL: '' });
  try {
    assert.notEqual(run.result.status, 0);
    assert.deepEqual(run.calls, [], 'no node command may run without DATABASE_URL');
    assert.doesNotMatch(run.result.stderr, /onehr-internal/);
  } finally {
    run.cleanup();
  }
});

test('compose passes DATABASE_URL to the app that startup needs', () => {
  const compose = loadYaml('compose.yaml');
  const databaseUrl = compose.services.app.environment.DATABASE_URL;

  assert.equal(typeof databaseUrl, 'string');
  assert.match(databaseUrl, /^postgresql:\/\/onehr:/);
  assert.match(databaseUrl, /@db:5432\/onehr\?schema=public$/);
});

test('the dev split stack keeps its db push startup and stays on Dockerfile.api', () => {
  const devDockerfile = read('Dockerfile.api');

  assert.match(devDockerfile, /prisma db push/);
  assert.match(devDockerfile, /&& exec node dist\/index\.js"\]$/m, 'the signal to stop must reach the API');
  assert.doesNotMatch(devDockerfile, /scripts\/start-app\.sh/);
});
