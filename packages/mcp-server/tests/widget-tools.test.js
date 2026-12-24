import assert from 'node:assert/strict';
import test from 'node:test';
import { registerWidgetTools } from '../dist/tools/widgetTools.js';

function setup(namespace) {
  const calls = []; const handlers = {};
  const api = { post: async (path, body) => { calls.push(['POST', path, body]); return body; }, put: async (path, body) => { calls.push(['PUT', path, body]); return body; } };
  registerWidgetTools({ registerTool: (name, _config, handler) => { handlers[name] = handler; } }, api, namespace);
  return { calls, handlers };
}
const query = { packageName: 'org.vitagroup', name: 'x', query: 'SELECT e/ehr_id/value AS id FROM EHR e' };

test('with a namespace, queries outside it are refused before anything is sent', async () => {
  const { calls, handlers } = setup('ai-test');
  for (const result of [await handlers.create_aql_function(query), await handlers.update_aql_function({ id: '1', ...query })]) {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /only create or change AQL queries in packageName "ai-test"/);
  }
  assert.deepEqual(calls, []);
});

test('queries inside the namespace are saved, and without a namespace nothing is restricted', async () => {
  const restricted = setup('ai-test');
  await restricted.handlers.create_aql_function({ ...query, packageName: 'ai-test' });
  await restricted.handlers.update_aql_function({ id: '1', ...query, packageName: 'ai-test' });
  assert.deepEqual(restricted.calls.map(([method, path]) => `${method} ${path}`), ['POST /api/functions/aql', 'PUT /api/functions/aql/1']);
  const open = setup(undefined);
  await open.handlers.create_aql_function(query);
  assert.equal(open.calls.length, 1);
});
