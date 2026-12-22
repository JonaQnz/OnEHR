const assert = require('node:assert/strict');
const test = require('node:test');

const prisma = require('../dist/db/prisma').default;
const directory = require('../dist/services/ehrDirectoryService');
const aql = require('../dist/services/aqlFunctionService');
const ehrbase = require('../dist/services/ehrbaseService');
const steps = require('../dist/services/postCommitSteps');

function definition(path) {
  return {
    id: 'form', name: 'Diagnose', version: '1.0.0', sourceTemplates: [{ id: 'dx.v1' }], layout: { type: 'form', children: [] }, bindings: {}, locales: {},
    extensions: path ? { [require('core').FORM_FOLDER_PATH_EXTENSION_KEY]: { path } } : {},
  };
}

/** In-memory postCommitStep table with just the operations the service uses. */
function installTable(t) {
  const rows = [];
  const original = prisma.postCommitStep;
  const table = {
    upsert: async ({ where, create }) => {
      const key = where.versionUid_kind;
      if (rows.some((row) => row.versionUid === key.versionUid && row.kind === key.kind)) return;
      rows.push({ id: `step-${rows.length + 1}`, status: 'pending', attempts: 0, nextAttemptAt: new Date(0), lastError: null, ...create });
    },
    findMany: async () => rows.filter((row) => row.status === 'pending' && row.nextAttemptAt <= new Date()).map((row) => ({ ...row })),
    updateMany: async ({ where, data }) => {
      const row = rows.find((item) => item.id === where.id && (where.status.in ? where.status.in.includes(item.status) : item.status === where.status)
        && (where.attempts === undefined || item.attempts === where.attempts));
      if (row) Object.assign(row, data);
      return { count: row ? 1 : 0 };
    },
    findUnique: async ({ where }) => rows.find((item) => item.id === where.id) ?? null,
    update: async ({ where, data }) => Object.assign(rows.find((item) => item.id === where.id), data),
  };
  Object.defineProperty(prisma, 'postCommitStep', { value: table, configurable: true, writable: true });
  t.after(() => Object.defineProperty(prisma, 'postCommitStep', { value: original, configurable: true, writable: true }));
  return rows;
}

const commit = (versionUid, path) => ({ versionUid, ehrId: 'ehr-1', formSessionId: 'session-1', definition: definition(path) });

test('only forms with a folder mapping leave a step, and recording twice keeps one', async (t) => {
  const rows = installTable(t);
  await steps.recordPostCommitSteps(prisma, commit('a::sys::1'));
  assert.equal(rows.length, 0);
  await steps.recordPostCommitSteps(prisma, commit('a::sys::1', 'Diagnosen/{year}'));
  await steps.recordPostCommitSteps(prisma, commit('a::sys::1', 'Diagnosen/{year}'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].payload.path, `Diagnosen/${new Date().getFullYear()}`);
});

test('a failed step stays pending, is retried later and never runs again once it worked', async (t) => {
  const rows = installTable(t);
  const filed = [];
  let broken = true;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(directory, 'fileCompositionIntoFolder', async (...args) => {
    filed.push(args);
    if (broken) throw new Error('directory unavailable');
  });
  await steps.recordPostCommitSteps(prisma, commit('a::sys::1', 'Diagnosen'));
  await steps.runPostCommitSteps();
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].lastError, 'directory unavailable');
  assert.ok(rows[0].nextAttemptAt > new Date(), 'waits before the next attempt');
  await steps.runPostCommitSteps();
  assert.equal(filed.length, 1);

  broken = false;
  rows[0].nextAttemptAt = new Date(0);
  await steps.runPostCommitSteps();
  await steps.runPostCommitSteps();
  assert.equal(rows[0].status, 'completed');
  assert.deepEqual(filed, [['ehr-1', 'Diagnosen', 'a::sys::1'], ['ehr-1', 'Diagnosen', 'a::sys::1']]);
});

test('a step that gave up can be started again by hand; a finished one never runs twice', async (t) => {
  const rows = installTable(t);
  let broken = true;
  let calls = 0;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(directory, 'fileCompositionIntoFolder', async () => { calls += 1; if (broken) throw new Error('directory unavailable'); });
  await steps.recordPostCommitSteps(prisma, commit('a::sys::1', 'Diagnosen'));
  Object.assign(rows[0], { status: 'failed', attempts: 10, nextAttemptAt: new Date(Date.now() + 60_000) });
  assert.equal(await steps.retryPostCommitStep(rows[0].id), 'pending');
  assert.equal(rows[0].attempts, 1, 'gets a full set of attempts again');
  broken = false;
  assert.equal(await steps.retryPostCommitStep(rows[0].id), 'completed');
  assert.equal(await steps.retryPostCommitStep(rows[0].id), 'completed');
  assert.equal(calls, 2);
  await assert.rejects(steps.retryPostCommitStep('missing'), { status: 404 });
});

test('steps of one save run one after another, because each rewrites the whole folder tree', async (t) => {
  installTable(t);
  let active = 0;
  t.mock.method(directory, 'fileCompositionIntoFolder', async () => {
    active += 1;
    assert.equal(active, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  });
  for (const uid of ['a::sys::1', 'b::sys::1', 'c::sys::1']) await steps.recordPostCommitSteps(prisma, commit(uid, 'Diagnosen'));
  await Promise.all([steps.runPostCommitSteps(), steps.runPostCommitSteps()]);
});

test('patient and case reach a query under both naming styles, defaults never replace them', () => {
  const spec = { ehr_id: { default: 'untrusted' }, limit: { default: 5 } };
  assert.deepEqual(aql.clinicalQueryParameters(spec, { patientId: 'p', ehrId: 'e', encounterId: ' FALL-1 ' }), {
    ehr_id: 'e', limit: 5, patientId: 'p', ehrId: 'e', encounterId: 'FALL-1', case_id: 'FALL-1',
  });
  assert.equal('case_id' in aql.clinicalQueryParameters({}, { patientId: 'p', ehrId: 'e' }), false);
});

test('a query missing a parameter is refused with its name instead of reaching the CDR', async (t) => {
  const executed = t.mock.method(ehrbase, 'executeStoredQuery', async () => [{ ok: 1 }]);
  const record = { packageName: 'pkg', name: 'dx', query: "SELECT c FROM EHR e WHERE e/ehr_id/value = $ehr_id AND f/name/value LIKE $case_id AND c/x = '$literal'" };
  assert.deepEqual(aql.requiredQueryParameters(record.query), ['ehr_id', 'case_id']);
  await assert.rejects(aql.executeStoredAqlFunctionRecord(record, { ehr_id: 'e' }), { status: 422, message: /ohne Fall geöffnet/ });
  await assert.rejects(aql.executeStoredAqlFunctionRecord({ ...record, query: 'SELECT $since' }, {}), { status: 422, message: /since/ });
  assert.equal(executed.mock.callCount(), 0);
  assert.deepEqual(await aql.executeStoredAqlFunctionRecord(record, { ehr_id: 'e', case_id: 'c' }), [{ ok: 1 }]);
});
