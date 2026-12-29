const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');

const PLUGIN = 'org.example.look';
const FORGED = { patientId: 'P2', ehrId: 'ehr-2', encounterId: 'e-2', sessionId: 's2', patient: { lastName: 'Erfunden' }, status: 'draft' };
const PATIENTS = [
  { id: 'i1', patientId: 'P1', patientNamespace: 'clinic-a', firstName: 'Anna', lastName: 'Eins', birthDate: null, gender: 'female', ehrId: 'ehr-1', createdAt: new Date(), origin: 'native' },
  { id: 'i2', patientId: 'P2', patientNamespace: 'clinic-a', firstName: 'Berta', lastName: 'Zwei', birthDate: '1970-01-01', gender: 'female', ehrId: 'ehr-2', createdAt: new Date(), origin: 'native' },
  { id: 'i3', patientId: 'P3', patientNamespace: 'clinic-a', firstName: 'Cora', lastName: 'Drei', birthDate: null, gender: null, ehrId: 'ehr-3', createdAt: new Date(), origin: 'native' },
  { id: 'i4', patientId: 'P3', patientNamespace: 'clinic-b', firstName: 'Dora', lastName: 'Vier', birthDate: null, gender: null, ehrId: 'ehr-4', createdAt: new Date(), origin: 'native' },
];

/** A server with one form per session; the session s1 belongs to test-user, s2 to a colleague. */
async function connector(t, rights = ['form.execute', 'patient.read']) {
  const auth = installTestAuth();
  auth.asUser(rights);
  const seen = [];
  await pluginRegistry.register({
    manifest: { id: PLUGIN, version: '1.0.0', apiVersion: '1.0', name: 'Look', extensionPoints: ['scripting'] },
    activate(context) {
      context.registerScriptingOperation({ key: 'look', operationId: 'up', label: 'Look up', permissions: [], inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
        (action) => { seen.push(action); return { data: { ok: true } }; });
    },
  });
  const sessions = {
    s1: { id: 's1', formId: 'f1', patientId: 'P1', patientNamespace: 'clinic-a', userId: 'test-user', mode: 'edit', status: 'in_progress' },
    s2: { id: 's2', formId: 'f1', patientId: 'P2', patientNamespace: 'clinic-a', userId: 'someone-else', mode: 'edit', status: 'in_progress' },
    s3: { id: 's3', formId: 'f1', patientId: 'P3', patientNamespace: null, userId: 'test-user', mode: 'edit', status: 'in_progress' },
  };
  const form = (id, allowedOperations) => ({ id, version: '1', name: id, canonical_json: {
    name: id, version: '1', schemaVersion: '1.0', revision: 0, sourceTemplates: [], bindings: {}, locales: {}, layout: { type: 'form', children: [] },
    extensions: { 'formbuilder.scripting': { allowedOperations, operations: [] } },
  } });
  const forms = { f1: form('f1', ['patient.get', `${PLUGIN}.up`]), bare: form('bare', []) };
  const stubs = [
    [prisma.formSession, 'findUnique', async ({ where }) => sessions[where.id] || null],
    [prisma.form, 'findUnique', async ({ where }) => forms[where.id] || null],
    [prisma.patient, 'findFirst', async ({ where }) => PATIENTS.find((patient) => where.OR.some((item) => patient.id === item.id || patient.ehrId === item.ehrId)) || null],
    [prisma.patient, 'findUnique', async ({ where }) => PATIENTS.find((patient) => patient.patientId === where.patientNamespace_patientId.patientId) || null],
    [prisma.patient, 'findMany', async ({ where }) => PATIENTS.filter((patient) => patient.patientId === where.patientId)],
  ].map(([model, name, stub]) => { const original = model[name]; model[name] = stub; return () => { model[name] = original; }; });
  const server = await startTestServer();
  t.after(async () => { stubs.forEach((restore) => restore()); pluginRegistry.unregister(PLUGIN); auth.restore(); await server.close(); });
  const call = async (operation, body = {}, formId = 'f1') => {
    const response = await fetch(`${server.baseUrl}/api/script-connectors/forms/${formId}/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, input: {}, ...body }),
    });
    return { status: response.status, ...(await response.json()) };
  };
  return { call, seen, sessions };
}

test('a script call is about the stored session, whatever else the browser says', async (t) => {
  const { call, seen } = await connector(t);
  // The form in the address allows nothing. What counts is the form of the session.
  const result = await call(`${PLUGIN}.up`, { sessionId: 's1', context: FORGED, ...FORGED, sessionId: 's1' }, 'bare');
  assert.equal(result.status, 200, result.error);
  const [action] = seen;
  assert.deepEqual([action.sessionId, action.patientId, action.formId, action.userId], ['s1', 'P1', 'f1', 'test-user']);
  assert.deepEqual([action.metadata.ehrId, action.metadata.status, action.metadata.mode], ['ehr-1', 'in_progress', 'edit']);
  assert.doesNotMatch(JSON.stringify(action), /P2|ehr-2|e-2|Erfunden/);
});

test('without a session there is no patient, not even a claimed one', async (t) => {
  const { call, seen } = await connector(t);
  assert.equal((await call(`${PLUGIN}.up`, { context: FORGED, patientId: 'P2', ehrId: 'ehr-2' })).status, 200);
  assert.deepEqual([seen[0].sessionId, seen[0].patientId, seen[0].metadata.ehrId], [undefined, undefined, undefined]);
  const patient = await call('patient.get', { context: FORGED });
  assert.deepEqual([patient.status, patient.code, patient.result], [409, 'SCRIPT_CONNECTOR_SESSION_REQUIRED', undefined]);
});

test('the session of a colleague cannot be used, and a missing one is no preview', async (t) => {
  const { call, seen } = await connector(t);
  for (const operation of ['patient.get', `${PLUGIN}.up`]) {
    assert.deepEqual([(await call(operation, { sessionId: 's2' })).status, (await call(operation, { sessionId: 'gone' })).status], [403, 404], operation);
  }
  assert.equal(seen.length, 0);
});

test('patient.get gives the patient of the form and takes no id from the script', async (t) => {
  const { call } = await connector(t);
  const own = await call('patient.get', { sessionId: 's1' });
  assert.deepEqual(own.result, { id: 'i1', patientId: 'P1', patientNamespace: 'clinic-a', firstName: 'Anna', lastName: 'Eins', gender: 'female', ehrId: 'ehr-1' });
  const other = await call('patient.get', { sessionId: 's1', input: { id: 'P2' } });
  assert.deepEqual([other.status, other.code, other.result], [400, 'SCRIPT_CONNECTOR_INPUT_INVALID', undefined]);
});

test('patient.get needs the right to read patients', async (t) => {
  const { call } = await connector(t, ['form.execute']);
  const result = await call('patient.get', { sessionId: 's1' });
  assert.deepEqual([result.status, result.result], [403, undefined]);
});

test('a number that two patients have never picks one of them', async (t) => {
  const { call, seen } = await connector(t);
  for (const operation of ['patient.get', `${PLUGIN}.up`]) {
    const result = await call(operation, { sessionId: 's3' });
    assert.equal(result.status, 409, operation);
    assert.doesNotMatch(JSON.stringify(result), /P3|Cora|Dora|ehr-/);
  }
  assert.equal(seen.length, 0);
});
