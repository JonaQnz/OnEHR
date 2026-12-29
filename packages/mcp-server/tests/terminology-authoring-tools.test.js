import assert from 'node:assert/strict';
import test from 'node:test';
import { registerTerminologyAuthoringTools } from '../dist/tools/terminologyAuthoringTools.js';

/** In-memory stand-in for the manage routes, including the revision check. */
function setup({ prefix = 'ai-test', base = 'https://x/', providers = [{ id: 'hapi', capabilities: ['search', 'manage'] }], failOn } = {}) {
  const lists = new Map(); const writes = [];
  const edit = (id, revision, change) => {
    const list = lists.get(id);
    if (String(list.revision) !== revision) throw new Error('409 revision conflict');
    change(list); list.revision += 1; writes.push(id);
    return { revision: String(list.revision) };
  };
  const summary = ([terminologyId, list]) => ({ terminologyId, bindingId: `${base}${terminologyId}`, bindingVersion: String(list.version), label: list.label, namespace: `urn:cs:${terminologyId}`, status: list.status, conceptCount: list.concepts.length, revision: String(list.revision) });
  const parse = (path) => { const url = new URL(path, 'http://x'); return { parts: url.pathname.split('/').slice(5).map(decodeURIComponent) }; };
  const api = {
    get: async (path) => {
      if (path === '/api/terminology/providers') return providers;
      const { parts } = parse(path);
      return parts[1] === 'concepts' ? structuredClone(lists.get(parts[0]).concepts) : [...lists].map(summary);
    },
    post: async (path, body) => {
      const { parts } = parse(path); writes.push(path);
      if (parts[1] === 'publish') { const list = lists.get(parts[0]); list.status = 'published'; list.revision += 1; return summary([parts[0], list]); }
      if (lists.has(body.id)) throw new Error('409 already exists');
      lists.set(body.id, { label: body.label, version: 1, status: 'draft', revision: 1, concepts: [] });
      return summary([body.id, lists.get(body.id)]);
    },
    put: async (path, { concept, expectedRevision }) => {
      if (concept.code === failOn) throw new Error('502 server refused');
      return edit(parse(path).parts[0], expectedRevision, (list) => { list.concepts = [...list.concepts.filter((entry) => entry.code !== concept.code), concept]; });
    },
  };
  const handlers = {};
  registerTerminologyAuthoringTools({ registerTool: (name, _config, handler) => { handlers[name] = handler; } }, api, prefix);
  return { handlers, writes };
}
const json = (result) => { assert.ok(!result.isError, result.content[0].text); return JSON.parse(result.content[0].text); };
const failure = (result) => { assert.equal(result.isError, true); return result.content[0].text; };
const concepts = [{ code: 'a/1', display: 'Eins' }, { code: 'b', display: 'Zwei' }];

test('create, correct the draft, publish; a published list is not changed any more', async () => {
  const { handlers, writes } = setup();
  const created = json(await handlers.create_terminology({ id: 'ai-test-grund', label: 'Grund', concepts }));
  assert.equal(created.status, 'draft');
  assert.deepEqual(created.concepts, concepts);
  const changed = json(await handlers.update_terminology({ id: 'ai-test-grund', concepts: [{ code: 'b', display: 'Neu' }] }));
  assert.deepEqual(changed.concepts, [concepts[0], { code: 'b', display: 'Neu' }]);
  assert.equal(json(await handlers.publish_terminology({ id: 'ai-test-grund' })).status, 'published');
  const before = writes.length;
  assert.match(failure(await handlers.update_terminology({ id: 'ai-test-grund', concepts })), /new id/);
  assert.match(failure(await handlers.publish_terminology({ id: 'ai-test-grund' })), /no draft/);
  assert.equal(writes.length, before);
});

test('lists with a urn address are refused with the setting to change', async () => {
  const { handlers, writes } = setup({ base: 'urn:formbuilder:custom:valueset:' });
  assert.match(failure(await handlers.create_terminology({ id: 'ai-test-x', label: 'x', concepts })), /Canonical-Base/);
  assert.match(failure(await handlers.publish_terminology({ id: 'ai-test-x' })), /Canonical-Base/);
  assert.equal(writes.length, 1);
});

test('ids outside the prefix are refused by every tool, before any write', async () => {
  const { handlers, writes } = setup();
  for (const id of ['icd-10', 'ai-testfoo', 'x-ai-test-y']) {
    assert.match(failure(await handlers.create_terminology({ id, label: 'x', concepts })), /starts with "ai-test-"/);
    assert.match(failure(await handlers.update_terminology({ id, concepts })), /starts with/);
    assert.match(failure(await handlers.publish_terminology({ id })), /starts with/);
  }
  assert.equal(writes.length, 0);
});

test('duplicates, unknown lists and read-only servers save nothing', async () => {
  const { handlers, writes } = setup();
  assert.match(failure(await handlers.create_terminology({ id: 'ai-test-x', label: 'x', concepts: [concepts[0], concepts[0]] })), /listed twice/);
  assert.match(failure(await handlers.update_terminology({ id: 'ai-test-x', concepts })), /does not exist/);
  assert.equal(writes.length, 0);
  assert.match(failure(await setup({ providers: [{ id: 'ro', capabilities: ['search'] }] }).handlers.create_terminology({ id: 'ai-test-x', label: 'x', concepts })), /No terminology server/);
});

test('a broken-off save says how much was stored', async () => {
  const { handlers } = setup({ failOn: 'b' });
  assert.match(failure(await handlers.create_terminology({ id: 'ai-test-x', label: 'x', concepts })), /Only 1 of 2 .*update_terminology/);
});
