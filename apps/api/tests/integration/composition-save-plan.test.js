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
const storedForms = require('../support/storedForms');
const TEMPLATE = 'test_Diagnosis.v1.1.1';
const ROOT = 'test_diagnosis.v1.1.1';
const ALL = { create: true, open: true, edit: true };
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
  const opt = readFileSync(join(__dirname, '../../../../packages/openehr-engine/tests/fixtures/test_Diagnosis.v1.1.1.opt.xml'), 'utf8');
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
  // The same template in another role, so the stored diagnosis and the one of this case stay two documents.
  const admission = await add('Aufnahmediagnose', {
    sourceTemplates: [{ alias: ROOT, id: TEMPLATE, version: '1.1.1', type: 'openEhrWebTemplate' }],
    layout: { type: 'form', children: [{ ...field('diagnosis', 'at0002', 'problem_diagnosis_name'), required: true }, field('role', 'at0069', 'comment')] },
  });
  for (const block of blocks.filter((item) => item.actions)) {
    if (block.actions.take) block.actions.take = { formId: admission.id, ...block.actions.take };
    const query = await prisma.aqlFunction.create({ data: { packageName: 'test', name: `diagnosen-${block.id}-${ehrId}`, query: 'SELECT c/uid/value AS uid FROM EHR e CONTAINS COMPOSITION c' } });
    const widget = await prisma.dataWidget.create({ data: { name: 'Diagnosen', aqlFunctionId: query.id, configuration: { display: 'table', valueColumn: 'uid', actions: { formId: section.id, referenceColumn: 'uid', ...block.actions } } } });
    Object.assign(block, { type: 'data', title: 'Diagnosen', display: 'list', widgetId: widget.id, formId: undefined, actions: undefined });
  }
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
  const storedIn = (ehr) => storedForms(async (q, query_parameters) => (await cdr('POST', '/query/aql', { q, query_parameters })).data.rows, ehr);
  const { versions, forms } = storedIn(ehrId);
  /** What the form's own document says about its sections. */
  const parts = async () => (await forms())[parent.id]?.parts.map((part) => [part.blockId, part.outcome, part.document?.versionUid]);
  const save = async () => {
    const saved = await services.transactions.commitClinicalTransaction((await services.transactions.prepareClinicalTransaction(parent.id, actor)).id, actor);
    if (saved.instanceVersionUid) {
      // Whatever was saved, the form names exactly these versions, and each of them is there.
      const { ehrId: ehr } = await compositions.getCompositionSession(parent.id, actor);
      const form = (await storedIn(ehr).forms())[parent.id];
      assert.equal(form.versionUid, saved.instanceVersionUid);
      const named = form.parts.flatMap((part) => part.document?.versionUid ?? []);
      for (const operation of saved.operations) assert.ok(named.includes(operation.resultVersionUid), operation.blockId);
      for (const uid of named) assert.equal((await cdr('GET', `/ehr/${ehr}/composition/${uid}`)).status, 200, uid);
    } else assert.deepEqual(saved.operations, []);
    return saved;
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
  // What the browser does for a widget action: launch, then add the document to the form.
  const act = async (blockId, action, reference) => {
    const { session } = await require('../../dist/services/formLaunchService').launchForm({
      formId: section.id, patient: { id: patientId, namespace: 'default' }, mode: action, load: action === 'create' ? 'never' : 'provider', forceNew: true, ...(reference ? { providerReference: reference } : {}),
      compositionContext: { compositionSessionId: parent.id, blockId },
    }, actor);
    if (action !== 'view') await compositions.attachCompositionChild(parent.id, blockId, session.id, actor, { asNewInstance: true });
    return session;
  };
  // What the browser does for "Übernehmen": the server reads the document and applies the mapping.
  const take = async (blockId, reference, extra = {}) => {
    const { session } = await require('../../dist/services/formLaunchService').launchForm({
      formId: admission.id, patient: { id: patientId, namespace: 'default' }, mode: 'create', load: 'never', forceNew: true, takeFrom: reference,
      compositionContext: { compositionSessionId: parent.id, blockId }, ...extra,
    }, actor);
    await compositions.attachCompositionChild(parent.id, blockId, session.id, actor, { asNewInstance: true });
    return session;
  };
  const read = async (uid) => (await cdr('GET', `/ehr/${ehrId}/composition/${uid}`)).data;
  // Somebody else saves a new version.
  const change = (uid, name) => cdr('PUT', `/ehr/${ehrId}/composition/${uid.split('::')[0]}?templateId=${TEMPLATE}&format=FLAT`, {
    'ctx/language': 'de', 'ctx/territory': 'DE', 'ctx/composer_name': 'Andere Person', [`${ROOT}/primary_diagnosis/problem_diagnosis_name`]: name,
  }, { 'If-Match': uid });
  return { ehrId, patientId, admission, take, read, act, launch, attach, change, parent, store, open, edit, save, versions, forms, parts, contributions, status: () => compositions.getCompositionSession(parent.id, actor), section, described: async () => ({ form: host, stored: (await forms())[parent.id] }) };
}

test('only the changed diagnosis becomes a new version, the form names both', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }, { id: 'two' }, { id: 'extra', optional: true }]);
  const [one, two] = [await run.store('Hypertonie'), await run.store('Diabetes mellitus')];
  const first = await run.open('one', one);
  const second = await run.open('two', two);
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
  const next = (uid) => uid.replace(/1$/, '2');
  assert.deepEqual(await run.parts(), [['one', 'changed', next(one)], ['two', 'unchanged', two], ['extra', 'left-out', undefined]]);

  // The unchanged diagnosis stays editable and reopens the form.
  await run.edit(second.id, { name: 'Diabetes mellitus Typ 2' });
  assert.equal((await run.status()).status, 'in_progress');
  assert.deepEqual((await run.save()).operations.map((op) => op.blockId), ['two']);
  assert.deepEqual(await run.versions(), [2, 2]);
  // A new version of the same form, not a second one.
  assert.deepEqual(await run.parts(), [['one', 'changed', next(one)], ['two', 'changed', next(two)], ['extra', 'left-out', undefined]]);
  assert.deepEqual(Object.values(await run.forms()).map((form) => form.version), [2]);
});

test('a form that only confirms what is stored is kept, but stores no clinical document', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'one' }, { id: 'extra', optional: true }]);
  const uid = await run.store('Hypertonie');
  await run.open('one', uid);
  const saved = await run.save();
  assert.equal(saved.status, 'committed');
  assert.deepEqual(saved.operations, []);
  assert.deepEqual(await run.versions(), [1]);
  assert.deepEqual(await run.parts(), [['one', 'unchanged', uid], ['extra', 'left-out', undefined]]);
  assert.equal(await run.contributions(), 1);

  // Finalizing again finds nothing new.
  const again = await run.save();
  assert.deepEqual([again.status, again.contributionUid], ['committed', undefined]);
  assert.equal(await run.contributions(), 1);
  assert.deepEqual(Object.values(await run.forms()).map((form) => form.version), [1]);
});

test('a form without any entry leaves nothing in EHRbase', { skip }, async () => {
  const run = await scenario('create', [{ id: 'one', optional: true }, { id: 'list', actions: ALL }]);
  await run.open('one');
  await run.act('list', 'edit', await run.store('Hypertonie')); // opened and left as it is
  assert.deepEqual((await run.save()).operations, []);
  assert.deepEqual(await run.forms(), {});
  assert.equal(await run.contributions(), 0);
});

test('the form is described so that another installation can find it, and says who filled it in', { skip }, async () => {
  const run = await scenario('create', [{ id: 'main' }]);
  await run.edit((await run.open('main')).id, { name: 'Pneumonie' });
  await run.save();
  const { form, stored } = await run.described();
  assert.deepEqual([stored.formId, stored.formVersion, stored.formName, stored.author.name], [form.parent_id, '1.0.0', 'Aufnahme', actor.userId]);
  assert.match(stored.checksum, /^v1:sha256:[0-9a-f]{64}$/);
  assert.equal(stored.parts[0].formId, run.section.parent_id);
  assert.equal(stored.parts[0].document.ehrId, run.ehrId);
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
  assert.deepEqual(await run.parts(), [['main', 'created', saved.operations[0].resultVersionUid], ['shown', 'displayed', shown.providerReference], ['later', 'left-out', undefined]]);
});

test('documents opened from a widget are saved together with the form', { skip }, async () => {
  const run = await scenario('create', [{ id: 'main' }, { id: 'list', actions: ALL }]);
  const stored = await run.store('Hypertonie');
  const untouched = await run.store('Diabetes mellitus');
  const main = await run.open('main');
  await run.edit(main.id, { name: 'Pneumonie' });
  const added = await run.act('list', 'create');
  await run.edit(added.id, { name: 'Asthma' });
  await run.act('list', 'create'); // never filled in
  const edited = await run.act('list', 'edit', stored);
  await run.edit(edited.id, { name: 'Arterielle Hypertonie' });
  await run.act('list', 'edit', untouched);

  const children = (await run.status()).children.filter((child) => child.blockId === 'list');
  assert.deepEqual(children.map((child) => [child.mode, child.formId, child.reference]), [
    ['create', run.section.id, undefined], ['create', run.section.id, undefined], ['edit', run.section.id, stored], ['edit', run.section.id, untouched],
  ]);
  const saved = await run.save();
  assert.equal(saved.status, 'committed');
  assert.deepEqual(saved.operations.map((op) => [op.blockId, op.type]).sort(), [['list', 'create'], ['list', 'modification'], ['main', 'create']]);
  assert.deepEqual(saved.skipped.map((item) => item.state).sort(), ['empty', 'unchanged']);
  assert.equal(await run.contributions(), 1);
  assert.deepEqual(await run.versions(), [1, 1, 1, 2]);
  assert.deepEqual((await run.parts()).map(([blockId, outcome]) => [blockId, outcome]), [
    ['main', 'created'], ['list', 'created'], ['list', 'left-out'], ['list', 'changed'], ['list', 'unchanged'],
  ]);
});

test('opening shows exactly the listed version and stores nothing; editing takes the current one', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'list', actions: ALL }]);
  const first = await run.store('Hypertonie');
  await run.change(first, 'Bluthochdruck');
  const shown = await run.act('list', 'view', first);
  assert.equal(shown.values.name, 'Hypertonie');
  assert.equal(shown.providerReference, first);
  assert.deepEqual((await run.status()).children, []);
  assert.deepEqual(await run.versions(), [2]);
  const edited = await run.act('list', 'edit', first);
  assert.equal(edited.values.name, 'Bluthochdruck');
  assert.match(edited.providerReference, /::2$/);
});

test('a document is edited once per form, whichever way it was opened', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'main' }, { id: 'list', actions: ALL }]);
  const inSection = await run.store('Hypertonie');
  const inWidget = await run.store('Diabetes mellitus');
  await run.open('main', inSection);
  const edited = await run.act('list', 'edit', inWidget);
  const taken = (error) => error.status === 409 && error.details.code === 'DOCUMENT_ALREADY_OPEN';
  await assert.rejects(run.act('list', 'edit', inSection), taken);
  await assert.rejects(run.act('list', 'edit', inWidget), taken);
  await assert.rejects(run.open('main', inWidget), taken);
  await run.act('list', 'view', inWidget); // looking is always possible
  await services.compositions.removeCompositionInstance(run.parent.id, 'list', edited.id, actor);
  await run.act('list', 'edit', inWidget);
});

test('a widget starts only what it offers', { skip }, async () => {
  const run = await scenario('edit', [{ id: 'open', actions: { open: true } }, { id: 'edit', actions: { edit: true } }]);
  const uid = await run.store('Hypertonie');
  for (const [block, action, reference] of [['open', 'edit', uid], ['open', 'create'], ['edit', 'view', uid], ['edit', 'create']]) {
    await assert.rejects(run.act(block, action, reference), (error) => error.status === 403, `${block}/${action}`);
  }
  await assert.rejects(run.act('edit', 'edit'), (error) => error.status === 422);
  const other = await scenario('edit', [{ id: 'main' }]);
  const foreign = await other.store('Fremd');
  await assert.rejects(run.act('edit', 'edit', foreign), (error) => [403, 404, 409, 422].includes(error.status));
  await assert.rejects(run.act('open', 'view', foreign), (error) => [403, 404, 409, 422].includes(error.status));

  const viewer = await scenario('view', [{ id: 'list', actions: ALL }]);
  const readable = await viewer.store('Hypertonie');
  assert.equal((await viewer.act('list', 'view', readable)).values.name, 'Hypertonie');
  await assert.rejects(viewer.act('list', 'edit', readable), (error) => error.status === 403);
  await assert.rejects(viewer.act('list', 'create'), (error) => error.status === 403);
});

const TAKE = { fields: [{ to: 'diagnosis', from: 'name' }, { to: 'role', value: 'Aufnahmediagnose' }] };
const linksOf = (composition) => (composition.links || []).map((link) => [link.type.value, link.target.value]);

test('a stored diagnosis is taken over with its origin; later changes to it leave the admission alone', { skip }, async () => {
  const run = await scenario('create', [{ id: 'list', actions: { ...ALL, take: TAKE } }]);
  const base = await run.store('Hypertonie');
  const taken = await run.take('list', base);
  assert.deepEqual(taken.values, { diagnosis: 'Hypertonie', role: 'Aufnahmediagnose' });
  assert.equal(taken.sourceReference, base);
  assert.equal(taken.providerReference, undefined);
  const [child] = (await run.status()).children;
  assert.deepEqual([child.mode, child.source, child.reference], ['create', base, undefined]);

  // Saved although nobody typed anything: taking over was the decision.
  const saved = await run.save();
  assert.deepEqual(saved.operations.map((op) => [op.blockId, op.type]), [['list', 'create']]);
  const admission = saved.operations[0].resultVersionUid;
  const link = [['taken over from', `ehr:/${run.ehrId}/compositions/${base}`]];
  const before = await run.read(admission);
  assert.deepEqual(linksOf(before), link);
  assert.match(JSON.stringify(before), /Hypertonie/);
  assert.deepEqual(await run.versions(), [1, 1]);

  const next = (await run.change(base, 'Sekundäre Hypertonie')).uid;
  assert.match(next, /::2$/);
  assert.deepEqual(await run.read(admission), before);
  assert.match(JSON.stringify(await run.read(base)), /"Hypertonie"/);

  // Correcting the admission later keeps its origin.
  const later = await scenario('edit', [{ id: 'list', actions: { edit: true } }]);
  await services.prisma.compositionSession.update({ where: { id: later.parent.id }, data: { patientId: run.patientId, ehrId: run.ehrId } });
  const { session } = await require('../../dist/services/formLaunchService').launchForm({
    formId: later.section.id, patient: { id: run.patientId, namespace: 'default' }, mode: 'edit', load: 'provider', forceNew: true, providerReference: admission,
    compositionContext: { compositionSessionId: later.parent.id, blockId: 'list' },
  }, actor);
  await services.compositions.attachCompositionChild(later.parent.id, 'list', session.id, actor, { asNewInstance: true });
  await later.edit(session.id, { name: 'Hypertensive Krise' });
  const corrected = (await later.save()).operations[0].resultVersionUid;
  assert.match(corrected, /::2$/);
  assert.deepEqual(linksOf(await run.read(corrected)), link);
});

test('a section submitted on its own stores the origin as well', { skip }, async () => {
  const run = await scenario('create', [{ id: 'list', actions: { take: TAKE } }]);
  const base = await run.store('Hypertonie');
  const taken = await run.take('list', base);
  const { session } = await services.forms.submitFormSessionToProvider(taken.id, 'ehrbase', actor);
  assert.deepEqual(linksOf(await run.read(session.providerReference)), [['taken over from', `ehr:/${run.ehrId}/compositions/${base}`]]);
});

test('taking over is refused twice, for outdated or foreign documents and without a complete mapping', { skip }, async () => {
  const run = await scenario('create', [
    { id: 'list', actions: { take: TAKE } }, { id: 'open', actions: { open: true } },
    { id: 'gap', actions: { take: { fields: [{ to: 'role', from: 'name' }] } } },
    { id: 'case', actions: { take: { fields: [{ to: 'diagnosis', from: 'name' }, { to: 'role', fromCase: true }] } } },
  ]);
  const base = await run.store('Hypertonie');
  const changed = await run.store('Diabetes mellitus');
  await run.change(changed, 'Diabetes mellitus Typ 2');
  const status = (code, detail) => (error) => { assert.equal(error.status, code, error.message); if (detail) assert.match(`${error.message} ${error.details?.code}`, detail); return true; };
  await assert.rejects(run.take('list', changed), status(409, /SOURCE_OUTDATED/));
  await assert.rejects(run.take('open', base), status(422));
  await assert.rejects(run.take('gap', base), status(422, /Pflichtfeld „diagnosis“/));
  await assert.rejects(run.take('case', base), status(422, /Fall/));
  assert.equal((await run.take('case', base, { encounterId: 'F-1' })).values.role, 'F-1');
  // Values never come from the caller.
  await assert.rejects(run.take('list', base, { initialValues: { diagnosis: 'x' } }), status(400));
  const other = await scenario('create', [{ id: 'main' }]);
  await assert.rejects(run.take('list', await other.store('Fremde Diagnose')), (error) => {
    assert.doesNotMatch(JSON.stringify([error.message, error.details]), /Fremde Diagnose/);
    return error.status === 404;
  });
  await assert.rejects(run.take('list', base), status(409, /DOCUMENT_ALREADY_TAKEN/));
  const [mine] = (await run.status()).children;
  await services.compositions.removeCompositionInstance(run.parent.id, 'case', mine.sessionId, actor);
  await run.take('list', base);
  const viewer = await scenario('view', [{ id: 'list', actions: { take: TAKE } }]);
  await assert.rejects(viewer.take('list', await viewer.store('Hypertonie')), status(403));
});

test('technical details show versions, documents, AQL and save attempts of the own session only', { skip }, async () => {
  const details = require('../../dist/services/technicalDetailsService');
  const run = await scenario('edit', [{ id: 'main' }, { id: 'list', actions: { edit: true } }]);
  const uid = await run.store('Hypertonie');
  const session = await run.open('main', uid);
  await run.edit(session.id, { name: 'Arterielle Hypertonie' });

  const before = await details.getTechnicalDetails(run.parent.id, actor, 'F-1');
  assert.deepEqual(before.sections.map((item) => [item.blockId, item.formName, item.providerReference, item.baseVersionUid]), [['main', 'Diagnose', uid, uid]]);
  assert.match(before.queries[0].query, /^SELECT c\/uid/);
  assert.equal(before.queries[0].parameters.ehr_id, run.ehrId);
  assert.equal(before.queries[0].parameters.case_id, 'F-1');
  assert.deepEqual([before.transactions, before.steps], [[], []]);
  // The stored document next to what the draft would make of it; nothing is written.
  const open = await details.getSectionDocument(run.parent.id, session.id, actor);
  assert.equal(open.stored.versionUid, uid);
  assert.equal(open.stored.document._type, 'COMPOSITION');
  assert.match(JSON.stringify(open.stored.document), /"Hypertonie"/);
  assert.match(JSON.stringify(open.draft.document), /"Arterielle Hypertonie"/);
  assert.deepEqual(await run.versions(), [1]);

  const saved = await run.save();
  const after = await details.getTechnicalDetails(run.parent.id, actor);
  assert.equal(after.transactions[0].contributionUid, saved.contributionUid);
  assert.equal(after.transactions[0].operations[0].resultVersionUid, after.sections[0].providerReference);
  const done = await details.getSectionDocument(run.parent.id, session.id, actor);
  assert.equal(done.draft, undefined);
  assert.match(JSON.stringify(done.stored.document), /"Arterielle Hypertonie"/);

  const stranger = { ...actor, userId: 'somebody-else' };
  await assert.rejects(details.getTechnicalDetails(run.parent.id, stranger), { status: 403 });
  await assert.rejects(details.getSectionDocument(run.parent.id, session.id, stranger), { status: 403 });
  await assert.rejects(details.getSectionDocument(run.parent.id, 'not-a-section', actor), { status: 404 });
});

test('a follow-up step that gave up is shown and can be repeated without saving again', { skip }, async () => {
  const details = require('../../dist/services/technicalDetailsService');
  const { retryPostCommitStep } = require('../../dist/services/postCommitSteps');
  const run = await scenario('create', [{ id: 'main' }]);
  const session = await run.open('main');
  await run.edit(session.id, { name: 'Asthma' });
  await run.save();
  const [section] = (await details.getTechnicalDetails(run.parent.id, actor)).sections;
  const step = await services.prisma.postCommitStep.create({ data: {
    versionUid: section.providerReference, ehrId: run.ehrId, formSessionId: session.id, kind: 'folder', payload: { path: 'Diagnosen/2026' },
    status: 'failed', attempts: 10, lastError: 'directory unavailable',
  } });
  assert.deepEqual((await details.listPostCommitSteps({ ehrId: run.ehrId, open: true })).map((item) => [item.path, item.status, item.lastError]), [['Diagnosen/2026', 'failed', 'directory unavailable']]);
  assert.equal(await retryPostCommitStep(step.id), 'completed');
  assert.deepEqual(await details.listPostCommitSteps({ ehrId: run.ehrId, open: true }), []);
  assert.equal((await details.getTechnicalDetails(run.parent.id, actor)).steps[0].status, 'completed');
  assert.match(JSON.stringify((await cdr('GET', `/ehr/${run.ehrId}/directory`)).data), new RegExp(section.providerReference.split('::')[0]));
  assert.deepEqual(await run.versions(), [1], 'the document itself is not saved again');
});
