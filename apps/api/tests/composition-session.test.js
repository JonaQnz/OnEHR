const assert = require('node:assert/strict');
const test = require('node:test');

const prisma = require('../dist/db/prisma').default;
require('./support/transactionLock').installTransactionLock();
const patients = require('../dist/services/patientService');
const formSessions = require('../dist/services/formSessionService');
const compositions = require('../dist/services/compositionSessionService');
// Starting a form asks EHRbase for a template. Here it is there.
const templates = require('../dist/services/formInstanceTemplate');
templates.provideFormInstanceTemplate = async () => ({ state: 'present' });

const actor = { userId: 'clinician-1', authMode: 'local' };
const original = {
  formFindUnique: prisma.form.findUnique,
  compositionFindFirst: prisma.compositionSession.findFirst,
  compositionFindUnique: prisma.compositionSession.findUnique,
  transactionFindMany: prisma.clinicalTransaction.findMany,
  formFindMany: prisma.form.findMany,
  compositionCreate: prisma.compositionSession.create,
  compositionUpdate: prisma.compositionSession.update,
  compositionUpdateMany: prisma.compositionSession.updateMany,
  formSessionFindMany: prisma.formSession.findMany,
  formSessionUpdateMany: prisma.formSession.updateMany,
  resolvePatientReference: patients.resolvePatientReference,
  getFormSession: formSessions.getFormSession,
  validateFormSession: formSessions.validateFormSession,
};

function compositionForm(blocks = [{ id: 'person', type: 'form', formId: 'person-form', title: 'Person' }], openEhrOptions) {
  return {
    id: 'composition-form', version: '2.0.0', status: 'published', canonical_json: {
      extensions: {
        'watehr.composition': {
          schemaVersion: '1.0',
          pages: [{ id: 'overview', title: 'Übersicht', blocks, layout: blocks.map((block) => ({ id: `slot-${block.id}`, element: 'block', blockId: block.id })) }],
        },
        ...(openEhrOptions ? { 'org.openehr.form': openEhrOptions } : {}),
      },
    },
  };
}

function installStore({ blocks, openEhrOptions } = {}) {
  const records = new Map();
  const childRows = new Map();
  let sequence = 0;
  const forms = new Map([['composition-form', compositionForm(blocks, openEhrOptions)]]);
  const now = () => new Date('2026-08-05T10:00:00.000Z');
  const clone = (value) => ({ ...value, childSessions: { ...value.childSessions }, childSessionGroups: { ...value.childSessionGroups } });

  prisma.form.findUnique = async ({ where }) => forms.get(where.id) || null;
  prisma.compositionSession.findFirst = async ({ where }) => [...records.values()].filter((record) => (
    record.compositionFormId === where.compositionFormId
    && record.patientId === where.patientId
    && record.patientNamespace === where.patientNamespace
    && record.userId === where.userId
    && record.mode === where.mode
    && where.status.in.includes(record.status)
  )).sort((left, right) => right.updatedAt - left.updatedAt)[0] || null;
  prisma.compositionSession.findUnique = async ({ where }) => records.get(where.id) || null;
  const transactions = [];
  prisma.clinicalTransaction.findMany = async ({ where }) => transactions.filter((item) => where.compositionSessionId.in.includes(item.compositionSessionId));
  prisma.compositionSession.create = async ({ data }) => {
    sequence += 1;
    const record = { id: `composition-session-${sequence}`, ...data, revision: 0, createdAt: now(), updatedAt: now() };
    records.set(record.id, record);
    return clone(record);
  };
  prisma.compositionSession.update = async ({ where, data }) => {
    const current = records.get(where.id);
    if (!current) throw new Error('missing composition session');
    const record = {
      ...current,
      ...data,
      revision: data.revision?.increment ? current.revision + data.revision.increment : (data.revision ?? current.revision),
      updatedAt: now(),
    };
    records.set(record.id, record);
    return clone(record);
  };
  // Mirrors real Postgres semantics for the one shape attachCompositionChild
  // actually uses: a conditional update gated by a where.revision match,
  // returning how many rows it actually touched (0 or 1 here, since id is
  // unique) - this is what lets a concurrency test genuinely exercise the
  // "someone else updated first" retry path instead of always succeeding.
  prisma.compositionSession.updateMany = async ({ where, data }) => {
    const current = records.get(where.id);
    if (!current || (where.revision !== undefined && current.revision !== where.revision)) return { count: 0 };
    const record = {
      ...current,
      ...data,
      revision: data.revision?.increment ? current.revision + data.revision.increment : (data.revision ?? current.revision),
      updatedAt: now(),
    };
    records.set(record.id, record);
    return { count: 1 };
  };
  prisma.formSession.findMany = async ({ where }) => where.id.in.map((id) => childRows.get(id)).filter(Boolean);
  prisma.formSession.updateMany = async ({ where, data }) => {
    childRows.set(where.id, { ...childRows.get(where.id), ...data });
    return { count: 1 };
  };
  patients.resolvePatientReference = async (patientId, namespace) => ({ patientId: patientId === 'local-ada' ? 'ada-1' : patientId, patientNamespace: namespace || 'tenant-a', ehrId: `ehr-${patientId === 'local-ada' ? 'ada-1' : patientId}` });
  formSessions.getFormSession = async (id) => {
    const row = childRows.get(id);
    if (!row) throw new Error('missing child session');
    return { patientNamespace: 'tenant-a', ehrId: 'ehr-ada-1', mode: 'create', ...row, patientId: 'ada-1' };
  };
  formSessions.validateFormSession = async (id) => {
    const current = childRows.get(id);
    childRows.set(id, { ...current, status: 'ready', validation: [] });
    return { valid: true, session: childRows.get(id) };
  };

  return { records, childRows, transactions, restore: () => {
    prisma.form.findUnique = original.formFindUnique;
    prisma.compositionSession.findFirst = original.compositionFindFirst;
    prisma.compositionSession.findUnique = original.compositionFindUnique;
    prisma.clinicalTransaction.findMany = original.transactionFindMany;
    prisma.form.findMany = original.formFindMany;
    prisma.compositionSession.create = original.compositionCreate;
    prisma.compositionSession.update = original.compositionUpdate;
    prisma.compositionSession.updateMany = original.compositionUpdateMany;
    prisma.formSession.findMany = original.formSessionFindMany;
    prisma.formSession.updateMany = original.formSessionUpdateMany;
    patients.resolvePatientReference = original.resolvePatientReference;
    formSessions.getFormSession = original.getFormSession;
    formSessions.validateFormSession = original.validateFormSession;
  } };
}

test('composition session resumes a draft for the same canonical patient and namespace', async () => {
  const store = installStore();
  try {
    const first = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-a', mode: 'edit' }, actor);
    const resumed = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-a', mode: 'edit' }, actor);
    const otherNamespace = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-b', mode: 'edit' }, actor);

    assert.equal(first.patientId, 'ada-1');
    assert.equal(first.status, 'draft');
    assert.equal(first.children[0].status, 'not_started');
    assert.equal(resumed.id, first.id);
    assert.notEqual(otherNamespace.id, first.id);
  } finally { store.restore(); }
});

test('a form that could not be saved is refused before it is filled in, an open draft stays accessible', async (t) => {
  const start = (extra = {}) => compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-a', mode: 'create', ...extra }, actor);
  const answer = (state) => { t.mock.method(templates, 'provideFormInstanceTemplate', async () => ({ state, status: 403 })); };
  const sectionsGoTo = (...providers) => { prisma.form.findMany = async () => providers.map((providerId) => ({ canonical_json: providerId ? { settings: { submission: { providerId } } } : {} })); };
  const refused = (error) => error.status === 409 && error.details.code === 'FORM_INSTANCE_TEMPLATE_MISSING' && /startet nicht/.test(error.message);
  const store = installStore();
  try {
    sectionsGoTo(undefined);
    for (const state of ['missing', 'denied']) {
      answer(state);
      await assert.rejects(start(), refused, state);
      await assert.rejects(start({ forceNew: true }), refused, state);
    }
    assert.equal(store.records.size, 0, 'nothing is left behind');
    // Showing something writes nothing, and a form sent to a plugin does not end up in EHRbase.
    assert.equal((await start({ mode: 'view' })).mode, 'view');
    sectionsGoTo('outbox');
    await start({ patientNamespace: 'tenant-b' });
    sectionsGoTo('outbox', undefined);
    await assert.rejects(start({ patientNamespace: 'tenant-c' }), refused);
    // Without an answer the draft is kept here until EHRbase is back.
    answer('unreachable');
    const draft = await start();
    answer('missing');
    assert.equal((await start()).id, draft.id);
    await assert.rejects(start({ forceNew: true }), refused);
  } finally { store.restore(); }
});

test('storageStrategy "always_new" on the Composition form skips resuming an open session', async () => {
  const store = installStore({ openEhrOptions: { storageStrategy: 'always_new' } });
  try {
    const first = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-a', mode: 'edit' }, actor);
    const second = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada', patientNamespace: 'tenant-a', mode: 'edit' }, actor);
    assert.notEqual(second.id, first.id);
  } finally { store.restore(); }
});

test('attaching, validating and submitting child forms updates the parent progress', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('child-1', { id: 'child-1', formId: 'person-form', status: 'draft', validation: [] });
    const attached = await compositions.attachCompositionChild(parent.id, 'person', 'child-1', actor);
    assert.equal(attached.status, 'in_progress');
    assert.equal(attached.progress.started, 1);
    const child = store.childRows.get('child-1');
    assert.deepEqual([child.compositionSessionId, child.blockId], [parent.id, 'person'], 'the section names its form as well');

    const validated = await compositions.validateCompositionSession(parent.id, actor);
    assert.equal(validated.valid, true);
    assert.equal(validated.session.status, 'ready');

    store.childRows.set('child-1', { ...store.childRows.get('child-1'), status: 'submitted' });
    const completed = await compositions.getCompositionSession(parent.id, actor);
    assert.equal(completed.status, 'submitted');
    assert.equal(completed.progress.submitted, 1);
  } finally { store.restore(); }
});

test('two blocks attaching at the same time never drop one another\'s attachment', async () => {
  const blocks = [{ id: 'person', type: 'form', formId: 'person-form', title: 'Person' }, { id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose' }];
  const store = installStore({ blocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('child-person', { id: 'child-person', formId: 'person-form', status: 'draft', validation: [] });
    store.childRows.set('child-diagnosis', { id: 'child-diagnosis', formId: 'diagnosis-form', status: 'draft', validation: [] });

    // Both start from the same revision - the read-modify-write race this
    // guards against (e.g. the same Composition open in two tabs, or two
    // form iframes both finishing their launch around the same time).
    await Promise.all([
      compositions.attachCompositionChild(parent.id, 'person', 'child-person', actor),
      compositions.attachCompositionChild(parent.id, 'diagnosis', 'child-diagnosis', actor),
    ]);

    const finalSession = await compositions.getCompositionSession(parent.id, actor);
    assert.equal(finalSession.childSessions.person, 'child-person', 'the person block attachment must survive');
    assert.equal(finalSession.childSessions.diagnosis, 'child-diagnosis', 'the diagnosis block attachment must survive');
    assert.equal(finalSession.progress.started, 2);
  } finally { store.restore(); }
});

test('a Composition never attaches a child session from another form or patient', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('wrong-child', { id: 'wrong-child', formId: 'different-form', status: 'draft', validation: [] });
    await assert.rejects(
      compositions.attachCompositionChild(parent.id, 'person', 'wrong-child', actor),
      /does not match this composition context/i,
    );
  } finally { store.restore(); }
});

// The block's own formId ('person-form') is a snapshot from whenever the
// Composition was authored - a Form Section republish
// (create_form_draft/publish_form) archives that exact row and mints a new
// one under the same parent_id, so a freshly-launched child session
// legitimately carries that NEW id, not the block's original one. Without
// lineage-aware matching here, attaching such a child fails with "does not
// match this composition context" on every Composition embedding a Form
// Section that's ever been republished. Confirmed live (2026-09-02)
// against "Patientenstammdaten"/"Person (Basis)".
test('a child session bound to a republished sibling of the block\'s Form Section still attaches successfully', async () => {
  const store = installStore();
  const originalFormFindUnique = prisma.form.findUnique;
  prisma.form.findUnique = async ({ where }) => {
    if (where.id === 'person-form-v2') return { id: 'person-form-v2', parent_id: 'person-form', status: 'published' };
    return originalFormFindUnique({ where });
  };
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('child-1', { id: 'child-1', formId: 'person-form-v2', status: 'draft', validation: [] });
    const attached = await compositions.attachCompositionChild(parent.id, 'person', 'child-1', actor);
    assert.equal(attached.status, 'in_progress');
    assert.equal(attached.childSessions.person, 'child-1');
  } finally { prisma.form.findUnique = originalFormFindUnique; store.restore(); }
});

const manualAddBlocks = [{ id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose', manualAdd: true }];
const requiredManualAddBlocks = [{ id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose', manualAdd: true, requireAtLeastOne: true }];

test('a manualAdd block with zero instances is optional by default - not counted in progress', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    assert.equal(parent.children.length, 0, 'an untouched, non-required manualAdd block contributes no children');
    assert.equal(parent.progress.total, 0);
  } finally { store.restore(); }
});

test('a manualAdd block with requireAtLeastOne shows one outstanding not_started entry until an instance is added', async () => {
  const store = installStore({ blocks: requiredManualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    assert.equal(parent.children.length, 1);
    assert.equal(parent.children[0].status, 'not_started');
    assert.equal(parent.children[0].sessionId, undefined);
    assert.equal(parent.progress.total, 1);
  } finally { store.restore(); }
});

test('a plain (non-instance) attach against a manualAdd block is rejected', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('diag-1', { id: 'diag-1', formId: 'diagnosis-form', status: 'draft', validation: [] });
    await assert.rejects(
      compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-1', actor),
      /requires asNewInstance/i,
    );
  } finally { store.restore(); }
});

test('asNewInstance against a non-manualAdd block is rejected', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('child-1', { id: 'child-1', formId: 'person-form', status: 'draft', validation: [] });
    await assert.rejects(
      compositions.attachCompositionChild(parent.id, 'person', 'child-1', actor, { asNewInstance: true }),
      /does not allow multiple instances/i,
    );
  } finally { store.restore(); }
});

test('clicking "+" repeatedly adds several independent instances of the same manualAdd block', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('diag-1', { id: 'diag-1', formId: 'diagnosis-form', status: 'draft', validation: [] });
    store.childRows.set('diag-2', { id: 'diag-2', formId: 'diagnosis-form', status: 'draft', validation: [] });
    store.childRows.set('diag-3', { id: 'diag-3', formId: 'diagnosis-form', status: 'draft', validation: [] });

    let session = await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-1', actor, { asNewInstance: true });
    session = await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-2', actor, { asNewInstance: true });
    session = await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-3', actor, { asNewInstance: true });

    assert.deepEqual(session.childSessionGroups.diagnosis, ['diag-1', 'diag-2', 'diag-3']);
    assert.equal(session.children.length, 3);
    assert.equal(session.progress.total, 3);
    assert.equal(session.progress.started, 3);
    assert.ok(session.children.every((child) => child.manualAdd === true));
    assert.deepEqual(session.children.map((child) => child.instanceIndex), [1, 2, 3]);

    // re-attaching an already-present session id is a no-op, not a duplicate
    const noop = await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-1', actor, { asNewInstance: true });
    assert.deepEqual(noop.childSessionGroups.diagnosis, ['diag-1', 'diag-2', 'diag-3']);
  } finally { store.restore(); }
});

test('removing a draft manualAdd instance detaches it without touching the others', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('diag-1', { id: 'diag-1', formId: 'diagnosis-form', status: 'draft', validation: [] });
    store.childRows.set('diag-2', { id: 'diag-2', formId: 'diagnosis-form', status: 'draft', validation: [] });
    await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-1', actor, { asNewInstance: true });
    await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-2', actor, { asNewInstance: true });

    const after = await compositions.removeCompositionInstance(parent.id, 'diagnosis', 'diag-1', actor);
    assert.deepEqual(after.childSessionGroups.diagnosis, ['diag-2']);
    assert.equal(after.children.length, 1);
  } finally { store.restore(); }
});

test('an already-submitted manualAdd instance cannot be removed', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('diag-1', { id: 'diag-1', formId: 'diagnosis-form', status: 'draft', validation: [] });
    await compositions.attachCompositionChild(parent.id, 'diagnosis', 'diag-1', actor, { asNewInstance: true });
    store.childRows.set('diag-1', { ...store.childRows.get('diag-1'), status: 'submitted' });

    await assert.rejects(
      compositions.removeCompositionInstance(parent.id, 'diagnosis', 'diag-1', actor),
      /cannot|können nicht entfernt/i,
    );
  } finally { store.restore(); }
});

test('removeCompositionInstance rejects a block that is not manualAdd', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    await assert.rejects(
      compositions.removeCompositionInstance(parent.id, 'person', 'child-1', actor),
      /does not allow multiple instances/i,
    );
  } finally { store.restore(); }
});

test('document reads batch definitions and child states without writing progress or reusing a completed draft', async t => {
  const store = installStore();
  try {
    const input = { compositionFormId: 'composition-form', patientId: 'local-ada' };
    const parent = await compositions.startCompositionSession(input, actor);
    store.childRows.set('child', { id: 'child', formId: 'person-form', status: 'draft', validation: [] });
    await compositions.attachCompositionChild(parent.id, 'person', 'child', actor);
    store.childRows.get('child').status = 'submitted';
    const record = store.records.get(parent.id);
    const snapshot = structuredClone(record);
    const direct = await compositions.getCompositionSession(parent.id, actor);
    assert.deepEqual(store.records.get(parent.id), snapshot);
    assert.equal(direct.status, 'submitted');
    const records = Array.from({ length: 20 }, (_, i) => ({
      ...record, id: 'doc-' + i, childSessions: { person: 'child-' + i },
    }));
    const originalParents = prisma.compositionSession.findMany;
    const originalForms = prisma.form.findMany;
    t.after(() => {
      prisma.compositionSession.findMany = originalParents;
      prisma.form.findMany = originalForms;
    });
    prisma.compositionSession.findMany = async () => records;
    const forms = prisma.form.findMany = t.mock.fn(async ({ where }) => {
      assert.deepEqual(where.id.in, ['composition-form']);
      return [compositionForm()];
    });
    let calls = 0;
    const findMany = prisma.formSession.findMany;
    prisma.formSession.findMany = async ({ where }) => {
      calls++;
      return where.id.in.map(id => ({ id, status: id === 'child-0' ? 'submitted' : 'draft', validation: [] }));
    };
    const list = await compositions.getCompositionSessionsForPatient('ada-1', actor);
    assert.equal(forms.mock.callCount(), 1);
    assert.equal(calls, 1);
    assert.equal(list.length, 20);
    assert.equal(list[0].status, 'submitted');
    assert.equal(list[1].status, 'in_progress');
    assert.equal(list[0].revision, record.revision);
    prisma.formSession.findMany = findMany;
    const next = await compositions.startCompositionSession(input, actor);
    assert.notEqual(next.id, parent.id);
  } finally { store.restore(); }
});

test('same patient id in another namespace, EHR or mode cannot be attached', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'ada-1' }, actor);
    for (const extra of [{ patientNamespace: 'tenant-b' }, { ehrId: 'other' }, { mode: 'view' }]) {
      store.childRows.set('child', { id: 'child', formId: 'person-form', status: 'draft', ...extra });
      await assert.rejects(compositions.attachCompositionChild(parent.id, 'person', 'child', actor),
        { status: extra.mode ? 403 : 422 });
    }
    assert.equal(store.records.get(parent.id).revision, 0);
  } finally { store.restore(); }
});

test('four concurrent additions preserve every instance even after repeated revision conflicts', async () => {
  const store = installStore({ blocks: manualAddBlocks });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'ada-1' }, actor);
    const ids = ['one', 'two', 'three', 'four'];
    for (const id of ids) store.childRows.set(id, { id, formId: 'diagnosis-form', status: 'draft', validation: [] });
    await Promise.all(ids.map(id => compositions.attachCompositionChild(parent.id, 'diagnosis', id, actor, { asNewInstance: true })));
    const final = await compositions.getCompositionSession(parent.id, actor);
    assert.deepEqual(final.childSessionGroups.diagnosis.sort(), ids.sort());
    assert.equal(final.revision, ids.length);
  } finally { store.restore(); }
});

test('stale child revision blocks validation before any sibling is touched', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('child', { id: 'child', formId: 'person-form', status: 'draft', validation: [], revision: 4 });
    await compositions.attachCompositionChild(parent.id, 'person', 'child', actor);
    await assert.rejects(compositions.validateCompositionSession(parent.id, actor, {}),
      { status: 409, details: { code: 'SESSION_REVISION_CONFLICT' } });
    await assert.rejects(compositions.validateCompositionSession(parent.id, actor, { child: 3 }),
      { status: 409, details: { code: 'SESSION_REVISION_CONFLICT' } });
    assert.equal(store.childRows.get('child').status, 'draft');
    const result = await compositions.validateCompositionSession(parent.id, actor, { child: 4 });
    assert.equal(result.valid, true);
  } finally { store.restore(); }
});

const sectionForm = {
  id: 'person-form', version: '1.0.0', canonical_json: {
    id: 'person-form', name: 'Person', version: '1.0.0', sourceTemplates: [], bindings: {}, locales: {},
    layout: { type: 'form', children: [{ type: 'input-text', id: 'name', label: 'Name', binding: { path: '/x', rmType: 'DV_TEXT' } }] },
  },
};
const child = (id, values, extra = {}) => ({
  id, formId: 'person-form', mode: 'create', status: 'in_progress', revision: 1, values, baseValues: {}, validation: [],
  draftReference: null, providerReference: null, lifecycleState: 'new', changeType: null, changeDescription: null, ...extra,
});

test('an optional section blocks neither unopened nor empty, and is not validated', async () => {
  const store = installStore({ blocks: [
    { id: 'person', type: 'form', formId: 'person-form' },
    { id: 'unopened', type: 'form', formId: 'person-form', optional: true },
    { id: 'empty', type: 'form', formId: 'person-form', optional: true },
  ] });
  prisma.form.findMany = async () => [sectionForm];
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('a', child('a', { name: 'Ada' }));
    store.childRows.set('b', child('b', { name: '' }, { validation: [{ path: 'name', code: 'required', message: 'Pflichtfeld' }] }));
    await compositions.attachCompositionChild(parent.id, 'person', 'a', actor);
    await compositions.attachCompositionChild(parent.id, 'empty', 'b', actor);
    // The empty section's editor is not open: its revision is not sent.
    const checked = await compositions.validateCompositionSession(parent.id, actor, { a: 1 });
    assert.equal(checked.valid, true);
    assert.deepEqual(checked.children.map((item) => item.plan.operation), ['creation', 'skip', 'skip']);
    assert.equal(store.childRows.get('b').status, 'in_progress');
    assert.equal(checked.children[2].issues, undefined);

    store.childRows.set('b', child('b', { name: 'Grace' }));
    await assert.rejects(compositions.validateCompositionSession(parent.id, actor, { a: 1 }), { status: 409 });
  } finally { store.restore(); }
});

test('a required section still has to be opened', async () => {
  const store = installStore();
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    const checked = await compositions.validateCompositionSession(parent.id, actor);
    assert.equal(checked.valid, false);
    assert.equal(checked.children[0].plan.operation, 'blocked');
  } finally { store.restore(); }
});

test('sections left out by a committed save count as done until they are edited again', async () => {
  const store = installStore({ blocks: [
    { id: 'person', type: 'form', formId: 'person-form' },
    { id: 'more', type: 'form', formId: 'person-form', optional: true },
    { id: 'unopened', type: 'form', formId: 'person-form', optional: true },
  ] });
  try {
    const parent = await compositions.startCompositionSession({ compositionFormId: 'composition-form', patientId: 'local-ada' }, actor);
    store.childRows.set('a', child('a', { name: 'Ada' }, { status: 'submitted' }));
    store.childRows.set('b', child('b', {}, { revision: 4 }));
    await compositions.attachCompositionChild(parent.id, 'person', 'a', actor);
    await compositions.attachCompositionChild(parent.id, 'more', 'b', actor);
    assert.equal((await compositions.getCompositionSession(parent.id, actor)).status, 'in_progress');
    store.transactions.push({ compositionSessionId: parent.id, skipped: [
      { blockId: 'more', formSessionId: 'b', revision: 4, state: 'empty' }, { blockId: 'unopened', state: 'empty' },
    ] });
    const done = await compositions.getCompositionSession(parent.id, actor);
    assert.deepEqual(done.children.map((item) => item.status), ['submitted', 'skipped', 'skipped']);
    assert.equal(done.status, 'submitted');
    store.childRows.get('b').revision = 5;
    const reopened = await compositions.getCompositionSession(parent.id, actor);
    assert.equal(reopened.children[1].status, 'in_progress');
    assert.equal(reopened.status, 'in_progress');
  } finally { store.restore(); }
});
