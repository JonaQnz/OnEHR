const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { testForm, testValues } = require('../support/testForms');

// The forms in tests/fixtures/test-forms, over the real HTTP API with a real
// database and a real EHRbase: saved with their scripts, published, filled in
// and stored. What counts is the stored Composition, read back from EHRbase.
const databaseUrl = process.env.FORMS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : 'FORMS_TEST_DATABASE_URL is not set';
if (databaseUrl) process.env.DATABASE_URL = databaseUrl;
const baseUrl = (process.env.EHRBASE_TEST_URL || 'http://localhost:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const auth = {
  username: process.env.EHRBASE_TEST_USER || 'ehrbase-user',
  password: process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword',
};
const storedForms = require('../support/storedForms');
const ICD = 'http://fhir.de/CodeSystem/bfarm/icd-10-gm';
const root = join(__dirname, '../../../..');
let server; let login; let prisma;

// The app reaches EHRbase through this proxy, so that a test can disturb the
// connection: `network(request)` returns 'lost' (EHRbase works, the answer
// does not arrive), 'unsent', 'refused' (no access) or a promise to wait for
// after answering.
let network = () => undefined;
/** Changes a document on its way to EHRbase. */
let alter;
const proxy = http.createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk)).on('end', async () => {
    const { hostname, port, host } = new URL(baseUrl);
    const disturbed = network(request);
    let body = Buffer.concat(chunks);
    if (alter && isWrite(request)) body = Buffer.from(JSON.stringify(JSON.parse(body), alter));
    if (disturbed === 'refused') return void response.writeHead(403).end('{}');
    if (disturbed && disturbed !== 'lost') response.writeHead(504).end('{}');
    if (disturbed === 'unsent') return;
    await disturbed;
    const forwarded = http.request({ hostname, port, method: request.method, path: request.url, headers: { ...request.headers, host, ...(body.length ? { 'content-length': body.length } : {}) } }, (answer) => {
      const parts = [];
      answer.on('data', (part) => parts.push(part)).on('end', () => {
        if (response.writableEnded) return;
        if (disturbed) response.writeHead(504).end('{}');
        else response.writeHead(answer.statusCode, answer.headers).end(Buffer.concat(parts));
      });
    });
    forwarded.end(body);
  });
});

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
  try { return JSON.parse(text); } catch { return text; }
}

async function call(method, path, body) {
  const response = await fetch(`${server.baseUrl}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}
async function api(method, path, body) {
  const result = await call(method, path, body);
  assert.ok(result.status < 300, `${method} ${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

test.before(async () => {
  if (skip) return;
  await new Promise((resolve) => { proxy.listen(0, '127.0.0.1', resolve); });
  require('../../dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({
    ehrbaseUrl: `http://127.0.0.1:${proxy.address().port}${new URL(baseUrl).pathname}`, auth, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  prisma = require('../../dist/db/prisma').default;
  login = require('../support/testAuth').installTestAuth();
  login.asAdmin();
  // Submitting checks every attached code. Until the last test brings a real
  // terminology server along, a stand-in knows the codes of the test forms.
  const { terminologyProviderRegistry } = require('../../dist/services/terminologyProviderRegistry');
  const registered = terminologyProviderRegistry.get.bind(terminologyProviderRegistry);
  const standIn = {
    id: 'hapi-terminology', displayName: 'Test', capabilities: ['validate'],
    validate: async ({ code }) => ({ status: ['I10.90', 'I48.9', 'HERZ-07'].includes(code) ? 'valid' : 'invalid-code' }),
  };
  terminologyProviderRegistry.get = (id) => registered(id) ?? (id === standIn.id ? standIn : undefined);
  server = await require('../support/httpServer').startTestServer();
  for (const file of ['packages/openehr-engine/tests/fixtures/test_Diagnosis.v1.1.1.opt.xml', 'packages/openehr-engine/tests/fixtures/test_messreihe.v1.opt.xml', ...['ui_test_aufnahme.v1', 'ui_test_verlauf.v2', 'ui_test_vital_signs_icu.v1'].map((id) => `tests/fixtures/ui-test-templates/${id}.opt.xml`)]) {
    await cdr('POST', '/definition/template/adl1.4', readFileSync(join(root, file), 'utf8'), { 'Content-Type': 'application/xml', Accept: 'application/xml' });
  }
});
test.after(async () => { login?.restore(); await server?.close(); proxy.close(); proxy.closeAllConnections(); await prisma?.$disconnect(); });

/** Saves and publishes a test form the way the designer does. */
async function publish(name, change = (form) => form) {
  const { form } = await api('POST', '/forms', { name });
  await api('PUT', `/forms/${form.id}`, change(testForm(name)));
  return (await api('POST', `/forms/${form.id}/publish`)).form;
}
/** Generates a form from a template on EHRbase and publishes it. */
async function generate(templateId, change = (form) => form) {
  const { template } = await api('POST', `/templates/remote/${templateId}/import`);
  const { form } = await api('POST', '/forms/generate-from-template', { templateId: template.id, formName: 'Aus dem Template' });
  await api('PUT', `/forms/${form.id}`, change(form.canonical_json));
  return (await api('POST', `/forms/${form.id}/publish`)).form;
}
async function person() {
  const ehrId = (await cdr('POST', '/ehr')).ehr_id.value;
  await prisma.patient.create({ data: { patientId: `P-${ehrId}`, patientNamespace: 'default', ehrId, firstName: 'Test', lastName: 'Test' } });
  return { ehrId, patientId: `P-${ehrId}` };
}
/** A published form with the two test forms as sections, and one session of it. */
async function start(sections, patient) {
  const { form } = await api('POST', '/forms', { name: 'Test: Aufnahme und Diagnose', kind: 'composition' });
  await api('PUT', `/forms/${form.id}`, {
    ...form.canonical_json, extensions: { ...form.canonical_json.extensions, 'watehr.composition': {
      schemaVersion: '1.0', pages: [{ id: 'seite', title: 'Seite', blocks: Object.entries(sections).map(([id, section]) => ({ id, type: 'form', formId: section.id, title: id })) }],
    } },
  });
  const host = (await api('POST', `/forms/${form.id}/publish`)).form;
  return (mode = 'create') => api('POST', '/composition-sessions', { compositionFormId: host.id, patientId: patient.patientId, patientNamespace: 'default', mode });
}
async function open(parent, blockId, section, patient, reference) {
  const { session } = await api('POST', '/form-launches', {
    formId: section.id, patient: { id: patient.patientId, namespace: 'default' }, forceNew: true,
    ...(reference ? { mode: 'edit', load: 'provider', providerReference: reference } : { mode: 'create', load: 'never' }),
    compositionContext: { compositionSessionId: parent.id, blockId },
  });
  await api('PUT', `/composition-sessions/${parent.id}/blocks/${blockId}`, { childSessionId: session.id });
  return session;
}
const fill = (session, values) => api('PATCH', `/form-sessions/${session.id}`, { values, expectedRevision: session.revision });
async function save(parent) {
  const { id } = await api('POST', `/composition-sessions/${parent.id}/transaction`, {});
  return api('POST', `/composition-sessions/transaction/${id}/commit`);
}
const stored = (patient, reference) => cdr('GET', `/ehr/${patient.ehrId}/composition/${reference}`);
/** EHRbase 2.30.0 adds the seconds to a time, 2.38.0 keeps it as it was written. */
const withSeconds = (moment) => moment.replace(/(T\d{2}:\d{2})(?=$|Z|[+-])/, '$1:00');
/** Every value in a stored document by its archetype node id. */
function elements(node, found = {}) {
  if (Array.isArray(node)) node.forEach((item) => elements(item, found));
  else if (node && typeof node === 'object') {
    if (node._type === 'ELEMENT') (found[node.archetype_node_id] ??= []).push(node.value?._type === 'DV_DATE_TIME' ? { ...node.value, value: withSeconds(node.value.value) } : node.value);
    Object.values(node).forEach((item) => elements(item, found));
  }
  return found;
}

const coded = (code, value, terminology = 'local') => ({
  _type: 'DV_CODED_TEXT', value, defining_code: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: terminology }, code_string: code },
});
const mapping = (terminology, code, match) => ({
  _type: 'TERM_MAPPING', match, target: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: terminology }, code_string: code },
});
const text = (value, ...mappings) => ({ _type: 'DV_TEXT', value, ...(mappings.length ? { mappings } : {}) });
const time = (value) => ({ _type: 'DV_DATE_TIME', value });
const EXPECTED = {
  aufnahme: {
    at0002: [text('Akute Atemnot')], at0003: [time('2026-03-01T10:15:00')], at0004: [coded('at0005', 'Notfall')],
    at0008: [{ _type: 'DV_QUANTITY', units: 'kg', magnitude: 96.5 }],
    at0009: [{ _type: 'DV_ORDINAL', symbol: coded('at0011', 'Leichter Schmerz'), value: 1 }],
    at0013: [{ _type: 'DV_BOOLEAN', value: false }],
    // Computed by the script and stored. The BMI is computed for display only.
    at0014: [{ _type: 'DV_COUNT', magnitude: 2 }], at0015: [text('BMI 31,2: Adipositas')],
    at0018: [text('Arterielle Hypertonie', mapping(ICD, 'I10.90', '=')), text('Knieprobleme')],
    at0019: [time('2015-06-01T00:00:00')], at0021: [coded('at0023', 'mittel')],
  },
  diagnose: {
    at0002: [text('Vorhofflimmern', mapping(ICD, 'I48.9', '='), mapping('urn:test:hausliste', 'HERZ-07', '<'))],
    at0073: [coded('at0076', 'Confirmed')], at0069: [text('Kodiert: I48.9, HERZ-07')],
  },
};

let forms;
/** Both forms published once, a new patient and a new session of the form around them. */
async function scenario() {
  forms ??= (async () => ({ aufnahme: await publish('aufnahme'), diagnose: await publish('diagnose') }))();
  const sections = await forms;
  const patient = await person();
  const begin = await start(sections, patient);
  const { versions, forms: storedAs } = storedForms(async (q, query_parameters) => (await cdr('POST', '/query/aql', { q, query_parameters })).rows, patient.ehrId);
  /** The current version of each filled-in form. Every document it names has to be there. */
  const filledIn = async () => {
    const all = Object.values(await storedAs());
    for (const { document } of all.flatMap((form) => form.parts)) if (document) assert.ok((await stored(patient, document.versionUid)).content, document.versionUid);
    return all.map((form) => form.version).sort();
  };
  return {
    sections, begin, patient, versions, storedAs, filledIn,
    open: (parent, name, reference) => open(parent, name, sections[name], patient, reference),
    elements: async (reference) => elements((await stored(patient, reference)).content),
  };
}

test('both forms are stored together: codes, mappings, units and computed values', { skip }, async () => {
  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
  const saved = await save(parent);
  assert.equal(saved.status, 'committed');
  for (const operation of saved.operations) assert.deepEqual(await run.elements(operation.resultVersionUid), EXPECTED[operation.blockId]);
  assert.deepEqual(await run.versions(), [1, 1]);

  // Reopened and saved again without a change: the same values, no new version.
  const later = await run.begin('edit');
  const opened = {};
  for (const operation of saved.operations) opened[operation.blockId] = await run.open(later, operation.blockId, operation.resultVersionUid);
  const { groesse, operationen, zeitpunkt, vorerkrankungen, ...same } = testValues('aufnahme');
  for (const [id, value] of Object.entries(same)) assert.deepEqual(opened.aufnahme.values[id], value, id);
  assert.deepEqual(opened.aufnahme.values.vorerkrankungen[1], vorerkrankungen[1]);
  assert.equal(withSeconds(opened.aufnahme.values.zeitpunkt), withSeconds(zeitpunkt));
  assert.deepEqual((await save(later)).operations, []);

  // One answer changed: one new version, everything else as it was.
  const changed = await run.begin('edit');
  const sessions = {};
  for (const operation of saved.operations) sessions[operation.blockId] = await run.open(changed, operation.blockId, operation.resultVersionUid);
  const session = sessions.aufnahme;
  await fill(session, { ...session.values, allergien: 'true' });
  const [operation, ...others] = (await save(changed)).operations;
  assert.deepEqual(others, []);
  assert.deepEqual(await run.elements(operation.resultVersionUid), { ...EXPECTED.aufnahme, at0013: [{ _type: 'DV_BOOLEAN', value: true }] });
  assert.deepEqual(await run.versions(), [1, 2]);
});

test('the record finds the filled-in forms again from EHRbase alone', { skip }, async (t) => {
  const person = await prisma.applicationUser.create({ data: { id: 'test-admin', username: 'test-admin', displayName: 'Test Admin', identities: { create: { issuer: 'test', externalSubject: 'test-admin' } } } });
  t.after(async () => { network = () => undefined; await prisma.applicationUser.delete({ where: { id: person.id } }); });
  const run = await scenario();
  const { id } = await prisma.patient.findUniqueOrThrow({ where: { ehrId: run.patient.ehrId } });
  const list = () => api('GET', `/patients/${id}/form-instances`);
  const table = () => prisma.formInstance.findMany({ where: { ehrId: run.patient.ehrId } });
  assert.deepEqual(await list(), { instances: [], current: true, unreadable: 0 });

  const saveOne = async (reason) => {
    const parent = await run.begin();
    await fill(await run.open(parent, 'aufnahme'), { ...testValues('aufnahme'), grund: reason });
    await fill(await run.open(parent, 'diagnose'), testValues('diagnose'));
    const { instanceVersionUid } = await save(parent);
    assert.equal(instanceVersionUid.split('::')[0], parent.id);
    return instanceVersionUid;
  };
  const uids = [await saveOne('Erste'), await saveOne('Zweite')];
  assert.deepEqual(await table(), [], 'only opening the record asks EHRbase');
  const found = await list();
  assert.deepEqual([found.current, found.unreadable, found.instances.map((entry) => entry.versionUid)], [true, 0, uids.toReversed()]);
  assert.deepEqual(found.instances[0].parts.map((part) => [part.blockId, part.outcome]), [['aufnahme', 'created'], ['diagnose', 'created']]);

  assert.deepEqual(found.instances.map((entry) => [entry.author.name, entry.own]), Array(2).fill(['Test Admin', true]), 'whoever saved it is recognised');

  // A second look changes nothing, an emptied index comes back the same.
  const rows = await table();
  assert.deepEqual([await list(), await table()], [found, rows]);
  await prisma.formInstance.deleteMany({ where: { ehrId: run.patient.ehrId } });
  assert.deepEqual([await list(), (await table()).length], [found, 2]);

  // The same for all patients at once, whatever the table holds by then.
  await prisma.formInstance.deleteMany({ where: { id: uids[0].split('::')[0] } });
  await prisma.formInstance.update({ where: { id: uids[1].split('::')[0] }, data: { formName: 'Falsch' } });
  await prisma.formInstance.create({ data: { ...rows[0], id: randomUUID(), ehrId: randomUUID() } });
  assert.equal((await api('POST', '/config/form-instance-index/rebuild')).state, 'running');
  let index;
  do { await new Promise((resolve) => { setTimeout(resolve, 100); }); index = await api('GET', '/config/form-instance-index'); } while (index.state === 'running');
  assert.deepEqual([index.state, index.read >= 2, index.forms <= index.total], ['done', true, true], JSON.stringify(index));
  const sorted = (list) => list.toSorted((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sorted(await table()), sorted(rows));
  const [[inEhrbase]] = (await cdr('POST', '/query/aql', { q: "SELECT COUNT(c/uid/value) FROM EHR e CONTAINS COMPOSITION c WHERE c/archetype_details/template_id/value = 'onehr_form_instance.v1'" })).rows;
  assert.ok(index.forms <= inEhrbase, 'the form of an unknown EHR is gone');

  // No clinical value gets into the table.
  assert.doesNotMatch(JSON.stringify(rows), /Erste|Zweite|Hypertonie|Vorhofflimmern/);

  network = () => 'unsent';
  assert.deepEqual(await list(), { ...found, current: false });
  network = () => undefined;

  // The documents of the record are the clinical ones.
  const documents = await api('GET', `/patients/${id}/compositions`);
  assert.equal(documents.length, 4);
  assert.deepEqual([...new Set(documents.map((row) => row.templateId))].sort(), ['test_Diagnosis.v1.1.1', 'ui_test_aufnahme.v1']);
});

test('after a new installation a package brings back the version each form was filled in with', { skip }, async () => {
  const patient = await person();
  const { id: patientRow } = await prisma.patient.findUniqueOrThrow({ where: { ehrId: patient.ehrId } });
  const next = async (id, change) => {
    const { form } = await api('POST', `/forms/${id}/create-draft`);
    await api('PUT', `/forms/${form.id}`, change(form.canonical_json));
    return (await api('POST', `/forms/${form.id}/publish`)).form;
  };
  const withSection = (id) => (definition) => { for (const page of definition.extensions['watehr.composition'].pages) for (const block of page.blocks) block.formId = id; return definition; };
  // Three versions; the second brings a new version of the section, the third only another text.
  const sections = [await publish('diagnose')];
  const versions = [];
  const begin = (form, mode = 'create') => call('POST', '/composition-sessions', { compositionFormId: form.id, patientId: patient.patientId, patientNamespace: 'default', mode });
  const saveOne = async (form, section) => {
    const { body: parent } = await begin(form);
    await fill(await open(parent, 'diagnose', section, patient), testValues('diagnose'));
    return (await save(parent)).instanceVersionUid;
  };
  const first = await (await start({ diagnose: sections[0] }, patient))();
  versions.push(await prisma.form.findUniqueOrThrow({ where: { id: first.compositionFormId } }));
  const instances = [await saveOne(versions[0], sections[0])];
  sections.push(await next(sections[0].id, (definition) => ({ ...definition, description: 'Zweite Fassung des Formularteils' })));
  versions.push(await next(versions[0].id, withSection(sections[1].id)));
  instances.push(await saveOne(versions[1], sections[1]));
  versions.push(await next(versions[1].id, (definition) => ({ ...definition, description: 'Dritte Fassung' })));
  const rows = await prisma.form.findMany({ where: { id: { in: [...versions, ...sections].map((form) => form.id) } }, orderBy: { id: 'asc' } });
  assert.deepEqual(rows.map((row) => row.status).sort(), ['archived', 'archived', 'archived', 'published', 'published']);

  const bundle = await api('GET', `/forms/${versions[2].id}/export/bundle?earlierVersions=true`);
  assert.deepEqual([bundle.bundleVersion, bundle.warnings, bundle.content.forms.length], ['2.1', [], 5]);
  assert.equal((await api('GET', `/forms/${versions[2].id}/export/bundle`)).bundleVersion, '2.0');

  // The new installation: EHRbase as it was, none of these forms and sessions, then the package.
  await prisma.form.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
  const lost = await prisma.compositionSession.findMany({ where: { patientId: patient.patientId } });
  await prisma.formSession.deleteMany({ where: { patientId: patient.patientId } });
  await prisma.compositionSession.deleteMany({ where: { id: { in: lost.map((session) => session.id) } } });
  const { resolveFormVersions } = require('../../dist/services/formIdentity');
  const found = (await api('GET', `/patients/${patientRow}/form-instances`)).instances;
  assert.deepEqual(found.map((entry) => entry.versionUid).sort(), instances.toSorted());
  const matches = () => resolveFormVersions(found.toSorted((a, b) => a.formVersion.localeCompare(b.formVersion)).flatMap((entry) => [entry, ...entry.parts.map((part) => ({ ...part, checksum: rows.find((row) => row.form_uid === part.formId && row.version === part.formVersion).content_checksum }))]));
  assert.deepEqual((await matches()).map(({ match }) => match), Array(4).fill('missing'));

  const result = await api('POST', '/forms/import/bundle?publish=true', bundle);
  assert.equal(result.publication.failed, undefined, JSON.stringify(result.publication));
  const uids = [...new Set(rows.map((row) => row.form_uid))];
  const imported = () => prisma.form.findMany({ where: { form_uid: { in: uids } }, orderBy: { id: 'asc' } });
  const essence = (list) => list.map((row) => [row.form_uid, row.version, row.status, row.content_checksum]).sort();
  assert.deepEqual(essence(await imported()), essence(rows));
  const exact = await matches();
  assert.deepEqual(exact.map(({ match, form }) => [match, form?.version, form?.status]), [
    ['exact', versions[0].version, 'archived'], ['exact', sections[0].version, 'archived'], ['exact', versions[1].version, 'archived'], ['exact', sections[1].version, 'published'],
  ]);
  // The earlier version still has the earlier section, tied to the template here.
  const [oldest, section] = [exact[0], exact[1]].map(({ form }) => form);
  const definition = async ({ id }) => (await prisma.form.findUniqueOrThrow({ where: { id } })).canonical_json;
  assert.equal((await definition(oldest)).extensions['watehr.composition'].pages[0].blocks[0].formId, section.id);
  assert.ok(sections[0].canonical_json.sourceTemplates[0].treeFingerprint);
  assert.equal((await definition(section)).sourceTemplates[0].treeFingerprint, sections[0].canonical_json.sourceTemplates[0].treeFingerprint);

  // Only the latest can be started.
  for (const row of (await imported()).filter((form) => form.canonical_json.extensions['watehr.composition'])) assert.equal((await begin(row)).status, row.status === 'published' ? 201 : 409, row.version);

  const before = await imported();
  const again = await api('POST', '/forms/import/bundle?publish=true', bundle);
  assert.deepEqual([again.created, again.publication, await imported()], [[], { published: [] }, before]);
});

test('a draft stays in onEHR, and its submission stores the same as the common save', { skip }, async () => {
  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) {
    const session = await run.open(parent, name);
    const stored = await run.versions();
    const draft = await api('POST', `/form-sessions/${session.id}/provider/draft`, { values: testValues(name), expectedRevision: session.revision });
    assert.equal(draft.draftReference, undefined);
    assert.deepEqual(await run.versions(), stored, `${name}: the draft stays in onEHR`);
    const { session: submitted } = await api('POST', `/form-sessions/${session.id}/provider/submit`, {});
    assert.deepEqual(await run.elements(submitted.providerReference), EXPECTED[name], `${name}: submitted`);
  }
});

const isWrite = (request) => ['POST', 'PUT'].includes(request.method) && /\/(composition|contribution)(\/|\?|$)/.test(request.url);
/** The next write reaches EHRbase, but no answer comes back until `network` is reset. */
const disconnectAfterWrite = () => {
  let written = false;
  network = (request) => { written ||= isWrite(request); return written ? 'lost' : undefined; };
};
/** Only the answer to the next write is lost. */
const loseNextAnswer = () => {
  let written = false;
  network = (request) => { if (written || !isWrite(request)) return undefined; written = true; return 'lost'; };
};
const unclear = ({ status, body }) => assert.deepEqual([status, body.code], [409, 'CONTRIBUTION_OUTCOME_UNKNOWN'], JSON.stringify(body));
const reasonIn = (elementsById) => elementsById.at0002[0].value;

test('saving a single form again after a lost answer never stores a second document', { skip }, async (t) => {
  t.after(() => { network = () => undefined; });
  for (const name of ['aufnahme', 'diagnose']) {
    const field = name === 'aufnahme' ? 'grund' : 'kommentar'; const node = name === 'aufnahme' ? 'at0002' : 'at0069';
    const run = await scenario();
    const submit = (session) => call('POST', `/form-sessions/${session.id}/provider/submit`, {});
    const begun = async () => { const session = await run.open(await run.begin(), name); return fill(session, testValues(name)); };

    // The document is found right away: the user notices nothing.
    const first = await begun();
    loseNextAnswer();
    const found = await submit(first);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.deepEqual(await run.elements(found.body.session.providerReference), EXPECTED[name]);
    assert.deepEqual(await run.versions(), [1]);

    // EHRbase stays away; the next attempt recognises the document.
    const second = await begun();
    disconnectAfterWrite();
    unclear(await submit(second));
    network = () => undefined;
    assert.equal((await submit(second)).status, 200);
    assert.deepEqual(await run.versions(), [1, 1]);

    // Changed in between: the change becomes the next version of the same document.
    const third = await begun();
    disconnectAfterWrite();
    unclear(await submit(third));
    network = () => undefined;
    const open = await api('GET', `/form-sessions/${third.id}`);
    await fill(open, { ...open.values, [field]: 'Nachgetragen' });
    const changed = await submit(third);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await run.elements(changed.body.session.providerReference))[node][0].value, 'Nachgetragen');
    assert.deepEqual(await run.versions(), [1, 1, 2]);

    // The same for a new version of an existing document.
    const edit = await run.open(await run.begin('edit'), name, changed.body.session.providerReference);
    await fill(edit, { ...edit.values, [field]: 'Geändert' });
    disconnectAfterWrite();
    unclear(await submit(edit));
    network = () => undefined;
    const edited = await submit(edit);
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual(await run.versions(), [1, 1, 3]);
  }
});

test('two requests at once lead to one document', { skip }, async () => {
  const run = await scenario();
  for (const name of ['aufnahme', 'diagnose']) {
    const session = await run.open(await run.begin(), name);
    await fill(session, testValues(name));
    const { session: ready } = await api('POST', `/form-sessions/${session.id}/validate`, {});
    const both = await Promise.all([1, 2].map(() => call('POST', `/form-sessions/${session.id}/provider/submit`, { validatedRevision: ready.revision })));
    // The slower one may also be told that the form is already submitted.
    assert.ok(both.some(({ status }) => status === 200) && both.every(({ status }) => [200, 409].includes(status)), JSON.stringify(both.map(({ status, body }) => [status, body.error])));
  }
  assert.deepEqual(await run.versions(), [1, 1]);

});

test('an open correction or copy adds no version in EHRbase until it is finalized', { skip }, async () => {
  const run = await scenario();
  const session = await fill(await run.open(await run.begin(), 'aufnahme'), testValues('aufnahme'));
  const { session: { providerReference } } = await api('POST', `/form-sessions/${session.id}/provider/submit`, {});
  assert.deepEqual(await run.versions(), [1]);

  const saveTwice = async (open) => {
    for (const grund of ['Halb getippt', 'Fertig getippt']) {
      open = await api('POST', `/form-sessions/${open.id}/provider/draft`, { values: { ...testValues('aufnahme'), grund }, expectedRevision: open.revision });
      assert.equal(open.values.grund, grund);
    }
    return open;
  };
  const correction = await saveTwice(await run.open(await run.begin('edit'), 'aufnahme', providerReference));
  const copy = await saveTwice(await run.open(await run.begin(), 'aufnahme'));
  assert.deepEqual(await run.versions(), [1]);

  const corrected = await api('POST', `/form-sessions/${correction.id}/provider/submit`, {});
  assert.equal(reasonIn(await run.elements(corrected.session.providerReference)), 'Fertig getippt');
  assert.deepEqual(await run.versions(), [2]);
  await api('POST', `/form-sessions/${copy.id}/provider/submit`, {});
  assert.deepEqual(await run.versions(), [1, 2]);
});

test('a document changed by someone else after a lost answer is a conflict, not overwritten', { skip }, async (t) => {
  t.after(() => { network = () => undefined; });
  for (const typed of [false, true]) {
    const run = await scenario();
    const session = await fill(await run.open(await run.begin(), 'aufnahme'), testValues('aufnahme'));
    disconnectAfterWrite();
    await call('POST', `/form-sessions/${session.id}/provider/submit`, {});
    network = () => undefined;
    const [[uid]] = (await cdr('POST', '/query/aql', { q: `SELECT c/uid/value FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = '${run.patient.ehrId}' AND c/archetype_details/template_id/value = 'ui_test_aufnahme.v1'` })).rows;
    const other = await run.open(await run.begin('edit'), 'aufnahme', uid);
    await fill(other, { ...other.values, grund: 'Von jemand anderem' });
    await api('POST', `/form-sessions/${other.id}/provider/submit`, {});
    // What was typed since the first attempt meets the other change.
    if (typed) await fill(await api('GET', `/form-sessions/${session.id}`), { ...testValues('aufnahme'), grund: 'Weitergetippt' });
    const again = await call('POST', `/form-sessions/${session.id}/provider/submit`, {});
    if (typed) assert.deepEqual([again.status, again.body.code], [409, 'COMPOSITION_VERSION_CONFLICT'], JSON.stringify(again.body));
    // Without it the first attempt simply was successful, before the other one.
    else assert.deepEqual([again.status, again.body.session.providerReference.split('::')[2]], [200, '1'], JSON.stringify(again.body));
    assert.deepEqual(await run.versions(), [2]);
  }
});

test('a section changed later stays part of its form, and everything else in it stays as it is', { skip }, async (t) => {
  t.after(() => { network = () => undefined; login.asAdmin(); });
  // The author is somebody who signs in with a company account.
  const account = `sub-${Date.now()}`;
  const user = await prisma.applicationUser.create({ data: { displayName: 'Maria Weber', identities: { create: { issuer: 'https://login.example.test', externalSubject: account } } } });
  login.asAdmin({ userId: user.id, subject: account, issuer: 'https://login.example.test', displayName: 'Maria Weber' });

  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
  await save(parent);
  const form = async () => {
    const { version, author, parts } = (await run.storedAs())[parent.id];
    return { version, author, parts: Object.fromEntries(parts.map((part) => [part.blockId, `${part.outcome} ${part.document.versionUid.split('::')[2]}`])) };
  };
  const author = { name: 'Maria Weber', id: account, issuer: 'https://login.example.test' };
  assert.deepEqual(await form(), { version: 1, author, parts: { aufnahme: 'created 1', diagnose: 'created 1' } });
  const { id: patientId } = await prisma.patient.findUniqueOrThrow({ where: { ehrId: run.patient.ehrId } });
  assert.deepEqual((await api('GET', `/patients/${patientId}/form-instances`)).instances.map((entry) => entry.author), [author]);

  const section = async (name) => (await api('GET', `/composition-sessions/${parent.id}`)).children.find((child) => child.blockId === name);
  /** "Bearbeiten" on a section in the patient record. */
  const correct = async (name, change = {}, formId = run.sections[name].id) => {
    const begun = await call('POST', '/form-sessions', {
      formId, patientId: run.patient.patientId, patientNamespace: 'default', mode: 'edit', forceNew: true,
      compositionContext: { compositionSessionId: parent.id, blockId: name }, providerReference: (await section(name)).reference,
    });
    if (begun.status >= 300) return begun;
    const { session } = await api('POST', `/form-sessions/${begun.body.id}/provider/load`, {});
    return { session: await fill(session, { ...session.values, ...change }) };
  };
  const submit = (session, more = {}) => call('POST', `/form-sessions/${session.id}/provider/submit`, more);
  const commentIn = async (reference) => (await run.elements(reference)).at0069[0].value;

  const { session: first } = await correct('diagnose', { kommentar: 'Erste Korrektur' });
  assert.deepEqual([(await form()).version, (await section('diagnose')).sessionId === first.id], [1, false], 'an open change is nobody else\'s business');
  const saved = await submit(first, { changeType: 'amendment', changeDescription: 'Tippfehler' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { providerReference } = saved.body.session;
  assert.deepEqual([saved.body.session.status, saved.body.session.changeType, saved.body.provider.reference], ['submitted', 'amendment', providerReference]);
  assert.equal(await commentIn(providerReference), 'Erste Korrektur');
  assert.deepEqual(await form(), { version: 2, author, parts: { aufnahme: 'created 1', diagnose: 'changed 2' } });
  // onEHR itself shows the new version in the form as well.
  const shown = await section('diagnose');
  assert.deepEqual([shown.sessionId, shown.reference, shown.status], [first.id, providerReference, 'submitted']);
  assert.equal((await api('GET', `/composition-sessions/${parent.id}`)).status, 'submitted');
  assert.deepEqual(await run.versions(), [1, 2]);

  // The answer gets lost: trying again finds it saved, once.
  const { session: second } = await correct('diagnose', { kommentar: 'Zweite Korrektur' });
  disconnectAfterWrite();
  unclear(await submit(second));
  network = () => undefined;
  assert.equal((await submit(second)).status, 200);
  assert.deepEqual((await form()).parts, { aufnahme: 'created 1', diagnose: 'changed 3' });
  assert.deepEqual([(await form()).version, (await section('diagnose')).sessionId, await run.versions()], [3, second.id, [1, 3]]);

  // Both have the same section open: the second one has to look first, and nothing is written.
  const [{ session: mine }, { session: theirs }] = [await correct('diagnose', { kommentar: 'Von mir' }), await correct('diagnose', { kommentar: 'Von jemand anderem' })];
  assert.equal((await submit(theirs)).status, 200);
  const refused = await submit(mine);
  assert.deepEqual([refused.status, refused.body.code], [409, 'COMPOSITION_VERSION_CONFLICT'], JSON.stringify(refused.body));
  assert.deepEqual([(await form()).version, await run.versions()], [4, [1, 4]]);
  const current = await api('GET', `/form-sessions/${mine.id}/provider/current`);
  const { revision } = await api('GET', `/form-sessions/${mine.id}`);
  await api('POST', `/form-sessions/${mine.id}/provider/rebase`, { reference: current.reference, values: { ...current.values, kommentar: 'Von mir' }, expectedRevision: revision });
  assert.equal((await submit(mine)).status, 200);
  assert.deepEqual([await form(), await commentIn((await section('diagnose')).reference)], [{ version: 5, author, parts: { aufnahme: 'created 1', diagnose: 'changed 5' } }, 'Von mir']);

  // A new document made from this one is none of the form.
  const copy = await api('POST', '/form-sessions', {
    formId: run.sections.diagnose.id, patientId: run.patient.patientId, patientNamespace: 'default', mode: 'create', forceNew: true,
    compositionContext: { compositionSessionId: parent.id, blockId: 'diagnose' },
  });
  assert.equal((await submit(await fill(copy, testValues('diagnose')))).status, 200);
  assert.deepEqual([(await form()).version, await run.versions()], [5, [1, 1, 5]]);

  // The section has a newer version since. What is stored is changed with the one it was saved with.
  const { createDraftFromVersion, publishFormVersion } = require('../../dist/services/formLifecycleService');
  const newer = await publishFormVersion((await createDraftFromVersion(run.sections.diagnose.id)).id);
  forms = undefined;
  assert.notEqual(newer.id, run.sections.diagnose.id);
  const wrong = await correct('diagnose', {}, newer.id);
  assert.deepEqual([wrong.status, wrong.body.code], [409, 'FORM_VERSION_MISMATCH'], JSON.stringify(wrong.body));
  const { session: exact } = await correct('diagnose', { kommentar: 'Mit der alten Version' });
  assert.equal((await submit(exact)).status, 200);
  assert.deepEqual((await form()).parts, { aufnahme: 'created 1', diagnose: 'changed 6' });
  // Other systems ask for the form and get the right version of it.
  const { session: launched } = await api('POST', '/form-launches', {
    formId: newer.id, patient: { id: run.patient.patientId, namespace: 'default' }, forceNew: true, mode: 'edit', load: 'provider',
    providerReference: (await section('diagnose')).reference, compositionContext: { compositionSessionId: parent.id, blockId: 'diagnose' },
  });
  assert.equal(launched.formId, run.sections.diagnose.id);
});

test('two sections of one form changed at the same moment: neither change is lost', { skip }, async () => {
  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
  await save(parent);
  const section = async (name) => (await api('GET', `/composition-sessions/${parent.id}`)).children.find((child) => child.blockId === name);
  const correct = async (name, change) => {
    const begun = await api('POST', '/form-sessions', {
      formId: run.sections[name].id, patientId: run.patient.patientId, patientNamespace: 'default', mode: 'edit', forceNew: true,
      compositionContext: { compositionSessionId: parent.id, blockId: name }, providerReference: (await section(name)).reference,
    });
    const { session } = await api('POST', `/form-sessions/${begun.id}/provider/load`, {});
    return fill(session, { ...session.values, ...change });
  };
  const changes = [await correct('aufnahme', { gewicht: { magnitude: 90, unit: 'kg' } }), await correct('diagnose', { kommentar: 'Zur selben Zeit' })];
  const submit = (session) => call('POST', `/form-sessions/${session.id}/provider/submit`, {});
  const answers = await Promise.all(changes.map(submit));
  assert.ok(answers.some(({ status }) => status === 200), JSON.stringify(answers));
  // The slower one is told to save again. That is all it takes.
  for (const [index, { status, body }] of answers.entries()) {
    if (status === 200) continue;
    assert.equal(status, 409, JSON.stringify(body));
    assert.match(body.error, /Bitte erneut speichern/);
    assert.equal((await submit(changes[index])).status, 200);
  }
  const { version, parts } = (await run.storedAs())[parent.id];
  assert.deepEqual([version, parts.map((part) => `${part.blockId} ${part.outcome} ${part.document.versionUid.split('::')[2]}`)], [3, ['aufnahme changed 2', 'diagnose changed 2']]);
  assert.deepEqual(await run.versions(), [2, 2]);
  const [aufnahme, diagnose] = await Promise.all(['aufnahme', 'diagnose'].map(async (name) => run.elements((await section(name)).reference)));
  assert.deepEqual([aufnahme.at0008[0].magnitude, diagnose.at0069[0].value], [90, 'Zur selben Zeit']);
});

test('a form whose own document is not in EHRbase: its sections can still be changed', { skip }, async () => {
  const run = await scenario();
  const correct = async (parentId, kommentar) => {
    const child = (await api('GET', `/composition-sessions/${parentId}`)).children.find((entry) => entry.blockId === 'diagnose');
    const begun = await api('POST', '/form-sessions', {
      formId: run.sections.diagnose.id, patientId: run.patient.patientId, patientNamespace: 'default', mode: 'edit', forceNew: true,
      compositionContext: { compositionSessionId: parentId, blockId: 'diagnose' }, providerReference: child.reference,
    });
    const { session } = await api('POST', `/form-sessions/${begun.id}/provider/load`, {});
    return fill(session, { ...session.values, kommentar });
  };
  const submit = (session) => call('POST', `/form-sessions/${session.id}/provider/submit`, {});
  const filled = async () => {
    const parent = await run.begin();
    for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
    return { parent, ...(await save(parent)) };
  };

  // Saved with 1.0.0-beta.1: the documents are there, nothing says which form they belong to.
  const { parent, instanceVersionUid } = await filled();
  await cdr('DELETE', `/ehr/${run.patient.ehrId}/composition/${instanceVersionUid}`);
  const old = randomUUID();
  await prisma.clinicalTransaction.updateMany({ where: { compositionSessionId: parent.id }, data: { compositionSessionId: old, instanceBaseVersionUid: null, instanceResultVersionUid: null } });
  await prisma.formSession.updateMany({ where: { patientId: run.patient.patientId }, data: { compositionSessionId: null, blockId: null } });
  await prisma.compositionSession.update({ where: { id: parent.id }, data: { id: old, instanceVersionUid: null } });
  assert.deepEqual(await run.storedAs(), {});
  const now = async (id) => { const { version, parts } = (await run.storedAs())[id]; return [version, parts.map((part) => `${part.blockId} ${part.outcome} ${part.document.versionUid.split('::')[2]}`)]; };
  assert.equal((await submit(await correct(old, 'Nach dem Update'))).status, 200);
  assert.deepEqual(await now(old), [1, ['aufnahme created 1', 'diagnose changed 2']], 'from now on EHRbase knows the whole form');
  assert.deepEqual(await run.versions(), [1, 2]);

  // Withdrawn in EHRbase by somebody else: the first attempt finds out, the second continues it.
  const second = await filled();
  await cdr('DELETE', `/ehr/${run.patient.ehrId}/composition/${second.instanceVersionUid}`);
  const session = await correct(second.parent.id, 'Trotzdem');
  const refused = await submit(session);
  assert.deepEqual([refused.status, refused.body.code], [409, 'CONTRIBUTION_VERSION_CONFLICT'], JSON.stringify(refused.body));
  assert.deepEqual(await run.versions(), [1, 1, 1, 2], 'nothing was stored');
  assert.equal((await submit(session)).status, 200);
  assert.deepEqual(await now(second.parent.id), [3, ['aufnahme created 1', 'diagnose changed 2']]);
});

test('what became of the documents of a form: all five answers, and a lost connection is never taken for a withdrawal', { skip }, async (t) => {
  t.after(() => { network = () => undefined; });
  const { documentStates } = require('../../dist/services/documentStateService');
  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
  const { operations } = await save(parent);
  const [aufnahme, diagnose] = ['aufnahme', 'diagnose'].map((name) => operations.find((operation) => operation.blockId === name));
  const { id } = await prisma.patient.findUniqueOrThrow({ where: { ehrId: run.patient.ehrId } });
  await api('GET', `/patients/${id}/form-instances`);
  const states = async () => {
    const { documents } = await api('GET', `/patients/${id}/form-instances/${parent.id}/documents`);
    return Object.fromEntries(operations.map(({ blockId, resultVersionUid }) => { const { versionUid, ...rest } = documents.find((item) => item.versionUid === resultVersionUid); return [blockId, rest]; }));
  };
  assert.deepEqual(await states(), { aufnahme: { state: 'available' }, diagnose: { state: 'available' } });

  // Changed by another form: this one keeps naming what it showed.
  const other = await run.begin('edit');
  const session = await run.open(other, 'aufnahme', aufnahme.resultVersionUid);
  await run.open(other, 'diagnose', diagnose.resultVersionUid);
  await fill(session, { ...session.values, grund: 'In einem anderen Formular geändert' });
  const [{ resultVersionUid: currentVersionUid }] = (await save(other)).operations;
  await api('POST', `/form-sessions/${diagnose.formSessionId}/provider/withdraw`, { reason: 'Falscher Patient' });
  const settled = { aufnahme: { state: 'newer', currentVersionUid }, diagnose: { state: 'withdrawn' } };
  assert.deepEqual(await states(), settled);
  assert.ok((await stored(run.patient, diagnose.resultVersionUid)).content, 'the version itself is still there after the withdrawal');

  const context = { mode: 'view', patientId: run.patient.patientId, ehrId: run.patient.ehrId, userId: 'test-admin' };
  const unknown = `${randomUUID()}::${currentVersionUid.split('::')[1]}::1`; const future = currentVersionUid.replace(/\d+$/, '9');
  const ask = async (...uids) => [...(await documentStates(context, uids)).values()].map((entry) => entry.state);
  assert.deepEqual(await ask(currentVersionUid, unknown, future, diagnose.resultVersionUid), ['available', 'missing', 'missing', 'withdrawn']);

  // No connection at all, then only for the documents that are asked for one by one, then no access.
  const unreachable = { state: 'unreachable' };
  network = () => 'unsent';
  assert.deepEqual(await states(), { aufnahme: unreachable, diagnose: unreachable });
  network = (request) => (request.method === 'GET' ? 'lost' : undefined);
  assert.deepEqual(await ask(currentVersionUid, unknown, diagnose.resultVersionUid), ['available', 'unreachable', 'unreachable']);
  network = (request) => (request.method === 'GET' ? 'refused' : undefined);
  assert.deepEqual(await ask(currentVersionUid, unknown, diagnose.resultVersionUid), ['available', 'unreachable', 'unreachable']);
  network = () => undefined;
  assert.deepEqual(await states(), settled);
});

test('a common save is settled from any page before it is repeated', { skip }, async (t) => {
  t.after(() => { network = () => undefined; });
  const run = await scenario();
  const prepare = (parent, clientRequestId) => call('POST', `/composition-sessions/${parent.id}/transaction`, { clientRequestId });
  const commit = ({ body }) => call('POST', `/composition-sessions/transaction/${body.id}/commit`);
  const begun = async () => {
    const parent = await run.begin(); const sessions = {};
    for (const name of ['aufnahme', 'diagnose']) sessions[name] = await fill(await run.open(parent, name), testValues(name));
    return { parent, sessions };
  };
  const refresh = (session) => api('GET', `/form-sessions/${session.id}`);

  // Only the answer is lost: nothing to notice.
  const quick = await begun();
  loseNextAnswer();
  assert.equal((await commit(await prepare(quick.parent, 'tab-1'))).body.status, 'committed');
  assert.deepEqual(await run.versions(), [1, 1]);
  assert.deepEqual(await run.filledIn(), [1]);

  // No answer at all. Another tab finds the save complete.
  const lost = await begun();
  disconnectAfterWrite();
  const unclear = await commit(await prepare(lost.parent, 'tab-1'));
  assert.equal(unclear.status, 409);
  assert.equal(unclear.body.code, 'CONTRIBUTION_OUTCOME_UNKNOWN');
  assert.equal((await prepare(lost.parent, 'tab-2')).status, 502, 'EHRbase is still away');
  network = () => undefined;
  const found = await prepare(lost.parent, 'tab-2');
  assert.equal(found.body.status, 'committed', JSON.stringify(found.body));
  assert.equal(found.body.operations.length, 2);
  assert.equal((await commit(found)).body.status, 'committed');
  assert.deepEqual(await run.versions(), [1, 1, 1, 1]);
  assert.deepEqual(await run.filledIn(), [1, 1]);

  // Changed since then: only the change is saved, as a new version.
  const edited = await begun();
  disconnectAfterWrite();
  await commit(await prepare(edited.parent, 'tab-1'));
  network = () => undefined;
  const session = await refresh(edited.sessions.aufnahme);
  const changed = await fill(session, { ...session.values, grund: 'Nachgetragen' });
  const other = await refresh(edited.sessions.diagnose);
  const again = await call('POST', `/composition-sessions/${edited.parent.id}/transaction`, {
    clientRequestId: 'tab-1', expectedRevisions: { [changed.id]: changed.revision, [other.id]: other.revision },
  });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  const { body: saved } = await commit(again);
  assert.deepEqual(saved.operations.map((operation) => [operation.blockId, operation.status]), [['aufnahme', 'committed']]);
  assert.equal(reasonIn(await run.elements(saved.operations[0].resultVersionUid)), 'Nachgetragen');
  assert.deepEqual(await run.versions(), [1, 1, 1, 1, 1, 2]);
  assert.deepEqual(await run.filledIn(), [1, 1, 2]);
  assert.deepEqual((await run.storedAs())[edited.parent.id].parts.map((part) => [part.blockId, part.outcome, part.document.versionUid.split('::')[2]]), [['aufnahme', 'created', '2'], ['diagnose', 'created', '1']]);

  // The request never arrived: saving again stores everything once.
  const unsent = await begun();
  network = (request) => (isWrite(request) ? 'unsent' : undefined);
  assert.equal((await commit(await prepare(unsent.parent, 'tab-1'))).status, 409);
  network = () => undefined;
  assert.equal((await commit(await prepare(unsent.parent, 'tab-1'))).body.status, 'committed');
  assert.deepEqual(await run.versions(), [1, 1, 1, 1, 1, 1, 1, 2]);
  assert.deepEqual(await run.filledIn(), [1, 1, 1, 2]);

  // Clicked twice.
  const twice = await begun();
  const [one, two] = await Promise.all([prepare(twice.parent, 'tab-1'), prepare(twice.parent, 'tab-1')]);
  const clicks = await Promise.all([one, two].filter(({ status }) => status === 201).flatMap((prepared) => [commit(prepared), commit(prepared)]));
  assert.ok(clicks.some(({ body }) => body.status === 'committed'), JSON.stringify(clicks));
  assert.deepEqual(await run.filledIn(), [1, 1, 1, 1, 2]);
  assert.equal((await run.versions()).length, 10);
});

test('if EHRbase refuses the document of the form, no clinical document is stored either', { skip }, async (t) => {
  t.after(() => { alter = undefined; });
  const run = await scenario();
  const parent = await run.begin();
  for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(parent, name), testValues(name));
  const attempt = async () => call('POST', `/composition-sessions/transaction/${(await api('POST', `/composition-sessions/${parent.id}/transaction`, {})).id}/commit`);
  // Without its checksum, which the template demands.
  alter = (key, value) => (key === 'items' && Array.isArray(value) ? value.filter((item) => item?.name?.value !== 'Checksum') : value);
  const refused = await attempt();
  assert.ok(refused.status >= 400, JSON.stringify(refused.body));
  assert.deepEqual([await run.versions(), await run.filledIn()], [[], []]);
  alter = undefined;
  assert.equal((await attempt()).body.status, 'committed');
  assert.deepEqual([await run.versions(), await run.filledIn()], [[1, 1], [1]]);
});

test('a common save arriving late or left behind by a stopped server blocks nobody', { skip }, async (t) => {
  t.after(() => { network = () => undefined; });
  const run = await scenario();
  const prepare = (parent, clientRequestId) => call('POST', `/composition-sessions/${parent.id}/transaction`, { clientRequestId });
  const commit = ({ body }) => call('POST', `/composition-sessions/transaction/${body.id}/commit`);

  // The first request reaches EHRbase only after the second one is prepared.
  const begun = async () => {
    const session = await run.begin();
    for (const name of ['aufnahme', 'diagnose']) await fill(await run.open(session, name), testValues(name));
    return session;
  };
  const parent = await begun();
  let release;
  network = (request) => (isWrite(request) ? new Promise((resolve) => { release = resolve; }) : undefined);
  assert.equal((await commit(await prepare(parent, 'tab-1'))).status, 409);
  network = () => undefined;
  const second = await prepare(parent, 'tab-2');
  release();
  while (!(await run.versions()).length) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal((await commit(second)).status, 409);
  assert.deepEqual(await run.versions(), [1, 1]);
  const third = await commit(await prepare(parent, 'tab-2'));
  assert.equal(third.body.status, 'committed', JSON.stringify(third.body));
  assert.deepEqual(await run.versions(), [2, 2]);
  assert.deepEqual(await run.filledIn(), [2]);

  // The server stopped between its two notes; nothing had been sent.
  const stopped = await begun();
  const { body: left } = await prepare(stopped, 'tab-1');
  const leave = (updatedAt) => prisma.clinicalTransaction.update({ where: { id: left.id }, data: { status: 'committing', contributionUid: left.id, updatedAt } });
  await leave(new Date());
  assert.equal((await prepare(stopped, 'tab-2')).body.code, 'CLINICAL_TRANSACTION_COMMIT_IN_PROGRESS');
  await leave(new Date(Date.now() - 3 * 60_000));
  assert.equal((await commit(await prepare(stopped, 'tab-2'))).body.status, 'committed');
  assert.deepEqual(await run.versions(), [1, 1, 2, 2]);
  assert.deepEqual(await run.filledIn(), [1, 2]);
});

test('what a script or a user must not send is refused with the field', { skip }, async () => {
  const run = await scenario();
  const refused = async (name, change) => {
    const session = await run.open(await run.begin(), name);
    const patched = await fill(session, { ...testValues(name), ...change });
    const result = await call('POST', `/form-sessions/${patched.id}/provider/submit`, {});
    assert.equal(result.status, 422, JSON.stringify(result.body));
    return result.body.messages.map((message) => message.path);
  };
  assert.deepEqual(await refused('aufnahme', { allergien: 'vielleicht' }), ['allergien']);
  assert.deepEqual(await refused('aufnahme', { gewicht: { magnitude: 96.5, unit: 'g' } }), ['gewicht']);
  assert.deepEqual(await refused('aufnahme', { operationen_anzahl: 1.5 }), ['operationen_anzahl']);
  assert.deepEqual(await refused('diagnose', { diagnose: 'Vorhofflimmern' }), ['diagnose']);
  const unknown = { value: 'Vorhofflimmern', mappings: [{ terminologyId: ICD, code: 'X00.0', match: '=' }] };
  assert.deepEqual(await refused('diagnose', { diagnose: unknown }), ['diagnose[0]']);
  assert.deepEqual(await run.versions(), []);
});

test('a script with a mistake is not saved, the message names its line', { skip }, async () => {
  const { form } = await api('POST', '/forms', { name: 'Fehler im Script' });
  const broken = testForm('aufnahme');
  broken.formScript.source = broken.formScript.source.replace('form.field("grund")', '').replace('form.field("art").onChange', 'form.field("artt").onChange');
  const { status, body } = await call('PUT', `/forms/${form.id}`, broken);
  assert.equal(status, 422);
  assert.match(body.messages[0].path, /^form-script\.ts:\d+:\d+$/);
  assert.match(body.messages[0].message, /artt/);
});

test('a form without attached codes stores the same, yes and no included', { skip }, async () => {
  const section = await publish('aufnahme', (form) => {
    const drop = (node) => { delete node.codeMappings; (node.children || []).forEach(drop); };
    drop(form.layout);
    return form;
  });
  const patient = await person();
  const begin = await start({ aufnahme: section }, patient);
  const values = testValues('aufnahme');
  values.vorerkrankungen.forEach((row) => { row.diagnose = row.diagnose.value; });
  for (const answer of ['false', 'true']) {
    const session = await open(await begin(), 'aufnahme', section, patient);
    await fill(session, { ...values, allergien: answer });
    const { session: submitted } = await api('POST', `/form-sessions/${session.id}/provider/submit`, {});
    assert.deepEqual(elements((await stored(patient, submitted.providerReference)).content), {
      ...EXPECTED.aufnahme, at0013: [{ _type: 'DV_BOOLEAN', value: answer === 'true' }], at0018: [text('Arterielle Hypertonie'), text('Knieprobleme')],
    });
    const reopened = await open(await begin('edit'), 'aufnahme', section, patient, submitted.providerReference);
    assert.equal(reopened.values.allergien, answer);
  }
});

test('a form generated from the template stores and reads every kind of field', { skip }, async () => {
  const section = await generate('ui_test_aufnahme.v1');
  const patient = await person();
  const begin = await start({ aufnahme: section }, patient);
  const values = {
    aufnahmegrund: 'Akute Atemnot', aufnahmezeitpunkt: '2026-03-01T10:15', aufnahmeart: 'at0005', 'körpergewicht': { magnitude: 96.5, unit: 'kg' },
    schmerzskala: 'at0011', allergien_bekannt: 'false', anzahl_voroperationen: 2, hinweis: ['Erster Hinweis', 'Zweiter Hinweis'],
    vorerkrankung: [{ diagnose: 'Arterielle Hypertonie', seit: '2015-06-01T00:00', schweregrad: 'at0023' }, { diagnose: 'Knieprobleme' }],
  };
  const session = await open(await begin(), 'aufnahme', section, patient);
  await fill(session, values);
  const { session: submitted } = await api('POST', `/form-sessions/${session.id}/provider/submit`, {});
  assert.deepEqual(elements((await stored(patient, submitted.providerReference)).content), {
    ...EXPECTED.aufnahme, at0015: values.hinweis.map((value) => text(value)), at0018: [text('Arterielle Hypertonie'), text('Knieprobleme')],
  });
  const later = await begin('edit');
  const { values: reopened } = await open(later, 'aufnahme', section, patient, submitted.providerReference);
  const { aufnahmezeitpunkt, vorerkrankung, ...same } = values;
  for (const [id, value] of Object.entries(same)) assert.deepEqual(reopened[id], value, id);
  assert.equal(withSeconds(reopened.aufnahmezeitpunkt), withSeconds(aufnahmezeitpunkt));
  assert.deepEqual((await save(later)).operations, []);
});

const mmHg = (magnitude) => ({ magnitude, unit: 'mm[Hg]' });
const SERIES = {
  messung: [{ systolisch: mmHg(120), diastolisch: mmHg(80), position: 'at1001' }, { systolisch: mmHg(135), diastolisch: mmHg(85), beurteilung: 'nach Belastung' }],
  math_function: '146', width: 'PT24H', systolisch_2: mmHg(125), messort: 'Oberarm',
  messung_2: [{ frequenz: { magnitude: 72, unit: '/min' }, rhythmus: ['regelmäßig'] }, { frequenz: { magnitude: 110, unit: '/min' }, klinische_beurteilung: ['erhöht', 'beobachten'] }],
  befund: [{ untersuchung: 'Blutbild', analyt: [{ bezeichnung: 'Hb' }, { bezeichnung: 'Leukozyten', kommentar: 'erhöht' }] }, { untersuchung: 'Niere', analyt: [{ bezeichnung: 'Kreatinin' }] }],
  verordnung: [{ arzneimittel: 'Ramipril', dosierung: [{ menge: 1, zeitpunkt: 'morgens' }, { menge: 2, zeitpunkt: 'abends' }], hinweis: 'nüchtern' }, { arzneimittel: 'Bisoprolol', dosierung: [{ menge: 3 }] }],
  auftragsnummer: '4711',
};
const SERIES_STORED = {
  Blutdruck: { Messung: [[120, 80, 'Sitzend'], [135, 85, 'nach Belastung']], '24-Stunden-Mittel': [[125, 'PT24H', 'mean']], protocol: ['Oberarm'] },
  Puls: { Messung: [[72, 'regelmäßig'], [110, 'erhöht', 'beobachten']] },
  Laborbefund: { Befund: [['Blutbild', ['Hb'], ['Leukozyten', 'erhöht']], ['Niere', ['Kreatinin']]] },
  Medikationsverordnung: { Verordnung: [['Ramipril', [1, 'morgens'], [2, 'abends'], 'nüchtern'], ['Bisoprolol', [3]]], protocol: ['4711'] },
};
/** What every entry of a document says, by measurement and by order. */
function statements({ content }) {
  const says = (items = []) => items.map((item) => (item._type === 'ELEMENT' ? item.value.magnitude ?? item.value.value : says(item.items)));
  return Object.fromEntries(content.map(({ name, data, activities, protocol }) => {
    const rows = {};
    for (const row of data?.events ?? activities) {
      const attributes = [row.width, row.math_function].filter(Boolean).map(({ value }) => value);
      (rows[row.name.value] ??= []).push([...says((row.data ?? row.description).items), ...says(row.state?.items), ...attributes]);
    }
    return [name.value, { ...rows, ...(protocol ? { protocol: says(protocol.items) } : {}) }];
  }));
}

test('repeated measurements and orders are stored and changed in a shared form', { skip }, async () => {
  const { patient, sections: { diagnose }, versions } = await scenario();
  const sections = { messreihe: await generate('test_messreihe.v1'), diagnose };
  const begin = await start(sections, patient);
  const openAll = async (parent, saved) => {
    const sessions = {};
    for (const name of Object.keys(sections)) sessions[name] = await open(parent, name, sections[name], patient, saved?.operations.find((operation) => operation.blockId === name).resultVersionUid);
    return sessions;
  };
  const parent = await begin();
  const fresh = await openAll(parent);
  await fill(fresh.messreihe, SERIES);
  await fill(fresh.diagnose, testValues('diagnose'));
  const saved = await save(parent);
  assert.equal(saved.status, 'committed');
  const { resultVersionUid } = saved.operations.find((operation) => operation.blockId === 'messreihe');
  assert.deepEqual(statements(await stored(patient, resultVersionUid)), SERIES_STORED);

  // Everything is there again, and saving it unchanged leaves the document alone.
  const same = await begin('edit');
  const { messreihe: reopened } = await openAll(same, saved);
  for (const [id, value] of Object.entries(SERIES)) assert.deepEqual(reopened.values[id], value, id);
  assert.deepEqual((await save(same)).operations, []);

  const later = await begin('edit');
  const { messreihe: session } = await openAll(later, saved);
  const { messung: [first, second], befund: [, kidney], verordnung } = session.values;
  await fill(session, {
    ...session.values, messung: [first, { ...second, systolisch: mmHg(140) }, { systolisch: mmHg(118) }], befund: [kidney],
    verordnung: [...verordnung, { arzneimittel: 'Torasemid', dosierung: [{ menge: 4 }] }],
  });
  const [operation, ...others] = (await save(later)).operations;
  assert.deepEqual(others, []);
  assert.deepEqual(statements(await stored(patient, operation.resultVersionUid)), {
    ...SERIES_STORED,
    Blutdruck: { ...SERIES_STORED.Blutdruck, Messung: [[120, 80, 'Sitzend'], [140, 85, 'nach Belastung'], [118]] },
    Laborbefund: { Befund: [['Niere', ['Kreatinin']]] },
    Medikationsverordnung: { Verordnung: [...SERIES_STORED.Medikationsverordnung.Verordnung, ['Torasemid', [4]]], protocol: ['4711'] },
  });
  assert.deepEqual(await versions(), [1, 2]);

  // Sent on its own the form stores the same.
  const single = await fill((await openAll(await begin())).messreihe, SERIES);
  const { session: submitted } = await api('POST', `/form-sessions/${single.id}/provider/submit`, {});
  assert.deepEqual(statements(await stored(patient, submitted.providerReference)), SERIES_STORED);
});

/** Sends one section on its own, or as part of a shared form. */
async function send(begin, section, patient, values, together) {
  const parent = await begin();
  const session = await fill(await open(parent, 'messreihe', section, patient), values);
  if (!together) return call('POST', `/form-sessions/${session.id}/provider/submit`, {});
  const prepared = await call('POST', `/composition-sessions/${parent.id}/transaction`, {});
  return prepared.status < 300 ? call('POST', `/composition-sessions/transaction/${prepared.body.id}/commit`) : prepared;
}
const referenceOf = ({ status, body }) => {
  assert.equal(status, 200, JSON.stringify(body));
  return body.session?.providerReference ?? body.operations[0].resultVersionUid;
};

test('what a template demands within an optional part is demanded once the part is started', { skip }, async () => {
  const section = await generate('test_messreihe.v1');
  const { patient, versions } = await scenario();
  const begin = await start({ messreihe: section }, patient);
  for (const together of [false, true]) {
    const way = together ? 'together' : 'alone';
    const reference = referenceOf(await send(begin, section, patient, { messung: [{ systolisch: mmHg(120) }] }, together));
    assert.deepEqual(statements(await stored(patient, reference)), { Blutdruck: { Messung: [[120]] } }, way);
    const before = await versions();
    for (const [started, missing] of [
      // The live form shows one row of the orders, which is still blank.
      [{ auftragsnummer: '4711', verordnung: [{}] }, ['Arzneimittel ist ein Pflichtfeld']],
      [{ auftragsnummer: '4711' }, ['Verordnung: Mindestens ein Eintrag nötig']],
      [{ systolisch_2: mmHg(125) }, ['math_function ist ein Pflichtfeld', 'width ist ein Pflichtfeld']],
      [{ befund: [{ untersuchung: 'Blutbild', analyt: [{ kommentar: 'erhöht' }] }] }, ['Bezeichnung ist ein Pflichtfeld']],
    ]) {
      const refused = await send(begin, section, patient, { messung: [{ systolisch: mmHg(120) }], ...started }, together);
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      for (const message of missing) assert.match(JSON.stringify(refused.body), new RegExp(message), way);
    }
    assert.deepEqual(await versions(), before, `${way}: nothing refused is stored`);
  }
});

test('a folder of the palette stores two rows as two measurements, alone and in a shared form', { skip }, async () => {
  const { template } = await api('POST', '/templates/remote/test_messreihe.v1/import');
  const palette = await api('GET', `/templates/${template.id}/fields`);
  const folder = (name) => palette.filter(({ parentName }) => parentName === name);
  const [first, ...others] = folder('Blutdruck · Messung');
  // The group the form builder makes of a dropped folder has no binding.
  const section = await generate('test_messreihe.v1', (form) => ({ ...form, bindings: {}, layout: { type: 'form', children: [
    { type: 'container', id: 'gruppe', label: first.parentName, repeatable: first.parentRepeatable, repeatMin: first.parentRepeatMin, repeatMax: first.parentRepeatMax,
      children: [first, ...others].map(({ technicalName, fieldName, label, openehrPath, flatPath, rmType, options, templateAlias }) => ({
        type: rmType === 'DV_QUANTITY' ? 'input-quantity' : options ? 'input-select' : 'input-text', id: technicalName, name: fieldName, label, options,
        binding: { templateAlias, path: openehrPath, flatPath, rmType },
      })) },
  ] } }));
  const { patient } = await scenario();
  const begin = await start({ messreihe: section }, patient);
  for (const together of [false, true]) {
    const way = together ? 'together' : 'alone';
    const rows = [{ systolisch: mmHg(120), diastolisch: mmHg(80) }, { systolisch: mmHg(135) }];
    const reference = referenceOf(await send(begin, section, patient, { gruppe: rows }, together));
    assert.deepEqual(statements(await stored(patient, reference)), { Blutdruck: { Messung: [[120, 80], [135]] } }, way);
    // A row left blank is no measurement.
    const gap = referenceOf(await send(begin, section, patient, { gruppe: [{}, rows[1]] }, together));
    assert.deepEqual(statements(await stored(patient, gap)), { Blutdruck: { Messung: [[135]] } }, `${way}, after a blank row`);
  }
});

test('several kinds of measurements beside each other are stored in a shared form', { skip }, async () => {
  const perMinute = (magnitude) => ({ magnitude, unit: '/min' });
  const values = {
    verlauf: { angabe: 'Weniger Luftnot', zeitpunkt: '2026-03-01T10:15:00', angabe_2: 'at0006', angabe_3: 'Stabil', angabe_4: 'Weiter wie bisher', angabe_5: 'Mobilisiert', angabe2: '2026-03-01T11:00:00', angabe_6: 'Ramipril', angabe2_2: 'at0004' },
    werte: { systolic: mmHg(120), diastolic: mmHg(80), comment: 'ruhig', rate: perMinute(72), temperature: { magnitude: 37.5, unit: 'Cel' }, rate_2: perMinute(16), spo2: { numerator: 97, denominator: 100 } },
  };
  const sections = { verlauf: await generate('ui_test_verlauf.v2'), werte: await generate('ui_test_vital_signs_icu.v1') };
  const patient = await person();
  const begin = await start(sections, patient);
  const parent = await begin();
  for (const [name, section] of Object.entries(sections)) await fill(await open(parent, name, section, patient), values[name]);
  const { operations } = await save(parent);
  assert.equal(operations.length, 2);
  const later = await begin('edit');
  for (const { blockId, resultVersionUid } of operations) {
    const found = Object.values(elements((await stored(patient, resultVersionUid)).content)).flat();
    const entered = Object.values(values[blockId]);
    const said = (value) => String(value.magnitude ?? value.numerator ?? value.defining_code?.code_string ?? value.value ?? value);
    assert.deepEqual(found.map(said).sort(), entered.map(said).sort(), blockId);
    const { values: reopened } = await open(later, blockId, sections[blockId], patient, resultVersionUid);
    assert.deepEqual(Object.keys(values[blockId]).filter((id) => reopened[id] === undefined), [], blockId);
  }
  assert.deepEqual((await save(later)).operations, []);
});

test('an answer the template has no room for stops a shared form and is named', { skip }, async () => {
  const { patient, versions } = await scenario();
  const MEAN = 'a24-stunden-mittel';
  const repeat = (node) => { if (node.id === MEAN) Object.assign(node, { repeatable: true, repeatMin: 0, repeatMax: -1 }); node.children?.forEach(repeat); };
  const section = await generate('test_messreihe.v1', (form) => { repeat(form.layout); return form; });
  const parent = await (await start({ messreihe: section }, patient))();
  const { math_function, width, systolisch_2, ...others } = SERIES;
  const mean = { math_function, width, systolisch_2 };
  await fill(await open(parent, 'messreihe', section, patient), { ...others, [MEAN]: [mean, { ...mean, systolisch_2: mmHg(126) }] });
  const { id } = await api('POST', `/composition-sessions/${parent.id}/transaction`, {});
  const { status, body } = await call('POST', `/composition-sessions/transaction/${id}/commit`);
  assert.equal(status, 422, JSON.stringify(body));
  assert.match(body.error, /Eintrag 2.*Das openEHR-Template erlaubt hier nur einen Eintrag/);
  assert.deepEqual(await versions(), []);
});

/** Everything in the database, table by table. */
async function databaseContents() {
  const tables = await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
  return Promise.all(tables.map(async ({ tablename }) => [
    tablename, (await prisma.$queryRawUnsafe(`SELECT md5(string_agg(t::text, '' ORDER BY t::text)) AS sum FROM "${tablename}" t`))[0].sum,
  ]));
}
/** Runs the command of the operator, with settings that lead to the proxy. */
async function checkStoredDocuments(t) {
  const directory = mkdtempSync(join(tmpdir(), 'onehr-check-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const url = `http://127.0.0.1:${proxy.address().port}${new URL(baseUrl).pathname}`;
  writeFileSync(join(directory, 'config.json'), JSON.stringify({ ehrbaseConnections: [{ id: 'test', name: 'Test', url, authPlugin: 'basic', ...auth }] }));
  const env = { PATH: process.env.PATH, DATABASE_URL: databaseUrl, DATA_DIR: directory, APP_ENV: '', APP_LANGUAGE: 'de', DEBUG_EHRBASE_ACTIVE: '' };
  const result = await new Promise((resolve) => {
    execFile(process.execPath, [join(root, 'apps/api/scripts/check-stored-documents.js')], { env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout, errors: stderr }));
  });
  assert.deepEqual(readdirSync(directory), ['config.json']);
  return result;
}

test('the check of stored documents finds what the writer before December 2026 lost, and only reads', { skip }, async (t) => {
  t.after(() => { alter = undefined; network = () => undefined; });
  const section = await generate('test_messreihe.v1');
  const withCodes = await generate('test_messreihe.v1', (form) => {
    const attach = (node) => { if (node.id === 'messort') node.codeMappings = { enabled: true }; node.children?.forEach(attach); };
    attach(form.layout);
    return form;
  });
  // Of all rows it kept one at best, and reported success.
  const loseRows = (key, value) => (['events', 'activities'].includes(key) ? value.slice(0, 1) : value);
  const LOST = 'Systolisch (1 von 2), Diastolisch (1 von 2), Beurteilung (1 von 1), math_function (1 von 1), width (1 von 1), Systolisch (1 von 1), '
    + 'Frequenz (1 von 2), Klinische Beurteilung (2 von 2), Untersuchung (1 von 2), Bezeichnung (1 von 3), Arzneimittel (1 von 2), Menge (1 von 3)';

  const documents = {};
  const together = async (name, form = section, change) => {
    const patient = await person();
    const begin = await start({ messreihe: form }, patient);
    alter = change;
    const parent = await begin();
    await fill(await open(parent, 'messreihe', form, patient), SERIES);
    const saved = await save(parent);
    alter = undefined;
    assert.equal(saved.status, 'committed');
    documents[name] = { ...patient, begin, uid: saved.operations[0].resultVersionUid };
  };
  const alone = async (name, form, change, origin) => {
    const patient = await person();
    const session = await fill(await open(await (await start({ messreihe: form }, patient))(), 'messreihe', form, patient), SERIES);
    if (origin) await prisma.formSession.update({ where: { id: session.id }, data: { sourceReference: origin } });
    alter = change;
    const { session: { providerReference } } = await api('POST', `/form-sessions/${session.id}/provider/submit`, {});
    alter = undefined;
    documents[name] = { ...patient, uid: providerReference };
  };
  await together('complete');
  await together('gappy', section, loseRows);
  await together('changed since', section, loseRows);
  await together('unreadable');
  await alone('complete alone', withCodes);
  await alone('gappy alone', withCodes, loseRows);
  await alone('gappy copy', section, loseRows, documents.complete.uid);
  // Somebody noticed and entered it all again.
  const { begin, uid, ...patient } = documents['changed since'];
  const later = await begin('edit');
  await fill(await open(later, 'messreihe', section, patient, uid), SERIES);
  documents['entered again'] = { ...patient, uid: (await save(later)).operations[0].resultVersionUid };
  // The app records every version a moment after it has answered.
  const uids = Object.values(documents).map((document) => document.uid);
  await eventually(() => prisma.compositionVersionEvent.count({ where: { versionUid: { in: uids } } }), (recorded) => recorded === uids.length);

  const versions = () => Promise.all(Object.values(documents).map(({ ehrId, uid: version }) => cdr('GET', `/ehr/${ehrId}/versioned_composition/${version.split('::')[0]}/revision_history`)));
  const before = { database: await databaseContents(), versions: await versions() };
  const requests = [];
  network = (request) => { requests.push(request); return request.url.includes(encodeURIComponent(documents.unreadable.uid)) ? 'unsent' : undefined; };
  const { code, output, errors } = await checkStoredDocuments(t);
  network = () => undefined;

  assert.equal(code, 2, output + errors);
  const said = Object.fromEntries(Object.entries(documents).map(([name, document]) => {
    const [heading, id, ...lines] = output.split('\n\n').find((block) => block.includes(`Dokument: ${document.uid}\n`))?.split('\n') ?? [];
    if (heading) assert.match(heading, new RegExp(`: Aus dem Template 1\\.0\\.0, Patient ${document.patientId} \\(default\\), gespeichert \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC$`));
    return [name, heading && [heading.split(':')[0], ...lines.map((line) => line.trim())]];
  }));
  assert.deepEqual(said, {
    complete: undefined,
    gappy: ['LÜCKENHAFT', 'Neuere Version: nein', `Es fehlen: ${LOST}`],
    'changed since': ['LÜCKENHAFT', 'Neuere Version: ja', `Es fehlen: ${LOST}`],
    unreadable: ['NICHT GEPRÜFT', 'Grund: Das Dokument ist nicht lesbar (HTTP 504)'],
    'complete alone': undefined,
    'gappy alone': ['LÜCKENHAFT', 'Neuere Version: nein', `Es fehlen: ${LOST}`],
    'gappy copy': ['LÜCKENHAFT', 'Neuere Version: nein', `Es fehlen: ${LOST}`],
    'entered again': undefined,
  });
  // Not in the output means compared and complete, not left out.
  assert.deepEqual(uids.filter((version) => !requests.some(({ url }) => url.includes(encodeURIComponent(version)))), []);
  assert.match(output, /Vollständig: \d+, lückenhaft: \d+, nicht geprüft: \d+\./);
  assert.doesNotMatch(output, /Oberarm|Ramipril|nach Belastung/, 'no answers');
  // Nothing has changed on either side.
  assert.deepEqual([...new Set(requests.map(({ method }) => method))], ['GET']);
  assert.deepEqual({ database: await databaseContents(), versions: await versions() }, before);
});

const terminologyUrl = process.env.TERMINOLOGY_TEST_URL;
/** The server indexes new codes in the background. */
async function eventually(read, done) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await read();
    if (done(result) || attempt === 60) return result;
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
}
test('codes from the terminology server and from an own list reach the Composition', { skip: skip || (terminologyUrl ? false : 'TERMINOLOGY_TEST_URL is not set') }, async (t) => {
  // Names of its own, so that nothing on the server is replaced.
  const stamp = Date.now().toString(36);
  const icd = `urn:test:icd-10-gm:${stamp}`;
  const before = process.env.TERMINOLOGY_SERVER_URL;
  process.env.TERMINOLOGY_SERVER_URL = terminologyUrl;
  const audit = require('../../dist/services/auditService');
  const { writeAuditEvent } = audit;
  const events = [];
  // The signed-in test user is not in the database, which the log requires.
  audit.writeAuditEvent = async (event) => { events.push(event.action); };
  t.after(() => {
    audit.writeAuditEvent = writeAuditEvent;
    if (before === undefined) delete process.env.TERMINOLOGY_SERVER_URL; else process.env.TERMINOLOGY_SERVER_URL = before;
  });
  const loaded = await fetch(`${terminologyUrl}/CodeSystem/test-icd-${stamp}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/fhir+json' }, body: JSON.stringify({
      resourceType: 'CodeSystem', id: `test-icd-${stamp}`, url: icd, version: '2026', status: 'active', content: 'complete',
      concept: [{ code: 'I10.90', display: 'Essentielle Hypertonie, nicht näher bezeichnet' }, { code: 'I48.9', display: 'Vorhofflimmern und Vorhofflattern, nicht näher bezeichnet' }],
    }),
  });
  assert.ok(loaded.ok, await loaded.text());
  await require('../../dist/plugins/pluginRegistry').loadPluginPackage('formbuilder-plugin-hapi-terminology');
  const terminology = (path, params) => api('GET', `/terminology/${path}?${new URLSearchParams({ provider: 'hapi-terminology', ...params })}`);

  const found = await eventually(() => call('GET', `/terminology/search?${new URLSearchParams({ provider: 'hapi-terminology', namespace: icd, query: 'vorhof' })}`), ({ status, body }) => status >= 400 || (Array.isArray(body) && body.length > 0));
  assert.equal(found.status, 200, 'Terminology search failed. Check HAPI availability and the Hibernate Search index.');
  assert.ok(Array.isArray(found.body), 'Expected terminology search results');
  assert.deepEqual(found.body.map((item) => [item.namespace, item.code]), [[icd, 'I48.9']]);
  assert.equal((await terminology('validate', { namespace: icd, code: 'I48.9' })).status, 'valid');
  assert.equal((await terminology('validate', { namespace: icd, code: 'Z99.99' })).status, 'invalid-code');

  const manage = (method, path, body) => api(method, `/terminology/manage/terminologies${path}?provider=hapi-terminology`, body);
  const list = await manage('POST', '', { id: `hausliste-${stamp}`, label: 'Hausliste' });
  await manage('PUT', `/${list.terminologyId}/concepts`, { concept: { namespace: list.namespace, code: 'HERZ-07', display: 'Rhythmussprechstunde' }, expectedRevision: list.revision });
  const published = await manage('POST', `/${list.terminologyId}/publish`);
  assert.equal(published.status, 'published');
  const own = await eventually(() => call('GET', `/terminology/search?${new URLSearchParams({ provider: 'hapi-terminology', bindingId: list.bindingId, query: 'rhythmus' })}`), ({ status, body }) => status >= 400 || (Array.isArray(body) && body.length > 0));
  assert.equal(own.status, 200, 'Terminology search failed. Check HAPI availability and the Hibernate Search index.');
  assert.ok(Array.isArray(own.body), 'Expected terminology search results');
  assert.deepEqual(own.body.map((item) => [item.namespace, item.code]), [[list.namespace, 'HERZ-07']]);
  assert.deepEqual(events, ['terminology.created', 'terminology.concept.upsert', 'terminology.version.published']);

  const section = await publish('diagnose', (form) => JSON.parse(JSON.stringify(form).replaceAll(ICD, icd).replaceAll('urn:test:hausliste', list.namespace)));
  const patient = await person();
  const parent = await (await start({ diagnose: section }, patient))();
  const session = await open(parent, 'diagnose', section, patient);
  const [icdCode] = found.body; const [ownCode] = own.body;
  await fill(session, { ...testValues('diagnose'), diagnose: { value: 'Vorhofflimmern', mappings: [
    { terminologyId: icdCode.namespace, code: icdCode.code, display: icdCode.display, match: '=' },
    { terminologyId: ownCode.namespace, code: ownCode.code, display: ownCode.display, match: '<' },
  ] } });
  const [operation] = (await save(parent)).operations;
  assert.deepEqual(elements((await stored(patient, operation.resultVersionUid)).content).at0002, [
    text('Vorhofflimmern', mapping(icd, 'I48.9', '='), mapping(list.namespace, 'HERZ-07', '<')),
  ]);
});
