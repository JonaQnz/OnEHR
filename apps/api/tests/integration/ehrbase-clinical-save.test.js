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

const TEMPLATE = 'test_Diagnosis.v1.1.1';
const ROOT = 'test_diagnosis.v1.1.1';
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

function form(fields, { layout = true } = {}) {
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
      layout: { type: 'form', children: layout ? fields.map((field) => ({ id: field, type: 'input-text', label: field })) : [] },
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
  const opt = readFileSync(join(__dirname, '../../../../packages/openehr-engine/tests/fixtures/test_Diagnosis.v1.1.1.opt.xml'), 'utf8');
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
  assert.equal((await canonicalOf(ehrId, uids[1])).content[0].data.items[0].value.value, 'Arterielle Hypertonie');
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
  // Nor can the outdated version be withdrawn.
  await assert.rejects(provider.withdraw({ context: context(ehrId), reference: stale }), { code: 'COMPOSITION_VERSION_CONFLICT', status: 409 });
  assert.deepEqual(await documents(ehrId), [current]);
});

const diagnosis = (name) => `/content[openEHR-EHR-EVALUATION.problem_diagnosis.v1 and name/value='${name}']/data[at0001]/items`;
const bound = (id, type, path, rmType, extra = {}) => ({ id, type, label: id, binding: { path, rmType }, ...extra });
const richForm = (children) => {
  const base = form([]);
  return { ...base, id: 'rich', definition: { ...base.definition, layout: { type: 'form', children } } };
};
const nameField = bound('name', 'input-text', `${diagnosis('primary diagnosis')}[at0002]/value`, 'DV_TEXT');
const commentField = bound('comment', 'input-text', `${diagnosis('primary diagnosis')}[at0069]/value`, 'DV_TEXT');
const canonicalOf = async (ehrId, uid) => (await request('GET', `/ehr/${ehrId}/composition/${encodeURIComponent(uid)}`)).data;

/** A document as another system may have written it. */
async function storeForeign(ehrId) {
  const uid = await store(ehrId, {
    'problem_diagnosis_name|code': 'E11.9', 'problem_diagnosis_name|value': 'Diabetes mellitus Typ 2', 'problem_diagnosis_name|terminology': 'icd-10-gm',
    comment: 'Kontrolle in 3 Monaten', 'body_site:0': 'Pankreas', 'body_site:1': 'Fuß links',
    'problem_diagnosis_qualifier/comment': 'Nur im anderen System',
  });
  const original = await canonicalOf(ehrId, uid);
  original.context.health_care_facility = { _type: 'PARTY_IDENTIFIED', name: 'Andere Klinik' };
  original.context.other_context = {
    _type: 'ITEM_TREE', name: { _type: 'DV_TEXT', value: 'Tree' }, archetype_node_id: 'at0001',
    items: [{
      _type: 'CLUSTER', name: { _type: 'DV_TEXT', value: 'Case identification' }, archetype_node_id: 'openEHR-EHR-CLUSTER.case_identification.v0',
      archetype_details: { _type: 'ARCHETYPED', archetype_id: { _type: 'ARCHETYPE_ID', value: 'openEHR-EHR-CLUSTER.case_identification.v0' }, rm_version: '1.0.4' },
      items: [{ _type: 'ELEMENT', name: { _type: 'DV_TEXT', value: 'Case identifier' }, archetype_node_id: 'at0001', value: { _type: 'DV_TEXT', value: 'FALL-1' } }],
    }],
  };
  const primary = original.content[0];
  primary.links = [{ _type: 'LINK', meaning: { _type: 'DV_TEXT', value: 'follow up' }, type: { _type: 'DV_TEXT', value: 'problem' }, target: { _type: 'DV_EHR_URI', value: 'ehr://quelle' } }];
  const element = primary.data.items.find((item) => item.archetype_node_id === 'at0069');
  element.value.mappings = [{ _type: 'TERM_MAPPING', match: '=', target: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: 'extern' }, code_string: 'K-1' } }];
  for (const [index, text] of ['Hypertonie', 'Adipositas'].entries()) {
    const secondary = JSON.parse(JSON.stringify(primary));
    delete secondary.links;
    secondary.name.value = 'secondary diagnosis';
    secondary.data.items = [
      { ...secondary.data.items.find((item) => item.archetype_node_id === 'at0002'), value: { _type: 'DV_TEXT', value: text } },
      { _type: 'ELEMENT', name: { _type: 'DV_TEXT', value: 'Clinical description' }, archetype_node_id: 'at0009', value: { _type: 'DV_TEXT', value: `Detail ${index}` } },
    ];
    original.content.push(secondary);
  }
  const updated = await request('PUT', `/ehr/${ehrId}/composition/${uid.split('::')[0]}`, original, { 'If-Match': uid });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  return updated.etag;
}
const withoutVersion = ({ uid, composer, ...content }) => content;

test('an edit changes only its own fields in a document of another system', async () => {
  const ehrId = await newEhr();
  const uid = await storeForeign(ehrId);
  const before = await canonicalOf(ehrId, uid);
  const onset = bound('onset', 'input-datetime', `${diagnosis('primary diagnosis')}[at0077]/value`, 'DV_DATE_TIME');
  const caseField = bound('case', 'input-text', '/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case_identification.v0]/items[at0001]/value', 'DV_TEXT');
  const rich = richForm([nameField, onset, caseField]);
  const loaded = await provider.load({ context: context(ehrId), form: rich, reference: uid });
  assert.deepEqual(loaded.values, { name: 'Diabetes mellitus Typ 2', case: 'FALL-1' });

  // Nothing changed: the next version says exactly the same.
  const same = await provider.submit({ context: context(ehrId), form: rich, reference: uid, values: loaded.values });
  assert.deepEqual(withoutVersion(await canonicalOf(ehrId, same.reference)), withoutVersion(before));

  const saved = await provider.submit({ context: context(ehrId), form: rich, reference: same.reference, values: { ...loaded.values, onset: '2020-05-01T08:00:00+02:00', case: 'FALL-2' } });
  const after = await canonicalOf(ehrId, saved.reference);
  const expected = JSON.parse(JSON.stringify(before));
  expected.context.other_context.items[0].items[0].value.value = 'FALL-2';
  const added = after.content[0].data.items.find((item) => item.archetype_node_id === 'at0077');
  assert.equal(added.value.value, '2020-05-01T08:00:00+02:00');
  after.content[0].data.items.splice(after.content[0].data.items.indexOf(added), 1);
  assert.deepEqual(withoutVersion(after), withoutVersion(expected));

  // The same through a draft and a grouped save.
  const draft = await provider.draft({ context: context(ehrId), form: rich, reference: saved.reference, values: loaded.values });
  assert.deepEqual(withoutVersion(await canonicalOf(ehrId, draft.reference)), withoutVersion(before));
  const grouped = await provider.commitContribution({ context: context(ehrId), operations: [{
    operationIndex: 0, precedingVersionUid: draft.reference, desiredChangeType: 'modification',
    data: await provider.buildEdit(context(ehrId), rich, draft.reference, { ...loaded.values, case: 'FALL-3' }),
  }] });
  expected.context.other_context.items[0].items[0].value.value = 'FALL-3';
  assert.deepEqual(withoutVersion(await canonicalOf(ehrId, grouped.versions[0].versionUid)), withoutVersion(expected));
});

test('a change that would drop something the form does not show is refused and named', async () => {
  const ehrId = await newEhr();
  const uid = await storeForeign(ehrId);
  const input = { context: context(ehrId), form: richForm([nameField, commentField]), reference: uid };
  const { values } = await provider.load(input);
  // The name carries an ICD code, the comment an external mapping.
  for (const change of [{ name: 'Diabetes' }, { comment: 'Kontrolle in 6 Monaten' }]) {
    for (const save of ['submit', 'draft']) {
      await assert.rejects(provider[save]({ ...input, values: { ...values, ...change } }), (error) => {
        assert.equal(error.code, 'COMPOSITION_NOT_PRESERVABLE');
        assert.match(error.message, change.name ? /Problem\/Diagnosis name/ : /Comment/);
        return true;
      });
    }
  }
  assert.deepEqual(await documents(ehrId), [uid]);
  // Removing the comment removes what belongs to it, that is what was asked for.
  const saved = await provider.submit({ ...input, values: { name: values.name } });
  const after = await canonicalOf(ehrId, saved.reference);
  assert.deepEqual(after.content[0].data.items.map((item) => item.archetype_node_id).includes('at0069'), false);
  assert.equal(after.content[0].data.items[0].value.defining_code.code_string, 'E11.9');
});

test('repeated entries keep what belongs to them, ambiguous changes are refused', async () => {
  const ehrId = await newEhr();
  let uid = await storeForeign(ehrId);
  const secondary = richForm([{
    id: 'others', type: 'container', repeatable: true, children: [
      bound('other', 'input-text', `${diagnosis('secondary diagnosis')}[at0002]/value`, 'DV_TEXT'),
      bound('note', 'input-text', `${diagnosis('secondary diagnosis')}[at0069]/value`, 'DV_TEXT'),
    ],
  }]);
  const input = { context: context(ehrId), form: secondary };
  const { values } = await provider.load({ ...input, reference: uid });
  assert.deepEqual(values, { others: [{ other: 'Hypertonie' }, { other: 'Adipositas' }] });
  const [first, second] = values.others;
  const refused = [[second], [second, first], [second, { other: 'Neu' }], [first, { other: 'Neu' }]];
  for (const others of refused) {
    await assert.rejects(provider.submit({ ...input, reference: uid, values: { others } }), { code: 'COMPOSITION_NOT_PRESERVABLE' }, JSON.stringify(others));
  }
  const saved = await provider.submit({ ...input, reference: uid, values: { others: [first, { ...second, note: 'Ernährungsberatung' }, { other: 'Gicht' }] } });
  const after = await canonicalOf(ehrId, saved.reference);
  const summary = after.content.map((entry) => [entry.name.value, ...entry.data.items.map((item) => item.value?.value ?? '…')]);
  assert.deepEqual(summary.slice(1), [
    ['secondary diagnosis', 'Hypertonie', 'Detail 0'],
    ['secondary diagnosis', 'Adipositas', 'Detail 1', 'Ernährungsberatung'],
    ['secondary diagnosis', 'Gicht'],
  ]);
  assert.equal(after.content[0].links.length, 1);
});

test('an edit keeps the documented time of the original', async () => {
  const ehrId = await newEhr();
  const uid = await store(ehrId, { problem_diagnosis_name: 'Hypertonie' });
  // Without a layout the canonical builder knows no fields: written as FLAT.
  const input = { context: context(ehrId), form: form(['name'], { layout: false }) };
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
