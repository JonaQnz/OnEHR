const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

// Runs the real provider against the disposable EHRbase of
// docker-compose.ehrbase-test.yml - never point it at a shared CDR.
const baseUrl = (process.env.EHRBASE_TEST_URL || 'http://localhost:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const auth = {
  username: process.env.EHRBASE_TEST_USER || 'ehrbase-user',
  password: process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword',
};
const connection = require('../../dist/services/ehrbaseConnectionPlugins');
connection.getEhrbaseRequestConfig = async () => ({
  ehrbaseUrl: baseUrl, auth, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
});
const { EhrbaseDataProvider } = require('../../dist/services/ehrbaseDataProvider');
const { fileCompositionIntoFolder } = require('../../dist/services/ehrDirectoryService');
const { buildCanonicalComposition } = require('openehr-engine');

const TEMPLATE = 'vg_Diagnosis.v1.1.1';
const ROOT = 'vg_diagnosis.v1.1.1';
const START = '2024-03-01T10:00:00+01:00';
const provider = new EhrbaseDataProvider({ config: { ehrbaseUrl: baseUrl, ehrbaseUser: auth.username, ehrbasePass: auth.password, authMode: 'basic' } });
let tree;

async function request(method, path, body, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`,
      Accept: 'application/json', 'Content-Type': 'application/json', Prefer: 'return=representation', ...headers,
    },
    ...(body ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, etag: response.headers.get('etag')?.replace(/"/g, '') };
}

function form(fields) {
  const paths = {
    name: '/content[openEHR-EHR-EVALUATION.problem_diagnosis.v1 and name/value=\'primary diagnosis\']/data[at0001]/items[at0002]/value',
    comment: '/content[openEHR-EHR-EVALUATION.problem_diagnosis.v1 and name/value=\'primary diagnosis\']/data[at0001]/items[at0069]/value',
  };
  const ids = { name: 'problem_diagnosis_name', comment: 'comment' };
  return {
    id: `form-${fields.join('-')}`, version: '1.0.0',
    definition: {
      id: 'form', name: 'Diagnose', version: '1.0.0', locales: {},
      sourceTemplates: [{ alias: ROOT, id: TEMPLATE, version: '1.1.1', type: 'openEhrWebTemplate' }],
      layout: { type: 'form', children: [] },
      bindings: Object.fromEntries(fields.map((field) => [field, {
        openehr: { path: paths[field], flatPath: `${ROOT}/primary_diagnosis/${ids[field]}`, rmType: 'DV_TEXT' },
      }])),
    },
  };
}

async function newEhr() {
  const { data } = await request('POST', '/ehr');
  return data.ehr_id.value;
}

async function store(ehrId, content) {
  const created = await request('POST', `/ehr/${ehrId}/composition?templateId=${TEMPLATE}&format=FLAT`, {
    'ctx/language': 'de', 'ctx/territory': 'DE', 'ctx/composer_name': 'Test', 'ctx/time': START,
    ...Object.fromEntries(Object.entries(content).map(([key, value]) => [`${ROOT}/primary_diagnosis/${key}`, value])),
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.etag;
}

async function documents(ehrId) {
  const { data } = await request('POST', '/query/aql', {
    q: 'SELECT c/uid/value FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr_id', query_parameters: { ehr_id: ehrId },
  });
  return data.rows.map(([uid]) => uid).sort();
}

const context = (ehrId, mode = 'edit') => ({ ehrId, patientId: 'test', userId: 'test-user', mode });
const operation = (operationIndex, values, precedingVersionUid) => ({
  operationIndex, correlationId: `op-${operationIndex}`,
  data: buildCanonicalComposition(form(['name', 'comment']).definition, values, tree, { composerName: 'test-user' }),
  ...(precedingVersionUid ? { precedingVersionUid } : {}),
  desiredChangeType: precedingVersionUid ? 'modification' : 'creation',
});

test.before(async () => {
  const opt = readFileSync(join(__dirname, '../../../../packages/openehr-engine/tests/fixtures/vg_Diagnosis.v1.1.1.opt.xml'), 'utf8');
  const uploaded = await request('POST', '/definition/template/adl1.4', opt, { 'Content-Type': 'application/xml', Accept: 'application/xml' });
  assert.ok([201, 409].includes(uploaded.status), `template upload: ${uploaded.status}`);
  const { data } = await request('GET', `/definition/template/adl1.4/${TEMPLATE}`, undefined, { Accept: 'application/openehr.wt+json' });
  tree = (data.webTemplate || data).tree;
});

test('one contribution creates a document and changes another one', async () => {
  const ehrId = await newEhr();
  const existing = await store(ehrId, { problem_diagnosis_name: 'Hypertonie' });
  const saved = await provider.commitContribution({
    context: context(ehrId),
    operations: [operation(0, { name: 'Aufnahme: Pneumonie' }), operation(1, { name: 'Arterielle Hypertonie' }, existing)],
  });
  const uids = saved.versions.map((version) => version.versionUid);
  assert.match(uids[0], /::1$/);
  assert.equal(uids[1], existing.replace(/::1$/, '::2'));
  assert.deepEqual(await documents(ehrId), [...uids].sort());
});

test('a stale base version rejects the complete contribution, including the new document', async () => {
  const ehrId = await newEhr();
  const stale = await store(ehrId, { problem_diagnosis_name: 'Hypertonie' });
  const current = (await provider.submit({ context: context(ehrId), form: form(['name']), reference: stale, values: { name: 'Von jemand anderem geändert' } })).reference;
  await assert.rejects(provider.commitContribution({
    context: context(ehrId),
    operations: [operation(0, { name: 'Aufnahme: Pneumonie' }), operation(1, { name: 'Veraltet' }, stale)],
  }), { code: 'CONTRIBUTION_VERSION_CONFLICT', status: 409 });
  assert.deepEqual(await documents(ehrId), [current]);
});

test('a document with content outside the form is locked for editing and stays untouched', async () => {
  const ehrId = await newEhr();
  const uid = await store(ehrId, {
    'problem_diagnosis_name|code': 'E11.9', 'problem_diagnosis_name|value': 'Diabetes mellitus Typ 2', 'problem_diagnosis_name|terminology': 'icd-10-gm',
    comment: 'Kontrolle in 3 Monaten',
  });
  const plain = { context: context(ehrId), form: form(['name', 'comment']), reference: uid };
  await assert.rejects(provider.load(plain), { code: 'COMPOSITION_NOT_PRESERVABLE' });
  await assert.rejects(provider.submit({ ...plain, values: { name: 'Diabetes' } }), { code: 'COMPOSITION_NOT_PRESERVABLE' });
  assert.equal((await provider.load({ ...plain, context: context(ehrId, 'view') })).values.name, 'Diabetes mellitus Typ 2');
  assert.deepEqual(await documents(ehrId), [uid]);
});

test('an edit keeps the documented time of the original', async () => {
  const ehrId = await newEhr();
  const uid = await store(ehrId, { problem_diagnosis_name: 'Hypertonie' });
  const input = { context: context(ehrId), form: form(['name']) };
  const loaded = await provider.load({ ...input, reference: uid });
  const saved = await provider.submit({ ...input, reference: loaded.reference, values: { name: 'Arterielle Hypertonie' } });
  const { data } = await request('GET', `/ehr/${ehrId}/composition/${encodeURIComponent(saved.reference)}?format=FLAT`);
  assert.equal(data[`${ROOT}/primary_diagnosis/problem_diagnosis_name`], 'Arterielle Hypertonie');
  assert.equal(Date.parse(data[`${ROOT}/context/start_time`]), Date.parse(START));
});

test('filing a document into a folder twice leaves one entry', async () => {
  const ehrId = await newEhr();
  const uid = await store(ehrId, { problem_diagnosis_name: 'Hypertonie' });
  await fileCompositionIntoFolder(ehrId, 'Diagnosen/2024', uid);
  await fileCompositionIntoFolder(ehrId, 'Diagnosen/2024', uid);
  const { data } = await request('GET', `/ehr/${ehrId}/directory`);
  assert.deepEqual(data.folders[0].folders[0].items.map((item) => item.id.value), [uid.split('::')[0]]);
});
