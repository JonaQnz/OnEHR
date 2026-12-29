'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'mcp-proof.mjs');
const FIXTURE = path.join(ROOT, 'tests', 'deploy', 'fixtures', 'fake-mcp-server.mjs');
const SMOKE = path.join(ROOT, 'scripts', 'integration-smoke.sh');

function loadProof() {
  return import(pathToFileURL(SCRIPT).href);
}

test('runMcpSession: lists tools and returns the echoed tool result', async () => {
  const { runMcpSession } = await loadProof();
  const session = await runMcpSession(
    [process.execPath, FIXTURE],
    [{ name: 'echo', arguments: { a: 1 } }],
    { timeoutMs: 10000 },
  );
  assert.deepEqual(session.tools, ['echo', 'fail']);
  assert.equal(session.results.length, 1);
  assert.equal(session.results[0].content[0].type, 'text');
  assert.deepEqual(JSON.parse(session.results[0].content[0].text), { a: 1 });
});

test('runMcpSession: a call to an unknown tool rejects with a JSON-RPC error', async () => {
  const { runMcpSession } = await loadProof();
  await assert.rejects(
    () =>
      runMcpSession(
        [process.execPath, FIXTURE],
        [{ name: 'does_not_exist', arguments: {} }],
        { timeoutMs: 10000 },
      ),
    /JSON-RPC error|Unknown tool/,
  );
});

test('runMcpSession: a non-existent binary rejects', async () => {
  const { runMcpSession } = await loadProof();
  await assert.rejects(
    () =>
      runMcpSession(
        [path.join(ROOT, 'tests', 'deploy', 'fixtures', 'no-such-mcp-binary')],
        [],
        { timeoutMs: 10000 },
      ),
    /ENOENT|exited|failed|spawn/i,
  );
});

test('scripts/integration-smoke.sh: runs the MCP proof after the smoke flow and sets its project', () => {
  const script = fs.readFileSync(SMOKE, 'utf8');
  const smokeIndex = script.indexOf('node scripts/smoke-test.mjs');
  const proofIndex = script.indexOf('node scripts/mcp-proof.mjs');
  assert.ok(smokeIndex >= 0, 'runs scripts/smoke-test.mjs');
  assert.ok(proofIndex > smokeIndex, 'runs scripts/mcp-proof.mjs after scripts/smoke-test.mjs');
  assert.ok(
    script.includes('MCP_PROOF_COMPOSE_PROJECT="$PROOF_PROJECT"'),
    'passes the proof compose project via MCP_PROOF_COMPOSE_PROJECT',
  );
});

test('scripts/integration-smoke.sh: the proof stack runs with APP_ENV=test', () => {
  const script = fs.readFileSync(SMOKE, 'utf8');
  assert.ok(script.includes('APP_ENV=test'), 'contains APP_ENV=test');
  assert.ok(!script.includes('APP_ENV=proof'), 'does not contain APP_ENV=proof');
});

test('seededTemplateIds: reads every seeded *.opt.xml fixture template_id', async () => {
  const { seededTemplateIds } = await loadProof();
  const dir = path.join(ROOT, 'tests', 'fixtures', 'ui-test-templates');
  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.opt.xml'));
  const ids = seededTemplateIds(dir);
  assert.equal(ids.length, files.length);
  assert.ok(ids.includes('ui_test_vital_signs_icu.v1'), 'includes ui_test_vital_signs_icu.v1');
  assert.ok(ids.includes('ui_test_aufnahme.v1'), 'includes ui_test_aufnahme.v1');
});

test('missingTemplateIds: reports ids not present in the listed text', async () => {
  const { missingTemplateIds } = await loadProof();
  assert.deepEqual(
    missingTemplateIds(['a.v1', 'b.v1'], '[{"template_id":"a.v1"}]'),
    ['b.v1'],
  );
  assert.deepEqual(missingTemplateIds(['a.v1', 'b.v1'], undefined), ['a.v1', 'b.v1']);
});

test('waitForSeededTemplates: resolves once every seeded id is listed', async () => {
  const { waitForSeededTemplates } = await loadProof();
  let calls = 0;
  const text = await waitForSeededTemplates(
    async () => {
      calls += 1;
      return calls === 1 ? '[]' : '{"template_id":"a.v1"} {"template_id":"b.v1"}';
    },
    ['a.v1', 'b.v1'],
    { attempts: 3, delayMs: 0 },
  );
  assert.equal(calls, 2);
  assert.ok(text.includes('a.v1'));
  assert.ok(text.includes('b.v1'));
});

test('waitForSeededTemplates: rejects after all attempts when seeded ids never appear', async () => {
  const { waitForSeededTemplates } = await loadProof();
  let calls = 0;
  await assert.rejects(
    () =>
      waitForSeededTemplates(
        async () => {
          calls += 1;
          return '[]';
        },
        ['a.v1', 'b.v1'],
        { attempts: 3, delayMs: 0 },
      ),
    (error) => {
      assert.match(error.message, /seeded templates missing after 3 attempts/);
      assert.match(error.message, /b\.v1/);
      return true;
    },
  );
  assert.equal(calls, 3);
});

test('scripts/integration-smoke.sh: cleanup appends the test template seed lines', () => {
  const script = fs.readFileSync(SMOKE, 'utf8');
  const cleanupStart = script.indexOf('cleanup() {');
  const trapIndex = script.indexOf('trap cleanup EXIT');
  const seedIndex = script.indexOf("grep -F '[TEST TEMPLATE SEED]'");
  assert.ok(cleanupStart >= 0, 'has cleanup()');
  assert.ok(seedIndex > cleanupStart, 'grep for [TEST TEMPLATE SEED] is in cleanup()');
  assert.ok(seedIndex < trapIndex, 'grep for [TEST TEMPLATE SEED] is before trap cleanup EXIT');
});

test('scripts/mcp-proof.mjs: waits for seeded templates before the test_Diagnosis upload', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const waitIndex = source.indexOf('waitForSeededTemplates(listOnce');
  const fixtureIndex = source.indexOf('test_Diagnosis.v1.1.1.opt.xml');
  assert.ok(waitIndex >= 0, 'main() waits for seeded templates');
  assert.ok(fixtureIndex >= 0, 'main() uploads test_Diagnosis');
  assert.ok(waitIndex < fixtureIndex, 'waits for seeded templates before test_Diagnosis');
});
