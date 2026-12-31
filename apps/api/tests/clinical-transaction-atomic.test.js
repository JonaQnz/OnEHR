const assert = require('node:assert/strict');
const test = require('node:test');

// Atomic (Contribution-backed) commit path of commitClinicalTransaction -
// the sibling of clinical-transaction-fallback.test.js's non-atomic
// fallback, exercised here with supportsContribution: true so builtOperations
// (the desiredChangeType/precedingVersionUid pair actually sent to EHRbase)
// is under test, not just the outer commit/fail bookkeeping.
const patients = require('../dist/services/patientService');
const prisma = require('../dist/db/prisma').default;
const compositionSessions = require('../dist/services/compositionSessionService');
const compositionRepo = require('../dist/services/compositionRepository');
const formSessions = require('../dist/services/formSessionService');
const ehrbaseService = require('../dist/services/ehrbaseService');
const clinicalTransactions = require('../dist/services/clinicalTransactionService');
// openehr-engine's own index.js re-exports buildCanonicalComposition via a
// getter-only accessor (`export { buildCanonicalComposition } from
// './canonicalComposition'` compiles to Object.defineProperty with a getter
// and no setter) - reassigning it through the package entrypoint silently
// no-ops. The getter reads canonicalComposition.js's own module object on
// every access though, and that submodule exports it as a plain writable
// `exports.buildCanonicalComposition = ...`, so mocking it there is what
// clinicalTransactionService (which only ever goes through the index.js
// getter) actually observes.
const canonicalCompositionModule = require(require.resolve('openehr-engine').replace(/index\.js$/, 'canonicalComposition.js'));

const { nextVersionUid, stubFormInstance } = require('./support/formInstance');

const actor = { userId: 'clinician-1', authMode: 'local' };

const original = {
  resolvePatientReference: patients.resolvePatientReference,
  transaction: prisma.$transaction,
  formFindUnique: prisma.form.findUnique,
  formSessionFindMany: prisma.formSession.findMany,
  clinicalTransactionFindUnique: prisma.clinicalTransaction.findUnique,
  clinicalTransactionFindMany: prisma.clinicalTransaction.findMany,
  clinicalTransactionUpdateMany: prisma.clinicalTransaction.updateMany,
  clinicalTransactionUpdate: prisma.clinicalTransaction.update,
  clinicalTransactionOperationFindMany: prisma.clinicalTransactionOperation.findMany,
  clinicalTransactionOperationUpdate: prisma.clinicalTransactionOperation.update,
  clinicalTransactionOperationUpdateMany: prisma.clinicalTransactionOperation.updateMany,
  getCompositionSession: compositionSessions.getCompositionSession,
  getCompositionRepository: compositionRepo.getCompositionRepository,
  applySuccessfulProviderCommit: formSessions.applySuccessfulProviderCommit,
  getRemoteWebTemplate: ehrbaseService.getRemoteWebTemplate,
  buildCanonicalComposition: canonicalCompositionModule.buildCanonicalComposition,
};

function childForm(id) {
  return { id, version: '1.0.0', canonical_json: { id, name: id, version: '1.0.0', sourceTemplates: [{ id: 'tpl.v1', alias: 'tpl', type: 'openEhrWebTemplate' }], layout: { type: 'form', children: [] }, bindings: {}, locales: {} } };
}

/**
 * @param baseVersionUids per-op captured-at-prepare-time base, e.g. { a: 'draft-a::sys::1' }
 * @param sessionReferences per-session current EHRbase state at commit time
 */
function installStore({ baseVersionUids = {}, sessionReferences = {} } = {}) {
  const forms = new Map([['form-a', childForm('form-a')], ['form-b', childForm('form-b')]]);
  const now = () => new Date('2026-09-02T10:00:00.000Z');
  let transaction = {
    id: 'txn-1', compositionRevision: 2, compositionSessionId: 'session-1', ehrId: 'ehr-1', userId: actor.userId, authMode: actor.authMode,
    status: 'ready', description: null, contributionUid: null, atomic: null, errorCode: null, errorMessage: null,
    revision: 0, createdAt: now(), updatedAt: now(),
  };
  let operations = [
    { id: 'op-a', preparedRevision: 3, operationIndex: 0, transactionId: 'txn-1', formSessionId: 'session-a', blockId: 'block-a', type: 'create', baseVersionUid: baseVersionUids.a ?? null, resultVersionUid: null, status: 'ready', changeDescription: null, errorCode: null, errorMessage: null, createdAt: now(), updatedAt: now() },
    { id: 'op-b', preparedRevision: 3, operationIndex: 1, transactionId: 'txn-1', formSessionId: 'session-b', blockId: 'block-b', type: 'create', baseVersionUid: baseVersionUids.b ?? null, resultVersionUid: null, status: 'ready', changeDescription: null, errorCode: null, errorMessage: null, createdAt: now(), updatedAt: now() },
  ];
  const sessionRows = new Map([
    ['session-a', { id: 'session-a', status: 'ready', mode: 'create', patientId: 'patient-1', patientNamespace: 'default', userId: actor.userId, revision: 3, formId: 'form-a', values: { field: 'a' }, draftReference: null, providerReference: null, ...sessionReferences.a }],
    ['session-b', { id: 'session-b', status: 'ready', mode: 'create', patientId: 'patient-1', patientNamespace: 'default', userId: actor.userId, revision: 3, formId: 'form-b', values: { field: 'b' }, draftReference: null, providerReference: null, ...sessionReferences.b }],
  ]);
  const committedSessions = [];
  const commitContributionCalls = [];

  patients.resolvePatientReference = async () => ({ patientId: 'patient-1', patientNamespace: 'default', ehrId: 'ehr-1' });
  prisma.$transaction = async (arg) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma));
  prisma.form.findUnique = async ({ where }) => forms.get(where.id) || null;
  prisma.formSession.findMany = async ({ where }) => where.id.in.map((id) => sessionRows.get(id)).filter(Boolean);
  prisma.clinicalTransaction.findMany = async () => [];
  prisma.clinicalTransaction.findUnique = async () => ({ ...transaction });
  prisma.clinicalTransaction.updateMany = async ({ where, data }) => {
    if (transaction.status !== where.status) return { count: 0 };
    transaction = { ...transaction, ...data, revision: data.revision?.increment ? transaction.revision + data.revision.increment : transaction.revision, updatedAt: now() };
    return { count: 1 };
  };
  prisma.clinicalTransaction.update = async ({ data }) => {
    transaction = { ...transaction, ...data, revision: data.revision?.increment ? transaction.revision + data.revision.increment : transaction.revision, updatedAt: now() };
    return { ...transaction };
  };
  prisma.clinicalTransactionOperation.findMany = async () => operations.map((op) => ({ ...op }));
  prisma.clinicalTransactionOperation.updateMany = async () => ({ count: operations.length });
  prisma.clinicalTransactionOperation.update = async ({ where, data }) => {
    operations = operations.map((op) => (op.id === where.id ? { ...op, ...data, updatedAt: now() } : op));
    return operations.find((op) => op.id === where.id);
  };
  compositionSessions.getCompositionSession = async () => ({ id: 'session-1', compositionFormId: 'composition-form', revision: 2, ehrId: 'ehr-1', mode: 'create', patientId: 'patient-1', patientNamespace: 'default', children: ['a', 'b'].map((name) => ({ blockId: `block-${name}`, sessionId: `session-${name}` })) });
  ehrbaseService.getRemoteWebTemplate = async () => ({ tree: {} });
  canonicalCompositionModule.buildCanonicalComposition = () => ({ _type: 'COMPOSITION', name: { value: 'Test' } });
  const formInstance = stubFormInstance();
  compositionRepo.getCompositionRepository = () => ({
    supportsContribution: true,
    nextVersionUid,
    postContribution: async (input) => {
      commitContributionCalls.push(input);
      return { contributionUid: 'contribution-1', ehrId: 'ehr-1' };
    },
    readBackContribution: async (input, contributionUid) => ({
      contributionUid,
      versions: input.operations.map((op) => ({ operationIndex: op.operationIndex, versionUid: `result-${op.operationIndex}::sys::1` })),
    }),
    commitContribution: async (input) => {
      commitContributionCalls.push(input);
      return { contributionUid: 'contribution-1', versions: input.operations.map((op) => ({ operationIndex: op.operationIndex, versionUid: `result-${op.operationIndex}::sys::1` })) };
    },
  });
  formSessions.applySuccessfulProviderCommit = async (sessionId) => { committedSessions.push(sessionId); return {}; };

  return {
    committedSessions,
    commitContributionCalls,
    formInstance: formInstance.state,
    getOperations: () => operations,
    getTransaction: () => transaction,
    restore: () => {
      formInstance.restore();
      patients.resolvePatientReference = original.resolvePatientReference;
      prisma.$transaction = original.transaction;
      prisma.form.findUnique = original.formFindUnique;
      prisma.formSession.findMany = original.formSessionFindMany;
      prisma.clinicalTransaction.findUnique = original.clinicalTransactionFindUnique;
      prisma.clinicalTransaction.findMany = original.clinicalTransactionFindMany;
      prisma.clinicalTransaction.updateMany = original.clinicalTransactionUpdateMany;
      prisma.clinicalTransaction.update = original.clinicalTransactionUpdate;
      prisma.clinicalTransactionOperation.findMany = original.clinicalTransactionOperationFindMany;
      prisma.clinicalTransactionOperation.update = original.clinicalTransactionOperationUpdate;
      prisma.clinicalTransactionOperation.updateMany = original.clinicalTransactionOperationUpdateMany;
      compositionSessions.getCompositionSession = original.getCompositionSession;
      compositionRepo.getCompositionRepository = original.getCompositionRepository;
      formSessions.applySuccessfulProviderCommit = original.applySuccessfulProviderCommit;
      ehrbaseService.getRemoteWebTemplate = original.getRemoteWebTemplate;
      canonicalCompositionModule.buildCanonicalComposition = original.buildCanonicalComposition;
    },
  };
}

// Live bug (2026-09-02), second half: once the false-positive concurrency
// conflict (see clinical-transaction-fallback.test.js) was fixed, saving a
// freshly-filled multi-block Form still failed - this time with EHRbase
// itself rejecting the request: "Invalid version. Change type CREATION, but
// also set 'preceding_version_uid' attribute". A 'create'-typed operation
// (lifecycleState not yet 'complete') whose session already has an
// autosaved draft legitimately carries a non-null baseVersionUid, but the
// atomic path was always sending desiredChangeType 'creation' for any
// 'create'-typed op regardless - a combination openEHR/EHRbase itself
// forbids, since CREATION means "no predecessor" by definition.
test('a "create" op with an existing draft (baseVersionUid set) is sent to EHRbase as a modification, not a creation', async () => {
  const store = installStore({
    baseVersionUids: { a: 'draft-a::sys::1', b: null },
    sessionReferences: { a: { draftReference: 'draft-a::sys::1' } },
  });
  try {
    const result = await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    assert.equal(result.status, 'committed');
    assert.equal(store.commitContributionCalls.length, 1);
    const [sentA, sentB] = store.commitContributionCalls[0].operations;
    assert.equal(sentA.precedingVersionUid, 'draft-a::sys::1');
    assert.equal(sentA.desiredChangeType, 'modification');
    // b never had a draft - a genuine first version, still sent as creation.
    assert.equal(sentB.precedingVersionUid, undefined);
    assert.equal(sentB.desiredChangeType, 'creation');
    assert.deepEqual(store.committedSessions.sort(), ['session-a', 'session-b']);
  } finally { store.restore(); }
});

test('a "create" op with no prior draft at all is still sent as a genuine creation (no preceding_version_uid)', async () => {
  const store = installStore({ baseVersionUids: { a: null, b: null } });
  try {
    const result = await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    assert.equal(result.status, 'committed');
    const [sentA, sentB] = store.commitContributionCalls[0].operations;
    assert.equal(sentA.desiredChangeType, 'creation');
    assert.equal(sentA.precedingVersionUid, undefined);
    assert.equal(sentB.desiredChangeType, 'creation');
    assert.equal(sentB.precedingVersionUid, undefined);
  } finally { store.restore(); }
});

test('the filled-in form is the last document of the same Contribution and knows the versions of its sections beforehand', async () => {
  const store = installStore({
    baseVersionUids: { a: 'draft-a::sys::1' }, sessionReferences: { a: { draftReference: 'draft-a::sys::1' } },
  });
  try {
    const result = await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    assert.deepEqual(store.formInstance.written, [{
      'session-a': { versionUid: 'draft-a::sys::2', outcome: 'created' }, 'session-b': { versionUid: 'session-b::sys::1', outcome: 'created' },
    }]);
    const sent = store.commitContributionCalls[0].operations;
    assert.equal(sent.length, 3);
    assert.deepEqual({ ...sent[2], data: sent[2].data.name.value }, {
      operationIndex: 2, correlationId: 'txn-1', data: 'Form instance', documentId: 'session-1', desiredChangeType: 'creation',
    });
    // It stands for no section, so it is none of the operations.
    assert.equal(result.operations.length, 2);
    assert.equal(result.instanceVersionUid, 'result-2::sys::1');
    assert.equal(store.formInstance.versionUid, 'result-2::sys::1');
    assert.equal(store.getTransaction().instanceBaseVersionUid, null);
  } finally { store.restore(); }
});

test('saving the same form again makes the next version of its document', async () => {
  const store = installStore();
  store.formInstance.versionUid = 'session-1::sys::4';
  try {
    await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    const instance = store.commitContributionCalls[0].operations[2];
    assert.equal(instance.precedingVersionUid, 'session-1::sys::4');
    assert.equal(instance.documentId, undefined);
    assert.equal(instance.desiredChangeType, 'modification');
    assert.equal(store.getTransaction().instanceBaseVersionUid, 'session-1::sys::4');
  } finally { store.restore(); }
});

test('children must still be validated, writable and in the prepared patient context', async () => {
  for (const changed of [{ revision: 4 }, { status: 'in_progress' }, { mode: 'view' }, { patientNamespace: 'other' }, { lifecycleState: 'deleted' }]) {
    const store = installStore({ sessionReferences: { a: changed } });
    try {
      await assert.rejects(clinicalTransactions.commitClinicalTransaction('txn-1', actor), { status: 409 });
      assert.equal(store.commitContributionCalls.length, 0);
    } finally { store.restore(); }
  }
});

test('prefill never uses the source as predecessor and continues only its own draft', async () => {
  const source = { mode: 'prefill', providerReference: 'source::sys::1' };
  const store = installStore({
    baseVersionUids: { b: 'draft::sys::1' },
    sessionReferences: { a: source, b: { ...source, draftReference: 'draft::sys::1' } },
  });
  try {
    await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    const [a, b] = store.commitContributionCalls[0].operations;
    assert.equal(a.desiredChangeType, 'creation');
    assert.equal(a.precedingVersionUid, undefined);
    assert.equal(b.precedingVersionUid, 'draft::sys::1');
  } finally { store.restore(); }
});

test('preparation pins pending revisions and order while excluding submitted children and prefill sources', async t => {
  const store = installStore({ sessionReferences: { a: { mode: 'prefill', providerReference: 'source::sys::1' } } });
  const originalCreate = prisma.clinicalTransaction.create;
  const originalCreateMany = prisma.clinicalTransactionOperation.createMany;
  const originalList = prisma.clinicalTransactionOperation.findMany;
  try {
    const parent = await compositionSessions.getCompositionSession();
    t.mock.method(compositionSessions, 'validateCompositionSession', async () => ({
      valid: true, session: parent, children: [
        { blockId: 'block-a', sessionId: 'session-a', status: 'ready', revision: 3 },
        { blockId: 'block-b', sessionId: 'session-b', status: 'submitted' },
      ],
    }));
    let operations;
    prisma.clinicalTransaction.create = async ({ data }) => {
      assert.equal(data.compositionRevision, parent.revision);
      return { id: 'txn', ...data, createdAt: new Date(), updatedAt: new Date() };
    };
    prisma.clinicalTransactionOperation.createMany = async ({ data }) => { operations = data; };
    prisma.clinicalTransactionOperation.findMany = async () => operations;
    await clinicalTransactions.prepareClinicalTransaction('session-1', actor);
    assert.deepEqual(operations, [{
      transactionId: 'txn', formSessionId: 'session-a', blockId: 'block-a',
      type: 'create', status: 'ready', operationIndex: 0, preparedRevision: 3,
    }]);
  } finally {
    prisma.clinicalTransaction.create = originalCreate;
    prisma.clinicalTransactionOperation.createMany = originalCreateMany;
    prisma.clinicalTransactionOperation.findMany = originalList;
    store.restore();
  }
});

test('preparation carries each correction and its reason into its own operation', async t => {
  const store = installStore({ sessionReferences: { a: { mode: 'edit', lifecycleState: 'complete', providerReference: 'source::sys::1', changeType: 'amendment', changeDescription: 'Korrektur' } } });
  const originalCreate = prisma.clinicalTransaction.create;
  const originalCreateMany = prisma.clinicalTransactionOperation.createMany;
  const originalList = prisma.clinicalTransactionOperation.findMany;
  try {
    const parent = await compositionSessions.getCompositionSession();
    t.mock.method(compositionSessions, 'validateCompositionSession', async () => ({
      valid: true, session: parent, children: [
        { blockId: 'block-a', sessionId: 'session-a', status: 'ready', revision: 3 },
        { blockId: 'block-b', sessionId: 'session-b', status: 'submitted' },
      ],
    }));
    let operations;
    prisma.clinicalTransaction.create = async ({ data }) => {
      assert.equal(data.compositionRevision, parent.revision);
      return { id: 'txn', ...data, createdAt: new Date(), updatedAt: new Date() };
    };
    prisma.clinicalTransactionOperation.createMany = async ({ data }) => { operations = data; };
    prisma.clinicalTransactionOperation.findMany = async () => operations;
    await clinicalTransactions.prepareClinicalTransaction('session-1', actor);
    assert.deepEqual(operations, [{
      transactionId: 'txn', formSessionId: 'session-a', blockId: 'block-a',
      type: 'amendment', status: 'ready', operationIndex: 0, preparedRevision: 3,
      changeDescription: 'Korrektur', baseVersionUid: 'source::sys::1',
    }]);
  } finally {
    prisma.clinicalTransaction.create = originalCreate;
    prisma.clinicalTransactionOperation.createMany = originalCreateMany;
    prisma.clinicalTransactionOperation.findMany = originalList;
    store.restore();
  }
});

test('a changed parent, view mode or reassigned EHR blocks the whole transaction', async () => {
  for (const change of [{ revision: 3 }, { mode: 'view' }, { ehrId: 'different' }, { patientId: 'other' }]) {
    const store = installStore();
    try {
      const parent = await compositionSessions.getCompositionSession();
      compositionSessions.getCompositionSession = async () => ({ ...parent, ...change });
      await assert.rejects(clinicalTransactions.commitClinicalTransaction('txn-1', actor), { status: 409 });
      assert.equal(store.commitContributionCalls.length, 0);
    } finally { store.restore(); }
  }
});

test('beforeSubmit cannot invalidate a required field in place after validation', async t => {
  const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
  t.mock.method(pluginRegistry, 'runHook', async (name, context) => {
    assert.equal(name, 'beforeSubmit');
    context.data.notes = '';
    return context;
  });
  const session = { id: 'child', formId: 'f', patientId: 'p', values: { notes: 'valid' } };
  const form = childForm('f').canonical_json;
  form.layout.children.push({ id: 'notes', type: 'input-text', required: true });
  await assert.rejects(formSessions.prepareSubmission(session, actor, 'ehrbase', form),
    error => error.details.code === 'SUBMISSION_VALIDATION_FAILED');
  assert.equal(session.values.notes, 'valid');
});

test('a blocking submit plugin stops the group before a transaction is created and identifies the block', async t => {
  const store = installStore();
  try {
    const parent = await compositionSessions.getCompositionSession();
    t.mock.method(compositionSessions, 'validateCompositionSession', async () => ({
      valid: true, session: parent, children: [{ blockId: 'block-a', sessionId: 'session-a', status: 'ready', revision: 3 }],
    }));
    const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
    t.mock.method(pluginRegistry, 'runHook', async name => {
      assert.equal(name, 'beforeSubmit');
      return { stop: true, stopMessage: 'blocked by plugin' };
    });
    await assert.rejects(clinicalTransactions.prepareClinicalTransaction('session-1', actor),
      error => error.status === 422 && error.details.messages[0].path === 'block-a' && /blocked by plugin/.test(error.message));
  } finally { store.restore(); }
});

test('a serialization error names the affected section and stops before posting the contribution', async () => {
  const store = installStore();
  try {
    const { RuntimeValueError } = require('openehr-engine');
    canonicalCompositionModule.buildCanonicalComposition = (_definition, values) => {
      if (values.field === 'a') throw new RuntimeValueError('Anzahl: DV_COUNT erfordert eine ganze Zahl.');
      return {};
    };
    await assert.rejects(clinicalTransactions.commitClinicalTransaction('txn-1', actor), error =>
      error.status === 422 && error.details.code === 'INVALID_OPEN_EHR_VALUE' && error.details.messages[0].path === 'block-a');
    assert.equal(store.getTransaction().status, 'failed');
    assert.equal(store.commitContributionCalls.length, 0);
  } finally { store.restore(); }
});

test('a grouped save posts nothing when one edited document would lose content, and applies the change to the original otherwise', async () => {
  const sessions = {
    baseVersionUids: { a: 'source::sys::1' },
    sessionReferences: { a: { mode: 'edit', lifecycleState: 'complete', providerReference: 'source::sys::1' } },
  };
  for (const lossy of [true, false]) {
    const store = installStore(sessions);
    const checked = [];
    const edited = { _type: 'COMPOSITION', name: 'original with changes' };
    const repository = compositionRepo.getCompositionRepository();
    compositionRepo.getCompositionRepository = () => ({
      ...repository,
      buildEdit: async (_context, form, versionUid) => {
        checked.push([form.id, versionUid]);
        if (lossy) throw Object.assign(new Error('Angaben gehen verloren'), { code: 'COMPOSITION_NOT_PRESERVABLE', status: 409 });
        return edited;
      },
    });
    try {
      if (lossy) {
        await assert.rejects(clinicalTransactions.commitClinicalTransaction('txn-1', actor), (error) => error.status === 409
          && error.details.messages[0].path === 'block-a' && error.details.messages[0].message === 'Angaben gehen verloren');
        assert.equal(store.commitContributionCalls.length, 0);
        assert.equal(store.getTransaction().status, 'failed');
      } else {
        await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
        assert.equal(store.commitContributionCalls[0].operations[0].data, edited);
        assert.notEqual(store.commitContributionCalls[0].operations[1].data, edited);
      }
      // Newly created documents have nothing to lose.
      assert.deepEqual(checked, [['form-a', 'source::sys::1']]);
    } finally { store.restore(); }
  }
});

test('sections without anything to save are recorded, not written; nothing at all is still a success', async t => {
  const store = installStore();
  const originals = [prisma.clinicalTransaction.create, prisma.clinicalTransactionOperation.createMany, prisma.clinicalTransactionOperation.findMany];
  try {
    const parent = await compositionSessions.getCompositionSession();
    const unchanged = (id, sessionId) => ({ blockId: id, sessionId, status: 'in_progress', revision: 3, plan: { state: 'unchanged', operation: 'skip' } });
    let children = [
      { blockId: 'block-a', sessionId: 'session-a', status: 'ready', revision: 3, plan: { state: 'dirty', operation: 'creation' } },
      unchanged('block-b', 'session-b'), { blockId: 'block-c', status: 'not_started', plan: { state: 'empty', operation: 'skip' } },
    ];
    t.mock.method(compositionSessions, 'validateCompositionSession', async () => ({ valid: true, session: parent, children }));
    let operations;
    prisma.clinicalTransaction.create = async ({ data }) => ({ id: 'txn', operations: [], ...data, createdAt: new Date(), updatedAt: new Date() });
    prisma.clinicalTransactionOperation.createMany = async ({ data }) => { operations = data; };
    prisma.clinicalTransactionOperation.findMany = async () => operations;
    const mixed = await clinicalTransactions.prepareClinicalTransaction('session-1', actor);
    assert.deepEqual(operations.map((op) => op.formSessionId), ['session-a']);
    assert.deepEqual(mixed.skipped, [
      { blockId: 'block-b', state: 'unchanged', formSessionId: 'session-b', revision: 3 }, { blockId: 'block-c', state: 'empty' },
    ]);

    children = [unchanged('block-a', 'session-a'), unchanged('block-b', 'session-b')];
    const none = await clinicalTransactions.prepareClinicalTransaction('session-1', actor);
    await prisma.clinicalTransaction.update({ data: { skipped: none.skipped } });
    const committed = await clinicalTransactions.commitClinicalTransaction('txn-1', actor);
    assert.equal(committed.status, 'committed');
    assert.equal(committed.contributionUid, undefined);
    assert.equal(store.commitContributionCalls.length, 0);

    // Input made between check and save must not be left out silently.
    await prisma.clinicalTransaction.update({ data: { status: 'ready', skipped: [{ ...none.skipped[0], revision: 2 }] } });
    await assert.rejects(clinicalTransactions.commitClinicalTransaction('txn-1', actor), { status: 409 });
  } finally {
    [prisma.clinicalTransaction.create, prisma.clinicalTransactionOperation.createMany, prisma.clinicalTransactionOperation.findMany] = originals;
    store.restore();
  }
});
