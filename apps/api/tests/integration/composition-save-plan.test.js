const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

// The complete grouped save - sessions, save plan, Contribution - on a real
// database and a real EHRbase. Both must be disposable, so the database is
// never taken from the app's own DATABASE_URL.
const databaseUrl = process.env.FORMS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : 'FORMS_TEST_DATABASE_URL is not set';
if (databaseUrl) process.env.DATABASE_URL = databaseUrl;
const baseUrl = (process.env.EHRBASE_TEST_URL || 'http://localhost:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const auth = {
  username: process.env.EHRBASE_TEST_USER || 'ehrbase-user',
  password: process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword',
};
const actor = { userId: 'save-plan-test', authMode: 'local' };
const TEMPLATE = 'vg_Diagnosis.v1.1.1';
const ROOT = 'vg_diagnosis.v1.1.1';
let services;

async function cdr(method, path, body, headers = {}) {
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
  return { status: response.status, data, uid: response.headers.get('etag')?.replace(/"/g, '') };
}

test.before(async () => {
  if (skip) return;
  require('../../dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({
    ehrbaseUrl: baseUrl, auth, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  services = {
    prisma: require('../../dist/db/prisma').default,
    forms: require('../../dist/services/formSessionService'),
    compositions: require('../../dist/services/compositionSessionService'),
    transactions: require('../../dist/services/clinicalTransactionService'),
  };
  const opt = readFileSync(join(__dirname, '../../../../packages/openehr-engine/tests/fixtures/vg_Diagnosis.v1.1.1.opt.xml'), 'utf8');
  await cdr('POST', '/definition/template/adl1.4', opt, { 'Content-Type': 'application/xml', Accept: 'application/xml' });
});
test.after(() => services?.prisma.$disconnect());

const field = (id, at, flat) => ({
  type: 'input-text', id, name: id, label: id,
  binding: {
    path: `/content[openEHR-EHR-EVALUATION.problem_diagnosis.v1 and name/value='primary diagnosis']/data[at0001]/items[${at}]/value`,
    flatPath: `${ROOT}/primary_diagnosis/${flat}`, rmType: 'DV_TEXT', templateAlias: ROOT,
  },
});

/** A patient with two stored diagnoses and a form with five sections. */
async function scenario(mode, blocks) {
  const { prisma, compositions } = services;
  const ehrId = (await cdr('POST', '/ehr')).data.ehr_id.value;
  const patientId = `P-${ehrId}`;
  await prisma.patient.create({ data: { patientId, patientNamespace: 'default', ehrId, firstName: 'Test', lastName: 'Test' } });
  const add = (name, json) => prisma.form.create({ data: { parent_id: `${name}-${ehrId}`, name, version: '1.0.0', status: 'published', canonical_json: {
    name, version: '1.0.0', schemaVersion: '1.0', revision: 1, sourceTemplates: [], layout: { type: 'form', children: [] }, bindings: {}, locales: {}, settings: {}, extensions: {}, ...json,
  } } });
  const section = await add('Diagnose', {
    sourceTemplates: [{ alias: ROOT, id: TEMPLATE, version: '1.1.1', type: 'openEhrWebTemplate' }],
    layout: { type: 'form', children: [{ ...field('name', 'at0002', 'problem_diagnosis_name'), required: true }, field('comment', 'at0069', 'comment')] },
  });
  const host = await add('Aufnahme', { extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{ id: 'p', title: 'p', blocks: blocks.map((block) => ({ type: 'form', formId: section.id, ...block })) }] } } });
  const store = async (name) => (await cdr('POST', `/ehr/${ehrId}/composition?templateId=${TEMPLATE}&format=FLAT`, {
    'ctx/language': 'de', 'ctx/territory': 'DE', 'ctx/composer_name': 'Test', 'ctx/time': '2024-03-01T10:00:00+01:00',
    [`${ROOT}/primary_diagnosis/problem_diagnosis_name`]: name,
  })).uid;
  const parent = await compositions.startCompositionSession({ compositionFormId: host.id, patientId, patientNamespace: 'default', mode }, actor);
  const open = async (blockId, reference) => {
    let session = await services.forms.createFormSession({
      formId: section.id, patientId, patientNamespace: 'default', mode, forceNew: true,
      ...(reference ? { providerReference: reference } : {}), compositionContext: { compositionSessionId: parent.id, blockId },
    }, actor);
    if (reference) session = (await services.forms.loadFormSessionFromProvider(session.id, 'ehrbase', actor)).session;
    await compositions.attachCompositionChild(parent.id, blockId, session.id, actor);
    return session;
  };
  const edit = async (id, values) => {
    const current = await services.forms.getFormSession(id, actor);
    return services.forms.patchFormSession(id, { values: { ...current.values, ...values }, expectedRevision: current.revision }, actor);
  };
  const save = async () => services.transactions.commitClinicalTransaction((await services.transactions.prepareClinicalTransaction(parent.id, actor)).id, actor);
  const versions = async () => {
    const { data } = await cdr('POST', '/query/aql', { q: 'SELECT c/uid/value FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr_id', query_parameters: { ehr_id: ehrId } });
    return data.rows.map(([uid]) => Number(uid.split('::').pop())).sort();
  };
  const contributions = async () => (await prisma.clinicalTransaction.findMany({ where: { compositionSessionId: parent.id } })).filter((row) => row.contributionUid).length;
  // Opens a section the way the browser does, following its own data behaviour.
  const launch = (block, extra = {}) => {
    const { mode: started, load, onMultiple } = require('core').sectionBehavior(block, mode);
    return require('../../dist/services/formLaunchService').launchForm({
      formId: section.id, patient: { id: patientId, namespace: 'default' }, mode: started, load, onMultiple, forceNew: true, ...extra,
      compositionContext: { compositionSessionId: parent.id, blockId: block.id },
    }, actor);
  };
  const attach = (blockId, id) => compositions.attachCompositionChild(parent.id, blockId, id, actor);
  // Somebody else saves a new version.
  const change = (uid, name) => cdr('PUT', `/ehr/${ehrId}/composition/${uid.split('::')[0]}?templateId=${TEMPLATE}&format=FLAT`, {
    'ctx/language': 'de', 'ctx/territory': 'DE', 'ctx/composer_name': 'Andere Person', [`${ROOT}/primary_diagnosis/problem_diagnosis_name`]: name,
  }, { 'If-Match': uid });
  return { ehrId, patientId, launch, attach, change, parent, store, open, edit, save, versions, contributions, status: () => compositions.getCompositionSession(parent.id, actor), section };
}

test('only the changed diagnosis becomes a new version; finalizing again saves nothing', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }, { id: 'two' }, { id: 'extra', optional: true }]);
  const first = await run.open('one', await run.store('Hypertonie'));
  const second = await run.open('two', await run.store('Diabetes mellitus'));
  await run.edit(first.id, { name: 'Arterielle Hypertonie' });
  // Changed and reverted, with an emptied field the document never had.
  await run.edit(second.id, { name: 'Diabetes', comment: 'x' });
  await run.edit(second.id, { name: 'Diabetes mellitus', comment: '' });

  const saved = await run.save();
  assert.equal(saved.status, 'committed');
  assert.deepEqual(saved.operations.map((op) => [op.blockId, op.type]), [['one', 'modification']]);
  assert.deepEqual(saved.skipped.map((item) => [item.blockId, item.state]), [['two', 'unchanged'], ['extra', 'empty']]);
  assert.deepEqual(await run.versions(), [1, 2]);
  assert.equal((await run.status()).status, 'submitted');

  // The unchanged diagnosis stays editable and reopens the form.
  await run.edit(second.id, { name: 'Diabetes mellitus Typ 2' });
  assert.equal((await run.status()).status, 'in_progress');
  assert.deepEqual((await run.save()).operations.map((op) => op.blockId), ['two']);
  assert.deepEqual(await run.versions(), [2, 2]);
});

test('an entirely unchanged form succeeds without a Contribution', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }]);
  await run.open('one', await run.store('Hypertonie'));
  const saved = await run.save();
  assert.equal(saved.status, 'committed');
  assert.deepEqual(saved.operations, []);
  assert.equal(await run.contributions(), 0);
  assert.deepEqual(await run.versions(), [1]);
});

test('a new form saves the filled section only', { skip }, async () => {
  const run = await scenario('create', [{ id: 'main' }, { id: 'empty', optional: true }, { id: 'unopened', optional: true }]);
  const main = await run.open('main');
  await run.open('empty');
  await run.edit(main.id, { name: 'Pneumonie' });
  assert.deepEqual((await run.save()).operations.map((op) => [op.blockId, op.type]), [['main', 'create']]);
  assert.deepEqual(await run.versions(), [1]);
});

test('a document changed elsewhere or emptied stops the save and names its section', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }, { id: 'two' }]);
  const uid = await run.store('Hypertonie');
  const first = await run.open('one', uid);
  const second = await run.open('two', await run.store('Diabetes mellitus'));
  await run.edit(first.id, { name: 'Arterielle Hypertonie' });
  await run.edit(second.id, { name: 'Diabetes mellitus Typ 2' });
  const other = await cdr('PUT', `/ehr/${run.ehrId}/composition/${uid.split('::')[0]}?templateId=${TEMPLATE}&format=FLAT`, {
    'ctx/language': 'de', 'ctx/territory': 'DE', 'ctx/composer_name': 'Andere Person', [`${ROOT}/primary_diagnosis/problem_diagnosis_name`]: 'Bluthochdruck',
  }, { 'If-Match': uid });
  assert.ok([200, 204].includes(other.status), JSON.stringify(other.data));
  await assert.rejects(run.save(), (error) => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.details.messages.map((item) => item.path), ['one']);
    return true;
  });
  assert.deepEqual(await run.versions(), [1, 2]);

  await run.edit(second.id, { name: '' });
  await run.edit(first.id, { name: 'Hypertonie' });
  await assert.rejects(run.save(), (error) => {
    assert.equal(error.status, 422);
    assert.deepEqual(error.details.messages.map((item) => item.path), ['two']);
    return /zurückziehen/.test(error.details.messages[0].message);
  });
  assert.deepEqual(await run.versions(), [1, 2]);
});

test('several documents are offered; the chosen one is edited, an outdated reference opens the current version', { skip }, async () => {
  const block = { id: 'one', mode: 'edit' };
  const run = await scenario('create', [block]);
  const first = await run.store('Hypertonie');
  const second = await run.store('Diabetes mellitus');
  await assert.rejects(run.launch(block), (error) => {
    assert.equal(error.status, 409);
    const { code, candidates } = error.details;
    assert.equal(code, 'COMPOSITION_AMBIGUOUS');
    assert.deepEqual(candidates.map((item) => item.reference).sort(), [first, second].sort());
    assert.match(candidates.map((item) => item.summary).join(), /Hypertonie/);
    assert.ok(candidates.every((item) => item.time && item.author === 'Test'));
    return true;
  });
  await run.change(first, 'Bluthochdruck');
  const { session } = await run.launch(block, { providerReference: first });
  assert.equal(session.values.name, 'Bluthochdruck');
  assert.match(session.providerReference, /::2$/);
  await run.attach('one', session.id);
  await run.edit(session.id, { name: 'Arterielle Hypertonie' });
  // The form creates, the section edits: a new version, no new document.
  assert.deepEqual((await run.save()).operations.map((op) => op.type), ['modification']);
  assert.deepEqual(await run.versions(), [1, 3]);
});

test('a reference to another patient or another template is refused', { skip }, async () => {
  const block = { id: 'one', mode: 'edit' };
  const run = await scenario('create', [block]);
  const stranger = await scenario('create', [block]);
  const uid = await stranger.store('Fremde Diagnose');
  await assert.rejects(run.launch(block, { providerReference: uid }), (error) => {
    assert.equal(error.status, 404);
    assert.doesNotMatch(JSON.stringify([error.message, error.details]), /Fremde Diagnose/);
    return true;
  });
  await services.prisma.form.update({ where: { id: run.section.id }, data: { canonical_json: {
    ...run.section.canonical_json, sourceTemplates: [{ ...run.section.canonical_json.sourceTemplates[0], id: 'other.v1' }],
  } } });
  await assert.rejects(run.launch(block, { providerReference: await run.store('Hypertonie') }), (error) => {
    assert.ok([400, 409].includes(error.status), `${error.status} ${error.message}`);
    return true;
  });
});

test('a conflict is settled on top of the current version, another change has to be seen first', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }]);
  const uid = await run.store('Hypertonie');
  const opened = await run.open('one', uid);
  const mine = await run.edit(opened.id, { name: 'Arterielle Hypertonie' });
  const second = (await run.change(uid, 'Bluthochdruck')).uid;
  await assert.rejects(run.save(), (error) => error.status === 409);

  const { forms } = services;
  const current = await forms.getCurrentDocument(opened.id, 'ehrbase', actor);
  assert.equal(current.reference, second);
  assert.equal(current.values.name, 'Bluthochdruck');
  assert.equal(current.baseValues.name, 'Hypertonie');
  assert.equal(current.author, 'Andere Person');

  // The refused save already moved the revision on; the browser reads it first.
  const { revision } = await forms.getFormSession(opened.id, actor);
  const decide = (reference) => forms.rebaseFormSession(opened.id, 'ehrbase', actor, { reference, values: mine.values, expectedRevision: revision });
  const third = (await run.change(second, 'Hoher Blutdruck')).uid;
  await assert.rejects(decide(second), (error) => error.details?.code === 'COMPOSITION_VERSION_CONFLICT');
  assert.equal((await forms.getFormSession(opened.id, actor)).values.name, 'Arterielle Hypertonie');

  assert.equal((await decide(third)).providerReference, third);
  assert.deepEqual((await run.save()).operations.map((op) => op.type), ['modification']);
  assert.deepEqual(await run.versions(), [4]);
});

test('a read-only section shows data and stays out of the save, a missing document may leave a section empty', { skip }, async () => {
  const blocks = [{ id: 'main', mode: 'create' }, { id: 'shown', mode: 'view' }, { id: 'later', mode: 'edit', whenMissing: 'none' }];
  const run = await scenario('create', blocks);
  const missing = (await run.launch(blocks[2])).session;
  await run.attach('later', missing.id);
  assert.equal(missing.providerReference, undefined);
  await run.store('Hypertonie');
  const shown = (await run.launch(blocks[1])).session;
  await run.attach('shown', shown.id);
  assert.equal(shown.values.name, 'Hypertonie');
  await assert.rejects(run.edit(shown.id, { name: 'x' }), (error) => error.status >= 400 && error.status < 500);
  const main = (await run.launch(blocks[0])).session;
  await run.attach('main', main.id);
  await run.edit(main.id, { name: 'Pneumonie' });

  // Attaching a session of another kind would bypass what the designer set.
  await assert.rejects(run.attach('shown', main.id), (error) => error.status >= 400 && error.status < 500);
  await assert.rejects(services.forms.createFormSession({
    formId: run.section.id, patientId: run.patientId, patientNamespace: 'default', mode: 'edit', forceNew: true,
    compositionContext: { compositionSessionId: run.parent.id, blockId: 'shown' },
  }, actor), (error) => error.status >= 400 && error.status < 500);

  const saved = await run.save();
  assert.deepEqual(saved.operations.map((op) => [op.blockId, op.type]), [['main', 'create']]);
  assert.deepEqual(await run.versions(), [1, 1]);
  assert.equal((await run.status()).status, 'submitted');
});
