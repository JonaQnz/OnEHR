const assert = require('node:assert/strict');
const test = require('node:test');

// The CDR-side half of the Form Session lifecycle (P2, formSessionCdrWriter):
// handing over a draft, committing a submission and withdrawing a composition.
// These tests pin the rules that only ever mattered at the provider boundary -
// who gets a draft at all, which reference it seeds from, and which provider
// failures are surfaced vs. swallowed.
const prisma = require('../dist/db/prisma').default;
const compositionRepo = require('../dist/services/compositionRepository');
const writer = require('../dist/services/formSessionCdrWriter');
const { EhrbaseProviderError, ehrbaseDataProvider } = require('../dist/services/ehrbaseDataProvider');
const { HttpError } = require('../dist/middleware/errorHandler');

const original = {
  formSessionUpdate: prisma.formSession.update,
  getCompositionRepository: compositionRepo.getCompositionRepository,
};

function installStore({ draftError, withRepository = true } = {}) {
  const updates = [];
  const drafts = [];
  let session = {
    id: 'session-1', formId: 'vitals-form', formVersion: '1.0.0', mode: 'create', status: 'draft',
    patientId: 'patient-1', patientNamespace: null, userId: 'clinician-1', authMode: 'local',
    values: {}, validation: [], revision: 0, providerId: null, providerReference: null, draftReference: null,
    lifecycleState: 'new', lifecycleConfirmed: false,
    createdAt: new Date('2026-08-27T10:00:00.000Z'), updatedAt: new Date('2026-08-27T10:00:00.000Z'),
  };

  prisma.formSession.update = async ({ where, data }) => {
    updates.push({ where, data });
    session = { ...session, ...data, updatedAt: new Date() };
    return { ...session };
  };
  compositionRepo.getCompositionRepository = withRepository
    ? () => ({ commit: async () => { throw new Error('a draft must never be committed'); } })
    : () => undefined;

  return {
    getSession: () => session,
    getUpdates: () => updates,
    getDrafts: () => drafts,
    /** A plugin's data provider that takes drafts. */
    provider: {
      id: 'workflow',
      capabilities: ['draft', 'submit'],
      draft: async (input) => {
        drafts.push(input);
        if (draftError) throw draftError;
        return { providerId: 'workflow', reference: 'draft-1' };
      },
      submit: async () => { throw new Error('a draft is no submission'); },
      load: async () => ({}),
    },
    restore: () => {
      prisma.formSession.update = original.formSessionUpdate;
      compositionRepo.getCompositionRepository = original.getCompositionRepository;
    },
  };
}

function draftArgs(overrides = {}) {
  return {
    sessionId: 'session-1',
    mode: 'create',
    draftReference: null,
    providerReference: null,
    context: { mode: 'create', patientId: 'patient-1', ehrId: 'ehr-patient-1', sessionId: 'session-1', userId: 'clinician-1', authMode: 'local' },
    form: { id: 'vitals-form', version: '1.0.0', definition: { id: 'vitals-form' } },
    values: { note: 'hello' },
    ...overrides,
  };
}

test('EHRbase never gets a draft, neither a new one nor for a document being edited', async () => {
  const store = installStore();
  try {
    assert.equal(ehrbaseDataProvider.capabilities.includes('draft'), false);
    for (const session of [{}, { mode: 'edit', providerReference: 'comp-9::sys::1' }, { draftReference: 'comp-7::sys::2' }]) {
      assert.deepEqual(await writer.pushDraftToProvider(draftArgs({ provider: ehrbaseDataProvider, ...session })), {});
    }
    assert.equal(store.getUpdates().length, 0);
  } finally { store.restore(); }
});

test('a plugin that takes drafts gets them: seeded from the edited document, then from its own draft', async () => {
  const store = installStore();
  try {
    const { updated } = await writer.pushDraftToProvider(draftArgs({ provider: store.provider, mode: 'edit', providerReference: 'comp-9::1' }));
    assert.equal(store.getDrafts()[0].reference, 'comp-9::1');
    assert.equal(updated.draftReference, 'draft-1');
    assert.equal(updated.lifecycleState, 'incomplete');
    assert.equal(updated.lifecycleConfirmed, false);

    await writer.pushDraftToProvider(draftArgs({ provider: store.provider, providerReference: 'prefill-source::1' }));
    assert.equal('reference' in store.getDrafts()[1], false, 'a prefill source must never be overwritten');
    await writer.pushDraftToProvider(draftArgs({ provider: store.provider, draftReference: 'draft-7' }));
    assert.equal(store.getDrafts()[2].reference, 'draft-7', 'the session\'s own draft is continued');
  } finally { store.restore(); }
});

test('a version conflict on a draft is passed on, any other failure leaves the local draft as it is', async () => {
  const conflict = installStore({ draftError: new EhrbaseProviderError('changed elsewhere', 'COMPOSITION_VERSION_CONFLICT', 412) });
  try {
    await assert.rejects(writer.pushDraftToProvider(draftArgs({ provider: conflict.provider })), (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 412);
      return true;
    });
    assert.equal(conflict.getUpdates().length, 0);
  } finally { conflict.restore(); }
  const down = installStore({ draftError: new EhrbaseProviderError('unavailable', 'WORKFLOW_FAILED', 503) });
  try {
    assert.deepEqual(await writer.pushDraftToProvider(draftArgs({ provider: down.provider })), {});
    assert.equal(down.getUpdates().length, 0);
  } finally { down.restore(); }
});

test('withdrawComposition rejects an unknown provider with 501', async () => {
  const store = installStore({ withRepository: false });
  try {
    await assert.rejects(
      () => writer.withdrawComposition({ providerId: 'n8n', context: draftArgs().context, reference: 'comp-9::1' }),
      (error) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.status, 501);
        return true;
      },
    );
  } finally { store.restore(); }
});
