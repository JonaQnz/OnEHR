const assert = require('node:assert/strict');
const test = require('node:test');

// Drafts stay in onEHR: EHRbase stores every version as complete, so it only
// gets a document on the final submission. A plugin's data provider that takes
// drafts gets them, unless settings.runtime.pushDraftsToProvider (per form) or
// pushDraftsToProviderByDefault (general) says otherwise.
const prisma = require('../dist/db/prisma').default;
const patients = require('../dist/services/patientService');
const compositionRepo = require('../dist/services/compositionRepository');
const configService = require('../dist/services/configService');
const formSessions = require('../dist/services/formSessionService');
const { pluginRegistry } = require('../dist/plugins/pluginRegistry');

const actor = { userId: 'clinician-1', authMode: 'local' };

const original = {
  formFindUnique: prisma.form.findUnique,
  formSessionFindUnique: prisma.formSession.findUnique,
  formSessionUpdate: prisma.formSession.update,
  resolvePatientReference: patients.resolvePatientReference,
  getCompositionRepository: compositionRepo.getCompositionRepository,
  getConfig: configService.getConfig,
};

function form(pushDraftsToProvider) {
  return {
    id: 'vitals-form',
    version: '1.0.0',
    status: 'published',
    canonical_json: {
      id: 'vitals-form',
      name: 'Vitals',
      version: '1.0.0',
      sourceTemplates: [],
      layout: { type: 'form', children: [] },
      bindings: {},
      locales: {},
      ...(pushDraftsToProvider !== undefined ? { settings: { runtime: { pushDraftsToProvider } } } : {}),
    },
  };
}

function installStore({ formPushSetting, pushDraftsToProviderByDefault } = {}) {
  const now = () => new Date('2026-08-27T10:00:00.000Z');
  let session = {
    id: 'session-1', formId: 'vitals-form', formVersion: '1.0.0', mode: 'create', status: 'draft',
    patientId: 'patient-1', patientNamespace: null, userId: actor.userId, authMode: actor.authMode,
    values: {}, validation: [], revision: 0, providerId: null, providerReference: null, draftReference: null,
    lifecycleState: 'new', lifecycleConfirmed: false, createdAt: now(), updatedAt: now(),
  };
  let commitCalls = 0;
  let commit;

  prisma.form.findUnique = async ({ where }) => (where.id === 'vitals-form' ? form(formPushSetting) : null);
  prisma.formSession.findUnique = async () => ({ ...session });
  prisma.formSession.update = async ({ data }) => {
    session = { ...session, ...data, updatedAt: now() };
    return { ...session };
  };
  patients.resolvePatientReference = async (patientId, namespace) => ({ patientId, patientNamespace: namespace, ehrId: `ehr-${patientId}`, origin: 'native' });
  compositionRepo.getCompositionRepository = () => ({
    commit: async (input) => {
      commitCalls += 1;
      commit = input;
      const { values } = input;
      return { providerId: 'ehrbase', reference: 'composition-1::1', lifecycleState: 'incomplete', lifecycleConfirmed: true, values, metadata: {} };
    },
  });
  configService.getConfig = () => ({ ...(pushDraftsToProviderByDefault !== undefined ? { pushDraftsToProviderByDefault } : {}) });

  return {
    getSession: () => session,
    getCommitCalls: () => commitCalls,
    getCommit: () => commit,
    restore: () => {
      prisma.form.findUnique = original.formFindUnique;
      prisma.formSession.findUnique = original.formSessionFindUnique;
      prisma.formSession.update = original.formSessionUpdate;
      patients.resolvePatientReference = original.resolvePatientReference;
      compositionRepo.getCompositionRepository = original.getCompositionRepository;
      configService.getConfig = original.getConfig;
    },
  };
}

/** How many drafts a plugin's data provider got after one save. */
async function draftsSentToPlugin(settings) {
  const store = installStore(settings);
  let sent = 0;
  const plugin = {
    id: 'workflow', displayName: 'Workflow', capabilities: ['submit', 'draft'],
    draft: async () => { sent += 1; return { providerId: 'workflow', reference: 'draft-1' }; },
  };
  const original = pluginRegistry.getDataProvider;
  pluginRegistry.getDataProvider = (id) => (id === 'workflow' ? plugin : undefined);
  try {
    const saved = await formSessions.autosaveFormSessionDraft('session-1', 'workflow', actor, { note: 'hello' });
    assert.deepEqual(saved.values, { note: 'hello' }, 'onEHR keeps the draft in any case');
    assert.equal(store.getSession().draftReference, sent ? 'draft-1' : null);
    return sent;
  } finally {
    pluginRegistry.getDataProvider = original;
    store.restore();
  }
}

test('a draft never reaches EHRbase, whatever the settings say', async () => {
  for (const settings of [{}, { formPushSetting: true }, { pushDraftsToProviderByDefault: true }]) {
    for (const session of [{}, { mode: 'edit', providerReference: 'doc::sys::1', lifecycleState: 'complete' }, { mode: 'prefill', providerReference: 'doc::sys::1' }]) {
      const store = installStore(settings);
      try {
        Object.assign(store.getSession(), session);
        const before = { ...store.getSession() };
        const saved = await formSessions.autosaveFormSessionDraft('session-1', 'ehrbase', actor, { note: 'hello' });
        assert.deepEqual(saved.values, { note: 'hello' });
        assert.equal(store.getCommitCalls(), 0);
        const { draftReference, providerReference, lifecycleState, status } = store.getSession();
        assert.deepEqual({ draftReference, providerReference, lifecycleState, status },
          { draftReference: null, providerReference: before.providerReference, lifecycleState: before.lifecycleState, status: 'in_progress' });
      } finally { store.restore(); }
    }
  }
});

test('a draft EHRbase already has from an earlier version is continued by the submission, not by saving', async () => {
  const store = installStore();
  try {
    store.getSession().draftReference = 'composition-1::sys::1';
    await formSessions.autosaveFormSessionDraft('session-1', 'ehrbase', actor, { note: 'hello' });
    assert.equal(store.getCommitCalls(), 0);
    assert.equal(store.getSession().draftReference, 'composition-1::sys::1');
    await formSessions.submitFormSessionToProvider('session-1', 'ehrbase', actor);
    assert.equal(store.getCommitCalls(), 1);
    assert.deepEqual([store.getCommit().reference, store.getCommit().continuesDraft], ['composition-1::sys::1', true]);
    assert.equal(store.getSession().draftReference, null);
  } finally { store.restore(); }
});

test('a plugin that takes drafts gets them unless the form or the general setting says no', async () => {
  assert.equal(await draftsSentToPlugin({}), 1);
  assert.equal(await draftsSentToPlugin({ formPushSetting: false }), 0);
  assert.equal(await draftsSentToPlugin({ pushDraftsToProviderByDefault: false }), 0);
  assert.equal(await draftsSentToPlugin({ formPushSetting: true, pushDraftsToProviderByDefault: false }), 1);
});

test('stale and concurrent draft saves cannot overwrite a newer revision or reach the provider', async () => {
  const store = installStore();
  try {
    const save = revision => formSessions.autosaveFormSessionDraft('session-1', 'ehrbase', actor, { note: 'late' }, revision);
    const conflict = { status: 409, details: { code: 'SESSION_REVISION_CONFLICT' } };
    await assert.rejects(save(1), conflict);
    prisma.formSession.update = async ({ where }) => {
      assert.deepEqual(where, { id: 'session-1', revision: 0 });
      throw Object.assign(new Error('lost race'), { code: 'P2025' });
    };
    await assert.rejects(save(0), conflict);
    assert.equal(store.getCommitCalls(), 0);
    assert.deepEqual(store.getSession().values, {});
  } finally { store.restore(); }
});

test('view sessions reject PATCH, validation, withdrawal and submission before any write', async () => {
  const service = require('../dist/services/formSessionService');
  const store = installStore();
  try {
    store.getSession().mode = 'view';
    await assert.rejects(service.patchFormSession('session-1', { values: { x: 1 } }, actor), { status: 403 });
    await assert.rejects(service.validateFormSession('session-1', actor), { status: 403 });
    await assert.rejects(service.withdrawFormSessionFromProvider('session-1', 'ehrbase', actor), { status: 403 });
    await assert.rejects(service.submitFormSessionToProvider('session-1', 'ehrbase', actor), { status: 403 });
    assert.equal(store.getCommitCalls(), 0);
    assert.equal(store.getSession().revision, 0);
  } finally { store.restore(); }
});

test('a stale finalization cannot revalidate and submit a newer draft', async () => {
  const service = require('../dist/services/formSessionService');
  const store = installStore();
  try {
    store.getSession().revision = 7;
    await assert.rejects(service.submitFormSessionToProvider('session-1', 'ehrbase', actor, { validatedRevision: 6 }),
      { status: 409, details: { code: 'SESSION_REVISION_CONFLICT' } });
    await assert.rejects(service.validateFormSession('session-1', actor, 6), { status: 409 });
    assert.equal(store.getCommitCalls(), 0);
    assert.equal(store.getSession().revision, 7);
  } finally { store.restore(); }
});

test('amendment details belong to the completed edit and are versioned with the field values', async () => {
  const service = require('../dist/services/formSessionService');
  const store = installStore();
  const patch = { values: {}, expectedRevision: 0, changeType: 'amendment', changeDescription: '  Korrektur  ' };
  try {
    await assert.rejects(service.patchFormSession('session-1', patch, actor), { status: 409 });
    Object.assign(store.getSession(), { mode: 'edit', lifecycleState: 'complete' });
    await assert.rejects(service.patchFormSession('session-1', { ...patch, changeType: 'invalid' }, actor), { status: 400 });
    const updated = await service.patchFormSession('session-1', patch, actor);
    assert.equal(updated.changeType, 'amendment');
    assert.equal(updated.changeDescription, 'Korrektur');
    await assert.rejects(service.patchFormSession('session-1', { ...patch, changeDescription: 'older' }, actor), { status: 409 });
    assert.equal(store.getCommitCalls(), 0);
  } finally { store.restore(); }
});

test('afterValidate cannot leave a session ready after clearing a required field in place', async t => {
  const store = installStore();
  try {
    const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
    const template = form();
    template.canonical_json.layout.children.push({ id: 'notes', type: 'input-text', required: true });
    prisma.form.findUnique = async () => template;
    store.getSession().values.notes = 'valid';
    t.mock.method(pluginRegistry, 'runHook', async (name, context) => {
      if (name === 'afterValidate') {
        assert.equal(context.metadata.valid, true);
        context.data.notes = '';
      }
      return context;
    });
    const checked = await formSessions.validateFormSession('session-1', actor);
    assert.equal(checked.valid, false);
    assert.equal(checked.session.status, 'in_progress');
    assert.equal(checked.issues[0].code, 'required');
    assert.equal(store.getCommitCalls(), 0);
  } finally { store.restore(); }
});

test('afterSubmit observes the confirmed values and cannot rewrite the stored document', async t => {
  const store = installStore();
  try {
    const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
    const events = [];
    t.mock.method(pluginRegistry, 'runHook', async (name, context) => {
      events.push(name);
      if (name === 'beforeSubmit') context.data.notes = 'confirmed';
      if (name === 'afterSubmit') {
        events.push(store.getSession().status);
        assert.equal(context.metadata.status, 'submitted');
        context.data.notes = 'too late';
      }
      return context;
    });
    const result = await formSessions.submitFormSessionToProvider('session-1', 'ehrbase', actor);
    assert.deepEqual(events, ['beforeValidate', 'afterValidate', 'beforeSubmit', 'afterSubmit', 'submitted']);
    assert.equal(result.session.values.notes, 'confirmed');
    assert.equal(store.getCommitCalls(), 1);
  } finally { store.restore(); }
});
