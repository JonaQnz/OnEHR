const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { getClinicalTransaction, listClinicalTransactions } = require('../dist/services/clinicalTransactionService');
const { getCompositionSession, getCompositionSessionsForPatient } = require('../dist/services/compositionSessionService');
const { listFormSessions } = require('../dist/services/formSessionService');

// "anonymous" was once the stand-in for a request without a user. No such request gets this far
// any more, so the name must not open anything.
const nobody = { userId: 'anonymous', authMode: 'local' };

function replace(t, model, methods) {
  const original = Object.fromEntries(Object.keys(methods).map((name) => [name, prisma[model][name]]));
  Object.assign(prisma[model], methods);
  t.after(() => Object.assign(prisma[model], original));
}

test('nobody opens the work of someone else, whatever they are called', async (t) => {
  replace(t, 'compositionSession', { findUnique: async () => ({ id: 'c1', userId: 'anna' }) });
  replace(t, 'clinicalTransaction', { findUnique: async () => ({ id: 't1', userId: 'anna', operations: [] }) });
  await assert.rejects(getCompositionSession('c1', nobody), { status: 403 });
  await assert.rejects(getClinicalTransaction('t1', nobody), { status: 403 });
});

test('lists only ever ask for the own work', async (t) => {
  const asked = [];
  const list = async ({ where }) => { asked.push(where.userId); return []; };
  replace(t, 'patient', { findFirst: async () => null, findUnique: async () => null, findMany: async () => [] });
  for (const model of ['formSession', 'compositionSession', 'clinicalTransaction']) replace(t, model, { findMany: list });
  await listFormSessions(nobody);
  await getCompositionSessionsForPatient('p1', nobody);
  await listClinicalTransactions('c1', nobody);
  assert.deepEqual(asked, ['anonymous', 'anonymous', 'anonymous']);
});
