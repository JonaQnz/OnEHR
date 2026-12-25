const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const prisma = require('../dist/db/prisma').default;
const config = require('../dist/services/configService');
const connections = require('../dist/services/ehrbaseConnectionPlugins');
const fhirCdrService = require('../dist/services/fhirCdrService');
const ehrbaseDataProvider = require('../dist/services/ehrbaseDataProvider');
const callLog = require('../dist/services/integrationCallLogService');
const { checkArrivalInFhir, listFhirArrivals, verifyFhirForSubmission } = require('../dist/services/fhirVerificationService');

const { FORM_FHIR_MAPPING_EXTENSION_KEY } = require('core');

function formRow(extensions) {
  return {
    id: 'form-1',
    version: '1.0.0',
    canonical_json: {
      id: 'form-1', name: 'Test form', version: '1.0.0', schemaVersion: '1.0', revision: 0,
      layout: { type: 'form', children: [] },
      extensions,
    },
  };
}

function withMocks(mocks, fn) {
  const originals = mocks.map(([obj, key, value]) => {
    const original = obj[key];
    obj[key] = value;
    return [obj, key, original];
  });
  return Promise.resolve(fn()).finally(() => {
    originals.forEach(([obj, key, original]) => { obj[key] = original; });
  });
}

test('verifyFhirForSubmission returns "unmapped" for a form with no FHIR mapping extension', async () => {
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({})],
  ], async () => {
    const result = await verifyFhirForSubmission('form-1', 'ehr-1');
    assert.deepEqual(result, { status: 'unmapped' });
  });
});

test('verifyFhirForSubmission returns "unmapped" when the form does not exist', async () => {
  await withMocks([
    [prisma.form, 'findUnique', async () => null],
  ], async () => {
    const result = await verifyFhirForSubmission('missing-form', 'ehr-1');
    assert.deepEqual(result, { status: 'unmapped' });
  });
});

test('verifyFhirForSubmission returns "no-fhir-patient" when the patient has no fhirPatientId on file', async () => {
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({ [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'ServiceRequest' } })],
    [prisma.patient, 'findUnique', async () => ({ patientId: 'p-1', fhirPatientId: null })],
  ], async () => {
    const result = await verifyFhirForSubmission('form-1', 'ehr-1');
    assert.deepEqual(result, { status: 'no-fhir-patient' });
  });
});

test('verifyFhirForSubmission returns "no-fhir-patient" when the patient row does not exist at all', async () => {
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({ [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'ServiceRequest' } })],
    [prisma.patient, 'findUnique', async () => null],
  ], async () => {
    const result = await verifyFhirForSubmission('form-1', 'ehr-1');
    assert.deepEqual(result, { status: 'no-fhir-patient' });
  });
});

test('verifyFhirForSubmission searches with patient + mapping searchParams and returns the bundle, formId/sessionId passed through for logging', async () => {
  let searchCall;
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({ [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'ServiceRequest', searchParams: { status: 'active' } } })],
    [prisma.patient, 'findUnique', async () => ({ patientId: 'p-1', fhirPatientId: 'fhir-p-1' })],
    [fhirCdrService, 'searchFhirResource', async (resourceType, query, context) => {
      searchCall = { resourceType, query, context };
      return { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'ServiceRequest' } }] };
    }],
    [ehrbaseDataProvider.EhrbaseDataProvider.prototype, 'loadLatestCompositionContext', async () => undefined],
  ], async () => {
    const result = await verifyFhirForSubmission('form-1', 'ehr-1', { sessionId: 'session-1', operation: 'verify-manual' });
    assert.equal(result.status, 'ok');
    assert.equal(result.resourceType, 'ServiceRequest');
    assert.equal(result.bundle.entry.length, 1);
    assert.equal(searchCall.resourceType, 'ServiceRequest');
    assert.equal(searchCall.query.patient, 'fhir-p-1');
    assert.equal(searchCall.query.status, 'active');
    assert.equal(searchCall.context.formId, 'form-1');
    assert.equal(searchCall.context.sessionId, 'session-1');
    assert.equal(searchCall.context.ehrId, 'ehr-1');
    assert.equal(searchCall.context.patientId, 'p-1');
    assert.equal(searchCall.context.operation, 'verify-manual');
  });
});

test('verifyFhirForSubmission still returns the bundle when the best-effort composition-context lookup fails', async () => {
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({ [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'Procedure' } })],
    [prisma.patient, 'findUnique', async () => ({ patientId: 'p-1', fhirPatientId: 'fhir-p-1' })],
    [fhirCdrService, 'searchFhirResource', async () => ({ resourceType: 'Bundle', entry: [] })],
    [ehrbaseDataProvider.EhrbaseDataProvider.prototype, 'loadLatestCompositionContext', async () => { throw new Error('EHRbase unreachable'); }],
  ], async () => {
    const result = await verifyFhirForSubmission('form-1', 'ehr-1');
    assert.equal(result.status, 'ok');
    assert.equal(result.composition, undefined);
  });
});

test('verifyFhirForSubmission looks for the type picked on the screen, with the saved search parameters only for the saved type', async () => {
  const queries = [];
  await withMocks([
    [prisma.form, 'findUnique', async () => formRow({ [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'ServiceRequest', searchParams: { status: 'active' } } })],
    [prisma.patient, 'findUnique', async () => ({ patientId: 'p-1', fhirPatientId: 'fhir-p-1' })],
    [fhirCdrService, 'searchFhirResource', async (resourceType, query) => { queries.push([resourceType, query.status]); return { resourceType: 'Bundle', entry: [] }; }],
    [ehrbaseDataProvider.EhrbaseDataProvider.prototype, 'loadLatestCompositionContext', async () => undefined],
  ], async () => {
    assert.equal((await verifyFhirForSubmission('form-1', 'ehr-1', { resourceType: 'Condition' })).resourceType, 'Condition');
    await verifyFhirForSubmission('form-1', 'ehr-1', { resourceType: 'ServiceRequest' });
  });
  assert.deepEqual(queries, [['Condition', undefined], ['ServiceRequest', 'active']]);
});

const observation = (versionId) => ({ resourceType: 'Observation', id: 'doc', meta: { versionId } });
const bundle = (...resources) => ({ status: 200, data: { resourceType: 'Bundle', entry: resources.map((resource) => ({ resource })) } });

/** Sends version 2 of a document and answers the looks at FHIR one after the other; the last answer stays. */
async function send(answers, { fhirBaseUrl = 'https://fhir.invalid', extensions = { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'Observation', searchParams: { status: 'final' } } } } = {}) {
  const asked = [];
  const logged = [];
  let failure;
  // The wait does not keep a process alive. A server is, by its open port; here this does it.
  const running = setInterval(() => undefined, 1_000);
  try {
    await withMocks([
      [prisma.form, 'findUnique', async () => formRow(extensions)],
      [prisma.patient, 'findUnique', async () => ({ patientId: 'p-1' })],
      [config, 'getActiveEhrbaseConnection', () => ({ id: 'one', name: 'Testsystem', fhirBaseUrl })],
      [connections, 'getEhrbaseRequestConfig', async () => ({ headers: {} })],
      [axios, 'get', async (url, { params }) => {
        asked.push([url, params._id]);
        const answer = answers[Math.min(asked.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return answer;
      }],
      [callLog, 'logIntegrationCall', async (entry) => { logged.push(entry); }],
    ], () => checkArrivalInFhir({ formId: 'form-1', ehrId: 'ehr-1', formSessionId: 'session-1', versionUid: 'doc::hip.example::2' }, [0, 0, 0]).catch((error) => { failure = error; }));
  } finally { clearInterval(running); }
  return { asked, logged, failure };
}

test('after a submit onEHR waits until exactly this version is in FHIR, and keeps one answer', async () => {
  const { asked, logged } = await send([bundle(), bundle(observation('1')), bundle(observation('2'))]);
  assert.deepEqual(asked, Array(4).fill(['https://fhir.invalid/fhir/R4/Observation', 'doc']), 'the document itself is looked for, whatever else the form searches by');
  assert.equal(logged.length, 1);
  const { operation, success, errorMessage, formId, sessionId, ehrId, patientId } = logged[0];
  assert.deepEqual({ operation, success, errorMessage, formId, sessionId, ehrId, patientId },
    { operation: 'verify-arrival', success: true, errorMessage: undefined, formId: 'form-1', sessionId: 'session-1', ehrId: 'ehr-1', patientId: 'p-1' });
});

test('a document that does not arrive, or only in its old version, is missing', async () => {
  for (const answer of [bundle(), bundle(observation('1'))]) {
    const { asked, logged } = await send([answer]);
    assert.equal(asked.length, 4);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].success, false);
    assert.equal(logged[0].statusCode, 200);
    assert.match(logged[0].errorMessage, /nach 30 Sekunden noch nicht in FHIR/);
  }
});

test('a FHIR server that does not answer leaves the question open', async () => {
  const { logged, failure } = await send([new Error('connect ECONNREFUSED')]);
  assert.match(failure.message, /ECONNREFUSED/);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].success, false);
  assert.equal(logged[0].statusCode, undefined);
});

test('nobody is asked for a form that does not want it, for the data of a person, or without a FHIR address', async () => {
  const before = process.env.FHIR_CDR_URL;
  delete process.env.FHIR_CDR_URL;
  try {
    for (const options of [{ extensions: {} }, { extensions: { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'Patient' } } }, { fhirBaseUrl: '' }]) assert.deepEqual(await send([bundle()], options), { asked: [], logged: [], failure: undefined });
  } finally { if (before !== undefined) process.env.FHIR_CDR_URL = before; }
});

test('the answers belong to the form, not to one version of it', async () => {
  const at = new Date('2026-12-25T10:00:00Z');
  const row = (id, extra) => ({ id, createdAt: at, resourceType: 'Observation', ehrId: 'ehr-1', success: false, statusCode: 200, ...extra });
  let asked;
  await withMocks([
    [prisma.form, 'findUnique', async ({ where: { id } }) => (id === 'draft' ? { parent_id: 'line' } : null)],
    [prisma.form, 'findMany', async ({ where }) => { assert.deepEqual(where, { OR: [{ id: 'line' }, { parent_id: 'line' }] }); return [{ id: 'line' }, { id: 'draft' }]; }],
    [prisma.integrationCallLog, 'findMany', async ({ where, take }) => { asked = { ...where, take }; return [row('a', { success: true }), row('b'), row('c', { statusCode: null, ehrId: null })]; }],
  ], async () => {
    assert.deepEqual(await listFhirArrivals('draft'), [
      { id: 'a', at: at.toISOString(), resourceType: 'Observation', ehrId: 'ehr-1', state: 'arrived' },
      { id: 'b', at: at.toISOString(), resourceType: 'Observation', ehrId: 'ehr-1', state: 'missing' },
      { id: 'c', at: at.toISOString(), resourceType: 'Observation', state: 'failed' },
    ]);
    await assert.rejects(listFhirArrivals('unknown'), { status: 404 });
  });
  assert.deepEqual(asked, { operation: 'verify-arrival', formId: { in: ['line', 'draft'] }, take: 10 });
});
