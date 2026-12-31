const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const patients = require('../../dist/services/patientService');
const index = require('../../dist/services/formInstanceIndexService');
const states = require('../../dist/services/documentStateService');
const aql = require('../../dist/services/aqlFunctionService');

test('the filled-in forms of a patient need the right to read the record', async (t) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  t.mock.method(patients, 'getPatient', async (id) => ({ known: { id, ehrId: 'ehr-1' }, bare: { id, ehrId: null } })[id] ?? null);
  const list = t.mock.method(index, 'listFormInstances', async () => ({ instances: [{ id: 'i1', author: { name: 'X' } }], current: false, unreadable: 1 }));
  const get = async (id) => { const response = await fetch(`${server.baseUrl}/api/patients/${id}/form-instances`); return [response.status, response.ok ? await response.json() : undefined]; };

  auth.asAnonymous();
  assert.equal((await get('known'))[0], 401);
  auth.asUser(['form.execute', 'composition.read']);
  assert.equal((await get('known'))[0], 403);
  assert.equal(list.mock.callCount(), 0);

  auth.asUser(['patient.read']);
  assert.deepEqual(await get('known'), [200, { instances: [{ id: 'i1', author: { name: 'X' }, own: false }], current: false, unreadable: 1 }]);
  assert.deepEqual(list.mock.calls[0].arguments, ['ehr-1']);
  for (const id of ['bare', 'unknown']) assert.deepEqual(await get(id), [200, { instances: [], current: true, unreadable: 0 }]);
  assert.equal(list.mock.callCount(), 1);
});

test('the documents of a record leave out the ones that only describe a filled-in form', async (t) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  auth.asUser(['patient.read']);
  t.mock.method(patients, 'getPatient', async (id) => ({ id, ehrId: 'ehr-1' }));
  const query = t.mock.method(aql, 'executeAqlQuery', async () => []);
  assert.equal((await fetch(`${server.baseUrl}/api/patients/p1/compositions`)).status, 200);
  assert.match(query.mock.calls[0].arguments[0], /WHERE c\/archetype_node_id != 'openEHR-EHR-COMPOSITION\.form_instance\.v0' ORDER BY .* LIMIT 50$/);
});

test('the forms of the person who is signed in are marked, by the name and issuer they have everywhere', async (t) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  t.mock.method(patients, 'getPatient', async (id) => ({ id, ehrId: 'ehr-1' }));
  const [subject, issuer, userId] = ['m.weber', 'forms:local', 'row-1'];
  auth.asUser(['patient.read'], { subject, issuer, userId });
  const authors = [{ name: 'A', id: subject, issuer }, { name: 'A', id: subject, issuer: 'https://login.example' }, { name: 'A', id: userId, issuer: 'elsewhere' }, { name: subject }];
  t.mock.method(index, 'listFormInstances', async () => ({ instances: authors.map((author, id) => ({ id, author })), current: true, unreadable: 0 }));
  const { instances } = await (await fetch(`${server.baseUrl}/api/patients/p1/form-instances`)).json();
  assert.deepEqual(instances.map(({ own }) => own), [true, false, false, false]);
});

test('what became of the documents of a form is only told for a form of this record', async (t) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  t.mock.method(patients, 'getPatient', async (id) => ({ known: { id, patientId: 'P1', ehrId: 'ehr-1' }, bare: { id, ehrId: null } })[id] ?? null);
  const find = t.mock.method(index, 'findFormInstance', async (ehrId, id) => (id === 'i1' ? { parts: [{ document: { versionUid: 'd::s::1' } }, { outcome: 'left-out' }] } : undefined));
  const state = t.mock.method(states, 'documentStates', async (_context, uids) => new Map(uids.map((uid) => [uid, { state: 'newer', currentVersionUid: 'd::s::2' }])));
  const get = async (patient, form) => { const response = await fetch(`${server.baseUrl}/api/patients/${patient}/form-instances/${form}/documents`); return [response.status, response.ok ? await response.json() : undefined]; };

  auth.asUser(['form.execute']);
  assert.equal((await get('known', 'i1'))[0], 403);
  auth.asUser(['patient.read']);
  assert.deepEqual(await get('known', 'i1'), [200, { documents: [{ versionUid: 'd::s::1', state: 'newer', currentVersionUid: 'd::s::2' }] }]);
  assert.deepEqual([find.mock.calls[0].arguments, state.mock.calls[0].arguments[0].ehrId], [['ehr-1', 'i1'], 'ehr-1']);
  for (const [patient, form] of [['known', 'i2'], ['bare', 'i1'], ['unknown', 'i1']]) assert.equal((await get(patient, form))[0], 404);
  assert.equal(state.mock.callCount(), 1);
});
