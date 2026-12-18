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
