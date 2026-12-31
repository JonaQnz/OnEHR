const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const compositions = require('../dist/services/compositionSessionService');
const transactions = require('../dist/services/clinicalTransactionService');
const sessions = require('../dist/services/formSessionService');
const { submitSection } = require('../dist/services/sectionSaveService');

const actor = { userId: 'clinician', authMode: 'local' };
const SESSION = { id: 's1', userId: 'clinician', compositionSessionId: 'form', blockId: 'vital', mode: 'create', status: 'in_progress', formId: 'vitals' };
const FORM = { id: 'form', ehrId: 'ehr-1', mode: 'create', status: 'in_progress' };

test('what is no part of a filled-in form is saved on its own, as before', async (t) => {
  const single = t.mock.method(sessions, 'submitFormSessionToProvider', async () => 'on its own');
  const withForm = t.mock.method(transactions, 'finishOpenTransactions', async () => { throw new Error('with its form'); });
  let session; let form; let children;
  const original = [prisma.formSession.findUnique, prisma.compositionSession.findUnique];
  t.after(() => { [prisma.formSession.findUnique, prisma.compositionSession.findUnique] = original; });
  prisma.formSession.findUnique = async () => session;
  prisma.compositionSession.findUnique = async () => form;
  t.mock.method(compositions, 'getCompositionSession', async () => ({ ...form, children }));
  const save = (changes = {}, parent = {}, attached = true, provider = 'ehrbase') => {
    session = { ...SESSION, ...changes }; form = parent && { ...FORM, ...parent }; children = attached ? [{ sessionId: 's1' }] : [];
    return submitSection('s1', provider, actor);
  };
  const alone = [
    [{ compositionSessionId: null }], [{ blockId: null }], [{ mode: 'view' }], [{}, null], [{}, { ehrId: null }], [{}, { mode: 'view' }], [{}, { status: 'cancelled' }],
    [{}, {}, false], [{}, {}, true, 'other-provider'],
  ];
  for (const example of alone) assert.equal(await save(...example), 'on its own', JSON.stringify(example));
  assert.deepEqual([single.mock.callCount(), withForm.mock.callCount()], [alone.length, 0]);
  await assert.rejects(save(), /with its form/);
  await assert.rejects(save({ userId: 'someone-else' }), (error) => error.status === 403 || error.status === 404);
});

test('a section changed later takes the place of the old one, also among repeated ones', async () => {
  const record = { id: 'form', revision: 4, childSessions: { person: 'p1', vital: 'v1' }, childSessionGroups: { finding: ['f1', 'f2', 'f3'] } };
  const updates = []; let count = 1;
  const tx = { compositionSession: { findUnique: async () => record, updateMany: async (update) => { updates.push(update); return { count }; } } };
  await compositions.replaceSection(tx, 'form', 'f2', 'new');
  await compositions.replaceSection(tx, 'form', 'v1', 'new');
  assert.deepEqual(updates.map(({ where, data }) => [where, data.childSessions, data.childSessionGroups]), [
    [{ id: 'form', revision: 4 }, { person: 'p1', vital: 'v1' }, { finding: ['f1', 'new', 'f3'] }],
    [{ id: 'form', revision: 4 }, { person: 'p1', vital: 'new' }, { finding: ['f1', 'f2', 'f3'] }],
  ]);
  count = 0;
  await assert.rejects(compositions.replaceSection(tx, 'form', 'v1', 'new'), { status: 409 });
});
