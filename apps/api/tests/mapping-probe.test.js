const assert = require('node:assert/strict');
const test = require('node:test');
const { installFakeHip, until, TEMPLATE_ID, path } = require('./support/fakeHip');
const { cancelMappingProbe, getMappingProbe, startMappingProbe, tidyUpMappingProbe } = require('../dist/services/mappingProbeService');

const finished = (hip, index = 0) => until(() => hip.runs[index]?.finishedAt);
const refusedWith = (code) => (error) => error.status === 409 && error.details.code === code;

test('a run writes for the invented patient only, compares, and leaves nothing behind', async (t) => {
  const hip = installFakeHip(t);
  const started = await startMappingProbe(TEMPLATE_ID, 'anna');
  assert.equal(started.status, 'running');
  await finished(hip);
  const [run] = hip.runs;
  assert.equal(run.status, 'finished');
  assert.equal(run.activeAddress, null);
  assert.deepEqual([run.remaining, run.leftInFhir, hip.documents.size], [0, 0, 0]);
  const outcomes = Object.fromEntries(run.results.map(({ flatPath, outcome, targets }) => [flatPath, [outcome, ...targets.map((target) => target.path)]]));
  assert.deepEqual(outcomes[path('title')], ['arrives', 'code.text']);
  assert.deepEqual(outcomes[path('status')], ['arrives', 'clinicalStatus.coding.code']);
  assert.deepEqual(outcomes[path('comment')], ['lost']);
  assert.equal(run.sample.resource.resourceType, 'Condition');

  assert.deepEqual(hip.patients.map(({ name }) => name[0]), [{ family: 'Mapping-Test', given: ['onEHR'] }]);
  assert.ok(hip.written.length > 1);
  assert.ok(hip.written.every(({ ehr }) => ehr === 'ehr-1'), 'no other record is touched');
  assert.deepEqual(hip.events.map(({ action, resourceId, actorUserId }) => [action, resourceId, actorUserId]),
    [['mapping_probe.started', TEMPLATE_ID, 'anna'], ['mapping_probe.finished', TEMPLATE_ID, 'anna']]);

  await startMappingProbe(TEMPLATE_ID);
  await finished(hip, 1);
  assert.equal(hip.patients.length, 1, 'the next run uses the same patient');
});

test('nothing is written unless the connection is marked as a test system', async (t) => {
  const hip = installFakeHip(t, { connection: { systemPurpose: undefined } });
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('no-test-system'));
  hip.system.systemPurpose = 'production';
  await assert.rejects(startMappingProbe(TEMPLATE_ID), (error) => refusedWith('no-test-system')(error) && /Echtbetrieb/.test(error.message));
  hip.system.systemPurpose = 'test';
  await assert.rejects(startMappingProbe('other.v1'), refusedWith('no-mapping'));
  hip.system.fhirBaseUrl = undefined;
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('no-fhir-address'));
  assert.deepEqual([hip.written.length, hip.patients.length, hip.runs.length], [0, 0, 0]);
});

test('a document that exists once per patient is not tested', async (t) => {
  installFakeHip(t, { connection: { id: 'person' }, mappings: [{ id: 'm', name: 'Person', active: true, source: { protocol: 'FHIR', type: 'Patient' }, target: { protocol: 'openEHR', type: 'persistentComposition' }, templateId: TEMPLATE_ID, conditions: [] }] });
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('one-per-patient'));
});

test('a run ends at once when the connection changes meanwhile, and still tidies up', async (t) => {
  const hip = installFakeHip(t, { save: (_document, count) => { if (count === 1) hip.system.systemPurpose = 'production'; } });
  await startMappingProbe(TEMPLATE_ID);
  await finished(hip);
  assert.equal(hip.runs[0].status, 'failed');
  assert.match(hip.runs[0].message, /während des Probelaufs geändert/);
  assert.ok(hip.written.length <= 5, 'only what was already on its way');
  assert.equal(hip.documents.size, 0);
});

test('someone can stop a run', async (t) => {
  const hip = installFakeHip(t, { converts: () => false });
  const { id } = await startMappingProbe(TEMPLATE_ID);
  await until(() => hip.written.length);
  assert.equal((await cancelMappingProbe(id)).status, 'cancelled');
  await finished(hip);
  assert.deepEqual([hip.runs[0].status, hip.written.length, hip.documents.size], ['cancelled', 1, 0]);
});

test('one run at a time, and one whose server died does not block the next', async (t) => {
  const hip = installFakeHip(t, { converts: () => false });
  const { id } = await startMappingProbe(TEMPLATE_ID);
  await until(() => hip.written.length);
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('probe-running'));
  await assert.rejects(tidyUpMappingProbe(id), refusedWith('probe-running'));

  hip.runs[0].updatedAt = new Date(Date.now() - 10 * 60_000);
  const closed = await getMappingProbe(id);
  assert.deepEqual([closed.status, Boolean(closed.finishedAt)], ['failed', true]);
  assert.match(closed.message, /unterbrochen/);
  await until(() => hip.runs[0].step === 'done');
});

test('what an interrupted run left behind can be deleted later, and only that', async (t) => {
  const hip = installFakeHip(t);
  hip.documents.set('mine', { ehr: 'ehr-9', document: { 'ctx/composer_name': 'onEHR Probelauf lost-run T1' } });
  hip.documents.set('typed-in-by-someone', { ehr: 'ehr-9', document: { 'ctx/composer_name': 'Anna' } });
  hip.runs.push({ id: 'lost-run', address: hip.system.url, activeAddress: null, ehrId: 'ehr-9', templateId: TEMPLATE_ID, resourceType: 'Condition', status: 'failed', step: 'all', progress: {}, remaining: 1, leftInFhir: null, startedAt: new Date(), finishedAt: new Date() });
  assert.equal((await tidyUpMappingProbe('lost-run')).remaining, 0);
  assert.deepEqual([...hip.documents.keys()], ['typed-in-by-someone']);
});

test('EHRbase says why it refuses the documents, and other errors stay on the server', async (t) => {
  const hip = installFakeHip(t, { save: () => [422, { message: 'Title is too long' }] });
  await startMappingProbe(TEMPLATE_ID);
  await finished(hip);
  assert.deepEqual([hip.runs[0].status, hip.runs[0].message], ['failed', 'EHRbase hat das Testdokument nicht angenommen: Title is too long']);

  const broken = installFakeHip(t, { save: () => [401, { message: 'token abc' }] });
  await startMappingProbe(TEMPLATE_ID);
  await finished(broken);
  assert.equal(broken.runs[0].message, 'EHRbase hat mit HTTP 401 geantwortet.');
});
