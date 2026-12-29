const assert = require('node:assert/strict');
const test = require('node:test');
const { installFakePlatform, until, TEMPLATE_ID, path } = require('./support/fakePlatform');
const { cancelMappingProbe, getMappingProbe, startMappingProbe, tidyUpMappingProbe } = require('../dist/services/mappingProbeService');

const finished = (platform, index = 0) => until(() => platform.runs[index]?.finishedAt);
const refusedWith = (code) => (error) => error.status === 409 && error.details.code === code;

test('a run writes for the invented patient only, compares, and leaves nothing behind', async (t) => {
  const platform = installFakePlatform(t);
  const started = await startMappingProbe(TEMPLATE_ID, 'anna');
  assert.equal(started.status, 'running');
  await finished(platform);
  const [run] = platform.runs;
  assert.equal(run.status, 'finished');
  assert.equal(run.activeAddress, null);
  assert.deepEqual([run.remaining, run.leftInFhir, platform.documents.size], [0, 0, 0]);
  const outcomes = Object.fromEntries(run.results.map(({ flatPath, outcome, targets }) => [flatPath, [outcome, ...targets.map((target) => target.path)]]));
  assert.deepEqual(outcomes[path('title')], ['arrives', 'code.text']);
  assert.deepEqual(outcomes[path('status')], ['arrives', 'clinicalStatus.coding.code']);
  assert.deepEqual(outcomes[path('comment')], ['lost']);
  assert.equal(run.sample.resource.resourceType, 'Condition');

  assert.deepEqual(platform.patients.map(({ name }) => name[0]), [{ family: 'Mapping-Test', given: ['onEHR'] }]);
  assert.ok(platform.written.length > 1);
  assert.ok(platform.written.every(({ ehr }) => ehr === 'ehr-1'), 'no other record is touched');
  assert.deepEqual(platform.events.map(({ action, resourceId, actorUserId }) => [action, resourceId, actorUserId]),
    [['mapping_probe.started', TEMPLATE_ID, 'anna'], ['mapping_probe.finished', TEMPLATE_ID, 'anna']]);

  await startMappingProbe(TEMPLATE_ID);
  await finished(platform, 1);
  assert.equal(platform.patients.length, 1, 'the next run uses the same patient');
});

test('nothing is written unless the connection is marked as a test system', async (t) => {
  const platform = installFakePlatform(t, { connection: { systemPurpose: undefined } });
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('no-test-system'));
  platform.system.systemPurpose = 'production';
  await assert.rejects(startMappingProbe(TEMPLATE_ID), (error) => refusedWith('no-test-system')(error) && /Echtbetrieb/.test(error.message));
  platform.system.systemPurpose = 'test';
  await assert.rejects(startMappingProbe('other.v1'), refusedWith('no-mapping'));
  platform.system.fhirBaseUrl = undefined;
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('no-fhir-address'));
  assert.deepEqual([platform.written.length, platform.patients.length, platform.runs.length], [0, 0, 0]);
});

test('a document that exists once per patient is not tested', async (t) => {
  installFakePlatform(t, { connection: { id: 'person' }, mappings: [{ id: 'm', name: 'Person', active: true, source: { protocol: 'FHIR', type: 'Patient' }, target: { protocol: 'openEHR', type: 'persistentComposition' }, templateId: TEMPLATE_ID, conditions: [] }] });
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('one-per-patient'));
});

test('a run ends at once when the connection changes meanwhile, and still tidies up', async (t) => {
  const platform = installFakePlatform(t, { save: (_document, count) => { if (count === 1) platform.system.systemPurpose = 'production'; } });
  await startMappingProbe(TEMPLATE_ID);
  await finished(platform);
  assert.equal(platform.runs[0].status, 'failed');
  assert.match(platform.runs[0].message, /während des Probelaufs geändert/);
  assert.ok(platform.written.length <= 5, 'only what was already on its way');
  assert.equal(platform.documents.size, 0);
});

test('someone can stop a run', async (t) => {
  const platform = installFakePlatform(t, { converts: () => false });
  const { id } = await startMappingProbe(TEMPLATE_ID);
  await until(() => platform.written.length);
  assert.equal((await cancelMappingProbe(id)).status, 'cancelled');
  await finished(platform);
  assert.deepEqual([platform.runs[0].status, platform.written.length, platform.documents.size], ['cancelled', 1, 0]);
});

test('one run at a time, and one whose server died does not block the next', async (t) => {
  const platform = installFakePlatform(t, { converts: () => false });
  const { id } = await startMappingProbe(TEMPLATE_ID);
  await until(() => platform.written.length);
  await assert.rejects(startMappingProbe(TEMPLATE_ID), refusedWith('probe-running'));
  await assert.rejects(tidyUpMappingProbe(id), refusedWith('probe-running'));

  platform.runs[0].updatedAt = new Date(Date.now() - 10 * 60_000);
  const closed = await getMappingProbe(id);
  assert.deepEqual([closed.status, Boolean(closed.finishedAt)], ['failed', true]);
  assert.match(closed.message, /unterbrochen/);
  await until(() => platform.runs[0].step === 'done');
});

test('what an interrupted run left behind can be deleted later, and only that', async (t) => {
  const platform = installFakePlatform(t);
  platform.documents.set('mine', { ehr: 'ehr-9', document: { 'ctx/composer_name': 'onEHR Probelauf lost-run T1' } });
  platform.documents.set('typed-in-by-someone', { ehr: 'ehr-9', document: { 'ctx/composer_name': 'Anna' } });
  platform.runs.push({ id: 'lost-run', address: platform.system.url, activeAddress: null, ehrId: 'ehr-9', templateId: TEMPLATE_ID, resourceType: 'Condition', status: 'failed', step: 'all', progress: {}, remaining: 1, leftInFhir: null, startedAt: new Date(), finishedAt: new Date() });
  assert.equal((await tidyUpMappingProbe('lost-run')).remaining, 0);
  assert.deepEqual([...platform.documents.keys()], ['typed-in-by-someone']);
});

test('nothing is deleted once the connection no longer counts as a test system', async (t) => {
  const platform = installFakePlatform(t);
  platform.documents.set('mine', { ehr: 'ehr-9', document: { 'ctx/composer_name': 'onEHR Probelauf lost-run T1' } });
  platform.runs.push({ id: 'lost-run', address: platform.system.url, activeAddress: null, ehrId: 'ehr-9', templateId: TEMPLATE_ID, resourceType: 'Condition', status: 'failed', step: 'all', progress: {}, remaining: 1, leftInFhir: null, startedAt: new Date(), finishedAt: new Date() });
  for (const [purpose, reason] of [['production', /Echtbetrieb/], [undefined, /Art des Systems/]]) {
    platform.system.systemPurpose = purpose;
    await assert.rejects(tidyUpMappingProbe('lost-run'), (error) => refusedWith('no-test-system')(error) && reason.test(error.message));
  }
  assert.deepEqual([platform.documents.size, platform.runs[0].remaining], [1, 1], 'they stay, and the run still says so');
  platform.system.systemPurpose = 'test';
  assert.equal((await tidyUpMappingProbe('lost-run')).remaining, 0);
  assert.equal(platform.documents.size, 0);
});

test('EHRbase says why it refuses the documents, and other errors stay on the server', async (t) => {
  const platform = installFakePlatform(t, { save: () => [422, { message: 'Title is too long' }] });
  await startMappingProbe(TEMPLATE_ID);
  await finished(platform);
  assert.deepEqual([platform.runs[0].status, platform.runs[0].message], ['failed', 'EHRbase hat das Testdokument nicht angenommen: Title is too long']);

  const broken = installFakePlatform(t, { save: () => [401, { message: 'token abc' }] });
  await startMappingProbe(TEMPLATE_ID);
  await finished(broken);
  assert.equal(broken.runs[0].message, 'EHRbase hat mit HTTP 401 geantwortet.');
});
