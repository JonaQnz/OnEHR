const assert = require('node:assert/strict');
const test = require('node:test');
const { buildFormInstance } = require('openehr-engine');
const prisma = require('../dist/db/prisma').default;
const aql = require('../dist/services/aqlFunctionService');
const { formInstanceIndexRun, listFormInstances, rebuildFormInstanceIndex } = require('../dist/services/formInstanceIndexService');

const ID = (number) => `${String(number).padStart(8, '0')}-0000-4000-8000-000000000000`;
const instance = (name, savedAt, extra = {}) => ({
  formId: 'form-uid', formVersion: '1.2.0', formName: name, checksum: 'v1:sha256:abc', savedAt, author: { name: 'Dr. Beispiel' },
  parts: [{ blockId: 'main', sequence: 1, formId: 'section-uid', formVersion: '1.0.0', outcome: 'created', document: { ehrId: 'ehr-1', versionUid: 'doc::sys::1' } }],
  ...extra,
});

/** EHRbase and the table, both in memory. `writes` lists what is written to the table. */
function setup(t) {
  const documents = new Map(); const rows = new Map(); const writes = []; const queries = [];
  const state = { documents, rows, writes, queries, down: false };
  t.mock.method(console, 'warn', () => {});
  t.mock.method(aql, 'executeAqlQuery', async (query, parameters) => {
    queries.push(query);
    if (state.down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    assert.equal(query.includes('[ehr_id/value = :ehrId]'), 'ehrId' in parameters);
    const current = [...documents].filter(([, document]) => !parameters.ehrId || document.ehrId === parameters.ehrId);
    if (query.includes('COUNT(')) return [{ total: current.length }];
    if (query.includes('AS document')) {
      const { ehrId, ...uids } = parameters;
      return current.filter(([uid]) => Object.values(uids).includes(uid)).map(([uid, document]) => ({ ehrId: document.ehrId, uid, document: { ...document.content, uid: { value: uid } } }));
    }
    assert.equal(query.includes('> :after'), 'after' in parameters);
    const found = current.map(([uid]) => ({ uid })).filter(({ uid }) => !parameters.after || uid > parameters.after).sort((a, b) => (a.uid < b.uid ? -1 : 1));
    return found.slice(0, Number(/LIMIT (\d+)$/.exec(query)[1]));
  });
  const of = ({ ehrId, id = {} }) => [...rows.values()].filter((row) => (!ehrId || row.ehrId === ehrId) && (!id.gt || row.id > id.gt) && (!id.lte || row.id <= id.lte));
  t.mock.property(prisma, 'formInstance', {
    findMany: async ({ where }) => of(where).sort((a, b) => b.savedAt - a.savedAt),
    upsert: ({ where, create, update }) => { writes.push(where.id); rows.set(where.id, rows.has(where.id) ? { ...rows.get(where.id), ...update } : create); },
    deleteMany: ({ where }) => { for (const id of where.id.in) { writes.push(`-${id}`); rows.delete(id); } },
  });
  t.mock.method(prisma, '$transaction', async (steps) => Promise.all(steps));
  state.store = (id, version, value, ehrId = 'ehr-1') => {
    for (const uid of documents.keys()) if (uid.startsWith(id)) documents.delete(uid);
    documents.set(`${id}::sys::${version}`, { ehrId, content: buildFormInstance(value) });
  };
  return state;
}

test('an empty index is filled from EHRbase, a second look changes and reads nothing', async (t) => {
  const run = setup(t);
  const first = instance('Aufnahme', '2026-12-30T10:00:00.000Z', { createdWith: 'onEHR 1.0.0', author: { name: 'Dr. Beispiel', id: 'sub-1', issuer: 'https://login.example' } });
  run.store(ID(1), 1, first);
  run.store(ID(2), 3, instance('Visite', '2026-12-31T10:00:00.000Z'));
  run.store(ID(3), 1, instance('Fremd', '2026-12-31T10:00:00.000Z'), 'ehr-2');
  const found = await listFormInstances('ehr-1');
  assert.deepEqual([found.current, found.unreadable, found.instances.map((entry) => entry.formName)], [true, 0, ['Visite', 'Aufnahme']]);
  assert.deepEqual(found.instances[1], { id: ID(1), versionUid: `${ID(1)}::sys::1`, ...first });

  run.writes.length = 0; run.queries.length = 0;
  assert.deepEqual(await listFormInstances('ehr-1'), found);
  assert.deepEqual([run.writes, run.queries.length], [[], 1], 'one query for the versions, no document');
});

test('only a new version is read again, a withdrawn form disappears', async (t) => {
  const run = setup(t);
  run.store(ID(1), 1, instance('Aufnahme', '2026-12-30T10:00:00.000Z'));
  run.store(ID(2), 1, instance('Visite', '2026-12-30T11:00:00.000Z'));
  run.store(ID(3), 1, instance('Verlegung', '2026-12-30T12:00:00.000Z'));
  await listFormInstances('ehr-1');
  run.writes.length = 0;
  run.store(ID(1), 2, instance('Aufnahme', '2026-12-31T10:00:00.000Z'));
  run.documents.delete(`${ID(3)}::sys::1`);
  const { instances } = await listFormInstances('ehr-1');
  assert.deepEqual(instances.map((entry) => entry.versionUid), [`${ID(1)}::sys::2`, `${ID(2)}::sys::1`]);
  assert.deepEqual(run.writes, [ID(1), `-${ID(3)}`]);
});

test('without a connection the forms known from before are shown and marked', async (t) => {
  const run = setup(t);
  run.store(ID(1), 1, instance('Aufnahme', '2026-12-30T10:00:00.000Z'));
  await listFormInstances('ehr-1');
  run.down = true; run.writes.length = 0;
  const found = await listFormInstances('ehr-1');
  assert.deepEqual([found.current, found.instances.length, run.writes], [false, 1, []]);
});

test('a document that lacks something is counted, not left out silently or shown in an old version', async (t) => {
  const run = setup(t);
  run.store(ID(1), 1, instance('Aufnahme', '2026-12-30T10:00:00.000Z'));
  run.store(ID(2), 1, instance('Visite', '2026-12-30T10:00:00.000Z'));
  await listFormInstances('ehr-1');
  run.store(ID(1), 2, instance('Aufnahme', '2026-12-31T10:00:00.000Z'));
  run.documents.get(`${ID(1)}::sys::2`).content.content = [];
  const found = await listFormInstances('ehr-1');
  assert.deepEqual([found.current, found.unreadable, found.instances.map((entry) => entry.formName)], [true, 1, ['Visite']]);
});

test('many forms are read in blocks; one saved in between keeps the version known before', async (t) => {
  const run = setup(t);
  for (let number = 1; number <= 230; number += 1) run.store(ID(number), 1, instance(`Formular ${number}`, '2026-12-30T10:00:00.000Z'));
  assert.equal((await listFormInstances('ehr-1')).instances.length, 230);
  assert.equal(run.queries.filter((query) => query.includes('LIMIT')).length, 2);
  assert.equal(run.queries.filter((query) => query.includes('AS document')).length, 10);

  run.store(ID(7), 2, instance('Formular 7', '2026-12-31T10:00:00.000Z'));
  const { executeAqlQuery } = aql;
  t.mock.method(aql, 'executeAqlQuery', async (query, parameters) => {
    if (query.includes('AS document')) run.store(ID(7), 3, instance('Formular 7', '2026-12-31T11:00:00.000Z'));
    return executeAqlQuery(query, parameters);
  });
  const versionOf = (found) => found.instances.find((entry) => entry.id === ID(7)).versionUid;
  assert.equal(versionOf(await listFormInstances('ehr-1')), `${ID(7)}::sys::1`);
  assert.equal(versionOf(await listFormInstances('ehr-1')), `${ID(7)}::sys::3`);
});

test('the index of all patients can be rebuilt, in blocks, and ends up the same', async (t) => {
  const run = setup(t);
  for (let number = 1; number <= 430; number += 1) run.store(ID(number), 1, instance(`Formular ${number}`, '2026-12-30T10:00:00.000Z'), `ehr-${number % 3}`);
  const settled = async () => { while (formInstanceIndexRun().state === 'running') await new Promise((resolve) => setImmediate(resolve)); return formInstanceIndexRun(); };
  assert.equal(rebuildFormInstanceIndex().state, 'running');
  assert.equal(rebuildFormInstanceIndex(), formInstanceIndexRun(), 'a second click joins the one that is running');
  const { finishedAt, ...done } = await settled();
  assert.deepEqual(done, { state: 'done', read: 430, total: 430, unreadable: 0 });
  assert.ok(finishedAt);
  assert.equal(run.queries.filter((query) => query.includes('LIMIT')).length, 3);
  const before = new Map(run.rows);
  assert.deepEqual([before.size, before.get(ID(5)).ehrId], [430, 'ehr-2']);

  // Wrong, foreign and missing rows: afterwards the table is what it was, except for what EHRbase no longer has.
  run.rows.set(ID(5), { ...before.get(ID(5)), formName: 'Falsch' });
  run.rows.set(ID(999), { ...before.get(ID(5)), id: ID(999), versionUid: `${ID(999)}::sys::1` });
  run.rows.delete(ID(300));
  run.documents.delete(`${ID(200)}::sys::1`);
  rebuildFormInstanceIndex();
  await settled();
  before.delete(ID(200));
  assert.deepEqual([...run.rows].sort(), [...before].sort());

  // Interrupted: what is there stays, and the reason is no secret.
  run.down = true;
  rebuildFormInstanceIndex();
  assert.equal((await settled()).state, 'failed');
  assert.equal(run.rows.size, 429);
});
