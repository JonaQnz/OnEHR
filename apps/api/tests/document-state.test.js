const assert = require('node:assert/strict');
const test = require('node:test');
const aql = require('../dist/services/aqlFunctionService');
const { documentStates } = require('../dist/services/documentStateService');

// The five answers against a real EHRbase: integration/test-forms.test.js.
const context = { mode: 'view', patientId: 'P', ehrId: 'ehr-1', userId: 'u' };
const uid = (number, version = 1) => `doc-${number}::sys::${version}`;

/** `latest` is what EHRbase holds as the current version of each document. */
function setup(t, latest) {
  const run = { queries: 0, asked: [], down: undefined };
  t.mock.method(console, 'warn', () => {});
  t.mock.method(aql, 'executeAqlQuery', async (_query, { ehrId, ...uids }) => {
    run.queries += 1;
    if (run.down) throw run.down;
    assert.equal(ehrId, 'ehr-1');
    return Object.values(latest).filter((versionUid) => Object.values(uids).includes(versionUid)).map((versionUid) => ({ uid: versionUid }));
  });
  const repository = { currentVersion: async (_context, documentId) => {
    run.asked.push(documentId);
    const answer = latest[documentId];
    if (answer instanceof Error) throw answer;
    return answer?.includes('::') ? { versionUid: answer } : answer;
  } };
  return { run, states: async (...uids) => Object.fromEntries([...await documentStates(context, uids, repository)].map(([key, value]) => [key, value.state])) };
}

test('unchanged documents are settled by one query, only the others are asked for', async (t) => {
  const latest = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`doc-${index}`, uid(index)]));
  const { run, states } = setup(t, { ...latest, 'doc-1': uid(1, 4), 'doc-2': 'withdrawn' });
  const found = await states(...Array.from({ length: 50 }, (_, index) => uid(index)));
  assert.deepEqual([run.queries, run.asked, found[uid(1)], found[uid(2)]], [1, ['doc-1', 'doc-2'], 'newer', 'withdrawn']);
  assert.equal(Object.values(found).filter((state) => state === 'available').length, 48);
});

test('two versions of one document are asked for once and judged apart', async (t) => {
  const { run, states } = setup(t, { 'doc-1': uid(1, 3) });
  assert.deepEqual(await states(uid(1, 1), uid(1, 2), uid(1, 3), uid(1, 9)), { [uid(1, 1)]: 'newer', [uid(1, 2)]: 'newer', [uid(1, 3)]: 'available', [uid(1, 9)]: 'missing' });
  assert.deepEqual(run.asked, ['doc-1']);
});

test('whatever goes wrong while asking is no statement about the document', async (t) => {
  const { run, states } = setup(t, { 'doc-1': uid(1), 'doc-2': Object.assign(new Error('timeout'), { status: 504 }), 'doc-4': 'withdrawn' });
  assert.deepEqual(await states(uid(1), uid(2), uid(3), uid(4)), { [uid(1)]: 'available', [uid(2)]: 'unreachable', [uid(3)]: 'missing', [uid(4)]: 'withdrawn' });
  run.down = Object.assign(new Error('forbidden'), { response: { status: 403 } });
  assert.deepEqual(await states(uid(1), uid(4)), { [uid(1)]: 'unreachable', [uid(4)]: 'unreachable' });
  assert.deepEqual(await states(), {});
});
