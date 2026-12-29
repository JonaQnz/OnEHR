const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { installFakePlatform, replace, until, TEMPLATE_ID, path } = require('./support/fakePlatform');
const { getMappingTemplate } = require('../dist/services/mappingPageService');
const { startMappingProbe } = require('../dist/services/mappingProbeService');
const { testMappingValues } = require('../dist/services/mappingTestService');

const failsWith = (status, code) => (error) => error.status === status && error.details.code === code;
const values = { [path('title')]: { value: 'Asthma' }, [path('status')]: { value: 'at2' } };

test('a chosen value is saved for the invented patient, read in FHIR and deleted again', async (t) => {
  const platform = installFakePlatform(t);
  const result = await testMappingValues(TEMPLATE_ID, values, 'anna');
  assert.deepEqual([result.resource.code.text, result.resource.clinicalStatus.coding[0].code, result.left], ['Asthma', 'inactive', false]);
  assert.deepEqual(result.values, values, 'nothing else is filled in');
  assert.deepEqual(platform.written.map(({ ehr }) => ehr), ['ehr-1']);
  assert.deepEqual(platform.patients.map(({ name }) => name[0].family), ['Mapping-Test']);
  assert.match(platform.written[0].document['ctx/composer_name'], /^onEHR Testwert /);
  assert.equal(platform.documents.size, 0);
  assert.deepEqual(platform.events.map(({ action, resourceId, actorUserId }) => [action, resourceId, actorUserId]), [['mapping_test.finished', TEMPLATE_ID, 'anna']]);
});

test('what the template demands is filled in and named', async (t) => {
  installFakePlatform(t);
  const result = await testMappingValues(TEMPLATE_ID, { [path('comment')]: { value: 'Nur ein Kommentar' }, [path('title')]: { value: '' } });
  assert.deepEqual(Object.keys(result.values).sort(), [path('comment'), path('title')]);
  assert.match(result.values[path('title')].value, /^Testwert /);
});

test('a text can be sent with a code, attached or as a coded text', async (t) => {
  const platform = installFakePlatform(t);
  const code = { value: 'Asthma', code: 'J45.9', terminology: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm' };
  await testMappingValues(TEMPLATE_ID, { [path('title')]: code });
  const coded = await testMappingValues(TEMPLATE_ID, { [path('title')]: { ...code, coded: true } });
  const [attached, whole] = platform.written.map(({ document }) => document);
  assert.deepEqual([attached[path('title')], attached[`${path('title')}/_mapping:0/target|code`]], ['Asthma', 'J45.9']);
  assert.deepEqual([whole[path('title')], whole[`${path('title')}|code`], whole[`${path('title')}|value`]], [undefined, 'J45.9', 'Asthma']);
  assert.deepEqual(coded.values[path('title')], { ...code, coded: true });
});

test('the rules of a test run hold for a single test, too', async (t) => {
  const platform = installFakePlatform(t, { connection: { systemPurpose: 'production' } });
  await assert.rejects(testMappingValues(TEMPLATE_ID, values), failsWith(409, 'no-test-system'));
  platform.system.systemPurpose = 'test';
  await assert.rejects(testMappingValues('other.v1', values), failsWith(409, 'no-mapping'));
  assert.deepEqual([platform.written.length, platform.patients.length], [0, 0]);

  platform.runs.push({ id: 'run', activeAddress: platform.system.url, address: platform.system.url, templateId: 'x', status: 'running', startedAt: new Date(), updatedAt: new Date() });
  await assert.rejects(testMappingValues(TEMPLATE_ID, values), failsWith(409, 'probe-running'));
  assert.equal(platform.written.length, 0);
});

test('a value that does not fit is explained, and nothing stays behind', async (t) => {
  const platform = installFakePlatform(t, { save: (document) => (document[path('title')] === 'zu lang' ? [422, { message: 'Title is too long' }] : undefined) });
  await assert.rejects(testMappingValues(TEMPLATE_ID, { [path('title')]: { value: 'zu lang' } }), (error) => failsWith(422, 'refused')(error) && error.message === 'Title is too long');
  await assert.rejects(testMappingValues(TEMPLATE_ID, { [path('status')]: { value: 'at9' } }), (error) => failsWith(400, 'wrong-value')(error) && error.details.messages[0].path === path('status'));
  await assert.rejects(testMappingValues(TEMPLATE_ID, { [path('since/date_time_value')]: { value: 'gestern' } }), failsWith(400, 'wrong-value'));
  await assert.rejects(testMappingValues(TEMPLATE_ID, { 'ehr/ehr_id': { value: 'x' } }), failsWith(400, 'wrong-value'));
  assert.deepEqual([platform.written.length, platform.documents.size], [0, 0]);
});

test('a document that never turns up in FHIR is deleted as well', async (t) => {
  const platform = installFakePlatform(t, { converts: () => false });
  const result = await testMappingValues(TEMPLATE_ID, values, undefined, 300);
  assert.deepEqual([result.resource, result.left, platform.written.length, platform.documents.size], [undefined, false, 1, 0]);
});

test('what an interrupted test left behind goes with the next one, and only that', async (t) => {
  // The address is new, so this server has not looked there yet.
  const platform = installFakePlatform(t, { connection: { url: 'https://left.invalid' } });
  await testMappingValues(TEMPLATE_ID, values);
  const remove = require('axios').delete;
  t.mock.method(require('axios'), 'delete', async () => { throw new Error('offline'); });
  assert.equal((await testMappingValues(TEMPLATE_ID, values)).left, true);
  t.mock.method(require('axios'), 'delete', remove);
  const author = (minutes) => `onEHR Testwert ${(Date.now() - minutes * 60_000).toString(36)}-abc`;
  platform.documents.set('old', { ehr: 'ehr-1', document: { 'ctx/composer_name': author(10) } });
  platform.documents.set('typed-in-by-someone', { ehr: 'ehr-1', document: { 'ctx/composer_name': 'Anna' } });
  await testMappingValues(TEMPLATE_ID, values);
  assert.deepEqual([...platform.documents.keys()], ['doc-2', 'typed-in-by-someone'], 'the fresh one could still be in use');
  platform.documents.get('doc-2').document['ctx/composer_name'] = author(4);
  await testMappingValues(TEMPLATE_ID, values);
  assert.deepEqual([...platform.documents.keys()], ['typed-in-by-someone']);
});

test('the page starts with the values of the last run, or with invented ones', async (t) => {
  const platform = installFakePlatform(t);
  replace(t, prisma.mappingTargetPlan, { findMany: async () => [] });
  const before = await getMappingTemplate(TEMPLATE_ID);
  assert.match(before.test.values[path('title')].value, /^Testwert /);
  assert.equal(before.test.values[path('status')].value, 'at1');
  assert.equal(platform.written.length, 0, 'opening the page writes nothing');

  await startMappingProbe(TEMPLATE_ID);
  await until(() => platform.runs[0]?.finishedAt);
  platform.runs[0].sample.document[path('title')] = 'Aus dem Probelauf';
  platform.runs[0].sample.document['ctx/time'] = '2006-01-02T12:00:00Z';
  assert.equal((await getMappingTemplate(TEMPLATE_ID)).test.values[path('title')].value, 'Aus dem Probelauf');
  await testMappingValues(TEMPLATE_ID, values);
  assert.equal(platform.written.at(-1).document['ctx/time'], '2006-01-02T12:00:00Z', 'the moment of the document is no change');

  platform.system.systemPurpose = 'production';
  assert.equal((await getMappingTemplate(TEMPLATE_ID)).test, undefined);
});
