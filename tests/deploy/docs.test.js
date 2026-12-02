'use strict';

// Deployment documentation tests.
//
// These keep docs/deployment.md in sync with the deploy files and the host
// proof script. They only read text files, so they work in a pipeline
// checkout without .git.
//
// AGENTS.md is agent configuration and is not written by workers, so the
// conventions are documented here in docs/deployment.md instead.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

test('docs/deployment.md documents the versioned startup and its one-time rollout', () => {
  const deployment = read('docs/deployment.md');

  for (const expected of [
    'scripts/start-app.sh',
    'db-upgrade.mjs apply',
    'db-upgrade.mjs plan',
    '## One-time rollout for existing instances',
    '### Prerequisites',
    'pg_dump',
    'LEGACY_CURRENT',
    'verification: PASS',
    'UNKNOWN',
    'roll back',
    'previous image',
    'Dockerfile.api',
  ]) {
    assert.ok(
      deployment.includes(expected),
      `docs/deployment.md must mention ${expected}`,
    );
  }

  // Normal startup only verifies; a legacy database is adopted by the
  // documented one-shot apply, never by a routine container restart.
  assert.ok(
    deployment.includes('apply --startup'),
    'docs/deployment.md must document the startup flag (apply --startup)',
  );
  assert.ok(
    deployment.includes(
      'node scripts/db-upgrade.mjs apply --startup --database-url "$DATABASE_URL"',
    ),
    'docs/deployment.md must show the normal startup invocation',
  );
  assert.ok(
    deployment.includes('before any `prisma migrate resolve`'),
    'docs/deployment.md must state that startup refuses a legacy shape before any resolve',
  );

  // Preflight reference verification needs CREATE DATABASE and leaves the
  // target untouched; exit 3 must not promise that nothing changed.
  for (const expected of [
    'CREATE DATABASE',
    'checksum-verified prefix',
    'target schema',
    'partial change',
  ]) {
    assert.ok(
      deployment.includes(expected),
      `docs/deployment.md must mention ${expected} for the upgrade preflight and exit codes`,
    );
  }

  const rolloutStart = deployment.indexOf(
    '### One-time rollout for existing instances',
  );
  assert.ok(
    rolloutStart >= 0,
    'docs/deployment.md must document the one-time rollout',
  );
  const rollout = deployment.slice(rolloutStart);

  // The app is stopped before the backup, the backup and copy validation come
  // before the one-shot adoption, and only then does compose start the stack.
  const stopApp = rollout.indexOf(
    'docker compose -f compose.yaml -p onehr-prod stop app',
  );
  const backup = rollout.indexOf('pg_dump -U onehr onehr');
  const adoption = rollout.indexOf(
    `sh -c 'node scripts/db-upgrade.mjs apply --database-url "$DATABASE_URL"'`,
  );
  const composeUp = rollout.indexOf(
    'docker compose -f compose.yaml -p onehr-prod up -d',
  );

  assert.ok(stopApp >= 0, 'the rollout must stop only the app before adoption');
  assert.ok(backup > stopApp, 'the app must be stopped before the rollout backup');
  assert.ok(
    adoption > backup,
    'the one-shot adoption must follow the backup and restored-copy validation',
  );
  assert.ok(
    composeUp > adoption,
    'the one-shot adoption must run before compose up starts the API',
  );

  // Exit 3 recovery keeps the pre-rollout backup and inspects the failed
  // state on a separate, isolated restore before retrying.
  for (const expected of [
    'onehr-prod-${STAMP}-failed.sql',
    'onehr-failed-check',
  ]) {
    assert.ok(
      rollout.includes(expected),
      `docs/deployment.md must document ${expected} for the exit 3 recovery`,
    );
  }
  assert.ok(
    rollout.includes('partial change may already be present'),
    'docs/deployment.md must not claim exit 3 left the database unchanged',
  );

  assert.ok(
    !deployment.includes('Startup is unchanged in this package'),
    'docs/deployment.md must not claim startup still uses db push',
  );
});

test('docs/deployment.md documents the deploy conventions and host proof', () => {
  const deployment = read('docs/deployment.md');
  for (const expected of [
    'tests/deploy/',
    '`Dockerfile`',
    '`compose.yaml`',
    'docs/deployment.md',
    'scripts/integration-smoke.sh',
    'test.integration',
    '## Host proof (test.integration)',
    'onehr-proof',
    'SMOKE_WAIT_S',
    'reports/integration-smoke.txt',
    'POST /api/forms',
    'ONEHR_TEST_POSTGRES_URL',
    'ONEHR_TEST_REQUIRE_POSTGRES=1',
    'postgres:15-alpine',
    '== db upgrade proof',
    'docker rm -f -v',
    'triggers',
  ]) {
    assert.ok(
      deployment.includes(expected),
      `docs/deployment.md must mention ${expected}`,
    );
  }
  assert.ok(
    !deployment.includes('Result on 2026-11-29'),
    'the one-off local result line is replaced by the host proof',
  );
});

test('the credential audit records the redacted finding and rotation path', () => {
  const audit = read('docs/security/credential-audit.md');
  assert.match(audit, /apps\/data\/config\.json` \| `json-secret-field` \| `9638743c65` \| none/);
  assert.match(audit, /Rotate the EHRbase credential or confirm it is retired/);
  assert.match(audit, /Settings → EHRbase Connections/);
});
