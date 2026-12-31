const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { toOpenEhrFlatComposition } = require('openehr-engine');
const template = require('../../../packages/openehr-engine/tests/fixtures/test_messreihe.v1.webtemplate.json');

// The same with a real database and a real EHRbase: integration/test-forms.test.js.
const EHR = 'c0ffee00-0000-4000-8000-000000000001';
const field = (id, place, rmType, extra) => ({ id, label: id, type: 'input-text', binding: { flatPath: `${template.tree.id}/${place}`, rmType }, ...extra });
const form = (id, { extra, rmType = 'DV_TEXT', source } = {}) => ({ id, name: 'Messungen', version: '1.2.0', canonical_json: {
  name: 'Messungen', version: '1.2.0', schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: {}, extensions: {},
  sourceTemplates: [{ alias: 'doc', id: template.templateId, version: '1.0.0', type: 'openEhrWebTemplate', ...source }],
  layout: { type: 'form', children: [
    { ...field('messungen', 'blutdruck/messung', 'POINT_EVENT'), type: 'container', repeatable: true, repeatMax: -1, children: [
      field('Systolisch', 'blutdruck/messung/systolisch', 'DV_QUANTITY'), field('Beurteilung', 'blutdruck/messung/beurteilung', 'DV_TEXT'),
    ] },
    field('Messort', 'blutdruck/messort', rmType, extra),
  ] },
} });
const forms = [
  form('plain'), form('codes', { extra: { codeMappings: { enabled: true } } }), form('older', { source: { treeFingerprint: 'of another template' } }),
  form('mistaken', { rmType: 'DV_BOOLEAN' }), { ...form('broken'), canonical_json: { schemaVersion: '0' } },
];
const mmHg = (magnitude) => ({ magnitude, unit: 'mm[Hg]' });
const values = { messungen: [{ Systolisch: mmHg(120) }, { Systolisch: mmHg(130), Beurteilung: 'ruhig' }], Messort: 'Oberarm' };
const complete = toOpenEhrFlatComposition(forms[0].canonical_json, values, {}, template.tree);
const gappy = Object.fromEntries(Object.entries(complete).filter(([key]) => !key.includes('messung:1')));

const LACKS = 'Systolisch 1/2, Beurteilung 1/1';
/** `together` is the state of the operation in a common save, `document` what EHRbase has stored. */
const cases = [
  { id: 'a1', together: 'committed', document: complete, expected: 'complete' },
  { id: 'a2', together: 'committed', document: gappy, versions: 2, expected: `${LACKS}, newer version: true` },
  // Sent on their own, but written the same way.
  { id: 'b1', formId: 'codes', document: gappy, versions: 1, expected: `${LACKS}, newer version: false` },
  { id: 'b2', sourceReference: 'other::cdr::1', document: gappy, expected: `${LACKS}, newer version: undefined` },
  { id: 'b3', mode: 'edit', document: complete, expected: 'complete' },
  { id: 'b4', mode: 'edit', formId: 'older', document: complete, expected: 'complete' },
  // What cannot be compared is never fine.
  { id: 'c1', together: 'pending', status: 'ready', reference: null, expected: 'Es ist nicht bekannt, ob und wo das Dokument gespeichert wurde' },
  { id: 'c2', together: 'committed', status: 'in_progress', document: complete, expected: 'Die Eingaben wurden nach dem Speichern geändert' },
  { id: 'c3', together: 'committed', formId: 'gone', document: complete, expected: 'Das Formular ist nicht mehr vorhanden oder nicht lesbar' },
  { id: 'c4', together: 'committed', formId: 'broken', document: complete, expected: 'Das Formular ist nicht mehr vorhanden oder nicht lesbar' },
  { id: 'c5', together: 'committed', formId: 'older', document: gappy, expected: 'Es scheinen Angaben zu fehlen, aber das Template wurde seit dem Speichern geändert' },
  { id: 'c6', together: 'committed', formId: 'mistaken', document: complete, expected: 'Die Eingaben lassen sich nicht vergleichen' },
  { id: 'c7', together: 'committed', expected: 'EHRbase kennt das Dokument nicht' },
  { id: 'c8', together: 'committed', failure: 500, expected: 'Das Dokument ist nicht lesbar (HTTP 500)' },
  // Sent on its own and written as FLAT, which never lost anything: only counted.
  { id: 'd1', document: gappy },
];
const version = (id, number = 1) => `${id}::cdr::${number}`;

test('finds incomplete documents, names what it could not check, and only reads', async (t) => {
  const requests = [];
  const cdr = http.createServer((request, response) => {
    requests.push(request.method);
    const send = (status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const path = decodeURIComponent(request.url);
    if (path.includes('/definition/template/')) return send(200, template);
    const { document, versions = 0, failure } = cases.find(({ id }) => path.includes(`composition/${id}`));
    if (failure) return send(failure, { message: 'Systolisch 120 is not readable' });
    if (path.endsWith('/revision_history')) return send(versions ? 200 : 503, { items: Array.from({ length: versions }, (_, index) => ({ version_id: { value: version('x', index + 1) } })) });
    return document && path.startsWith(`/ehr/${EHR}/`) ? send(200, document) : send(404, {});
  });
  await new Promise((resolve) => { cdr.listen(0, '127.0.0.1', resolve); });
  const connection = require('../dist/services/ehrbaseConnectionPlugins');
  const database = require('../dist/db/prisma');
  const { getEhrbaseRequestConfig } = connection; const { default: prisma } = database;
  t.after(() => { connection.getEhrbaseRequestConfig = getEhrbaseRequestConfig; database.default = prisma; cdr.close(); cdr.closeAllConnections(); });
  connection.getEhrbaseRequestConfig = async () => ({ ehrbaseUrl: `http://127.0.0.1:${cdr.address().port}`, headers: {} });

  const day = (number) => new Date(Date.UTC(2026, 11, number));
  const sessions = cases.map(({ id, formId = 'plain', mode = 'create', status = 'submitted', reference = version(id), sourceReference = null }) => (
    { id, formId, mode, status, providerReference: reference, sourceReference, values, patientId: `P-${id}`, patientNamespace: 'default', updatedAt: day(2) }));
  const operations = cases.filter(({ together }) => together).map(({ id, together, reference = version(id) }) => (
    { formSessionId: id, status: together, resultVersionUid: reference, updatedAt: day(2), transaction: { ehrId: EHR } }));
  // A database that can only be read: any other call fails.
  const table = (rows, listed = rows) => ({
    findMany: async () => listed,
    findUnique: async ({ where }) => rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
  });
  database.default = {
    form: table(forms), formSession: table(sessions, sessions.filter(({ status }) => status === 'submitted')),
    clinicalTransactionOperation: table(operations), compositionVersionEvent: table(cases.map(({ id }) => ({ versionUid: version(id), ehrId: EHR, createdAt: day(1) }))),
  };

  const reports = [];
  const { unaffected } = await require('../dist/services/storedDocumentCheck').checkStoredDocuments((document) => reports.push(document));
  const outcome = ({ missing, newerVersion, unchecked }) => unchecked
    ?? (missing.length ? `${missing.map((item) => `${item.field} ${item.missing}/${item.answers}`).join(', ')}, newer version: ${newerVersion}` : 'complete');
  assert.deepEqual(
    reports.map((document) => [document.patient, outcome(document)]).sort(),
    cases.filter(({ expected }) => expected).map(({ id, expected }) => [`P-${id} (default)`, expected]),
  );
  assert.equal(unaffected, 1);
  const { form: name, savedAt, versionUid } = reports.find(({ patient }) => patient.startsWith('P-a1'));
  assert.deepEqual({ name, savedAt, versionUid }, { name: 'Messungen 1.2.0', savedAt: day(1), versionUid: version('a1') });
  assert.doesNotMatch(JSON.stringify(reports), /120|130|ruhig|Oberarm/, 'no answers');
  assert.deepEqual([...new Set(requests)], ['GET']);
});

test('the command ends with an error and not with a result if it cannot start', async (t) => {
  // Settings of its own: those of the checkout may lead to a real EHRbase.
  const directory = mkdtempSync(join(tmpdir(), 'onehr-check-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const [settings, empty] = ['data', 'empty'].map((name) => join(directory, name));
  mkdirSync(settings); mkdirSync(empty);
  writeFileSync(join(settings, 'config.json'), JSON.stringify({ ehrbaseConnections: [{ id: 'none', name: 'None', url: 'http://127.0.0.1:1', authPlugin: 'none' }] }));
  const run = (dataDir, language) => new Promise((resolve) => {
    const env = { PATH: process.env.PATH, DATA_DIR: dataDir, ...(language && { APP_LANGUAGE: language }), APP_ENV: '', DEBUG_EHRBASE_ACTIVE: '', DATABASE_URL: 'postgresql://user:changeme@127.0.0.1:1/none' };
    execFile(process.execPath, [join(__dirname, '../scripts/check-stored-documents.js')], { env, cwd: directory }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }));
  });
  for (const [dataDir, reason, language] of [
    [settings, /^Die Prüfung ist abgebrochen: .*127\.0\.0\.1:1/s, 'de'],
    // The app would take the settings lying elsewhere, and with them another EHRbase.
    [empty, /^Die Prüfung ist abgebrochen: In .*empty liegt keine config\.json/, 'de'],
    // Without a setting everything is in English, also what the services say.
    [empty, /^The check was stopped: There is no config\.json in .*empty, the settings would come from/],
  ]) {
    const { code, output } = await run(dataDir, language);
    assert.equal(code, 1, output);
    assert.match(output, reason);
    assert.doesNotMatch(output, /changeme|Dokumente:|Documents:/);
  }
});
