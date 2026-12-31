// Checks a running demo from the outside, like a visitor would use it:
//
//   npm run demo:smoke             health, sign-in, content, submitting and reading back
//   npm run demo:smoke -- --full   also a restart, a repeated seed and a reset
//
// It adds one test patient ("SMOKE-…"). With --full the reset at the end removes it.
import assert from 'node:assert/strict';
import { ACCOUNTS, DemoError, capture, containers, readEnv } from './stack.mjs';
import { Client } from './api.mjs';
import { loadContent } from './seed.mjs';
import { reset, start, step, stop } from './cli.mjs';

const TEMPLATES = ['onehr_vitalzeichen.v1', 'onehr_schmerz.v1', 'onehr_pflegeassessment.v1', 'onehr_sozialanamnese.v1', 'onehr_medikation.v1', 'onehr_allergien.v1', 'onehr_demo_diagnose.v1', 'onehr_demo_labor.v1', 'onehr_demo_einschaetzung.v1'];
const admin = async () => { const client = new Client(readEnv().HOST_PORT); await client.demoLogin(ACCOUNTS[0].username); return client; };

/** What a visitor finds: compared before and after a restart, a seed and a reset. */
async function inventory(client) {
  // Without the documents that only say which form was filled in.
  const documents = await client.aql("SELECT c/uid/value AS uid, c/archetype_details/template_id/value AS template, c/context/start_time/value AS time, e/ehr_id/value AS ehr FROM EHR e CONTAINS COMPOSITION c WHERE c/archetype_node_id != 'openEHR-EHR-COMPOSITION.form_instance.v0' LIMIT 5000");
  const { widgets } = await client.get('/api/widgets');
  return { documents: documents.map((row) => row.template).sort(), uids: documents.map((row) => row.uid).sort(),
    patients: (await client.get('/api/patients')).map((entry) => entry.patientId).sort(), ehrs: new Set((await client.aql('SELECT e/ehr_id/value AS id FROM EHR e LIMIT 5000')).map((row) => row.id)).size,
    forms: (await client.get('/api/forms?summary=true')).map((form) => `${form.name} ${form.version} ${form.status}`).sort(), widgets: widgets.map((widget) => widget.name).sort(),
    accounts: (await client.get('/api/admin/users')).users.map((user) => user.username).sort() };
}

async function checkHealth() {
  const all = containers();
  assert.equal(all.length, 4, `four containers, not ${all.map((entry) => entry.service)}`);
  for (const entry of all) assert.match(entry.status, /\(healthy\)/, `${entry.service}: ${entry.status}`);
  const published = all.flatMap((entry) => capture('docker', ['port', entry.name]).out.split('\n').filter(Boolean).map((line) => `${entry.service} ${line.split(' -> ')[1]}`));
  assert.deepEqual(published, [`app 127.0.0.1:${readEnv().HOST_PORT}`], 'only the app is reachable, and only from this machine');
}

async function checkSignIn() {
  const env = readEnv(), visitor = new Client(env.HOST_PORT);
  assert.equal((await visitor.raw('GET', '/api/patients')).status, 401, 'nothing without signing in');
  assert.equal((await visitor.raw('POST', '/api/auth/login', { username: 'demo', password: 'wrong' })).status, 401);
  assert.equal((await visitor.raw('POST', '/api/auth/demo-login', { username: 'root' })).status, 404);
  const { demo } = await visitor.get('/api/auth/config');
  assert.deepEqual([demo.ready, demo.accounts.map((account) => account.username)], [true, ACCOUNTS.map((account) => account.username)]);
  for (const account of ACCOUNTS) assert.equal((await new Client(env.HOST_PORT).login(account.username, env[account.secret])).authenticated, true, 'the generated password works too');
  const clinic = new Client(env.HOST_PORT);
  await clinic.demoLogin('klinik');
  assert.equal((await clinic.raw('GET', '/api/admin/users')).status, 403, 'the clinical account is no administrator');

  // A codespace puts a proxy in front. It may keep the public address or replace it with localhost.
  for (const [headers, secure] of [[{ Origin: 'https://demo-3001.app.github.dev', 'X-Forwarded-Host': 'demo-3001.app.github.dev', 'X-Forwarded-Proto': 'https' }, true], [{ Origin: `http://localhost:${env.HOST_PORT}` }, false]]) {
    const browser = new Client(env.HOST_PORT, headers);
    await browser.demoLogin('klinik');
    assert.equal(/; Secure/.test(browser.setCookie), secure);
    assert.equal((await browser.get('/api/auth/me')).user.displayName, 'Demo-Klinik');
  }
  // The page must call the address it came from, not a fixed one.
  const page = await (await visitor.raw('GET', '/')).text();
  const scripts = [...page.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((match) => match[1]);
  assert.ok(scripts.length && scripts.every((source) => source.startsWith('/')), 'scripts come from the same address');
  for (const source of scripts) assert.doesNotMatch(await (await visitor.raw('GET', source)).text(), /https?:\/\/localhost:3001/, source);
}

async function checkContent(client) {
  const content = loadContent();
  assert.equal((await client.aql('SELECT e/ehr_id/value AS id FROM EHR e LIMIT 1')).length, 1, 'EHRbase answers');
  const templates = JSON.stringify(await client.get('/api/templates/remote'));
  for (const id of TEMPLATES) assert.ok(templates.includes(`"${id}"`), `template ${id}`);
  const found = await inventory(client);
  for (const patient of content.patients) assert.equal(found.patients.filter((id) => id === patient.patientId).length, 1, patient.patientId);
  const parts = content.documents.reduce((sum, document) => sum + document.parts.length, 0);
  assert.ok(found.uids.length >= parts, `${found.uids.length} of ${parts} Compositions`);

  const forms = await client.get('/api/forms?summary=true');
  for (const bundle of Object.values(content.bundles).map((raw) => JSON.parse(raw))) for (const { name } of bundle.content.forms) {
    const listed = forms.filter((form) => form.name === name);
    assert.deepEqual(listed.map((form) => form.status), ['published'], name);
    assert.ok((await client.get(`/api/forms/${listed[0].id}`)).canonical_json.layout, name);
  }
  // Every widget of the overview runs its query for a patient with data.
  const cockpit = JSON.parse(content.bundles.demo_cockpit).content, { widgets } = await client.get('/api/widgets');
  const anna = await client.get('/api/patients/DEMO-001');
  const empty = [];
  for (const { name } of cockpit.widgets) {
    const { rows } = await client.post(`/api/widgets/${widgets.find((widget) => widget.name === name).id}/query`, context(anna));
    if (!rows.length) empty.push(name);
  }
  assert.ok(empty.length < cockpit.widgets.length / 2 && !empty.includes('NEWS2-Verlauf') && !empty.includes('CRP (mg/l)') && !empty.includes('Diagnosen'), `widgets without data: ${empty}`);
  return `${found.patients.length} patients, ${found.uids.length} Compositions, ${forms.length} forms, ${widgets.length} widgets`;
}
const context = (patient) => ({ patientId: patient.patientId, patientNamespace: patient.patientNamespace, ehrId: patient.ehrId });

/** Fills in two sections of "Klinische Aufnahme" as the clinical account and reads them back from EHRbase. */
async function checkSubmit(administrator) {
  const client = new Client(readEnv().HOST_PORT);
  await client.demoLogin('klinik');
  const patientId = `SMOKE-${Date.now()}`;
  await client.post('/api/patients', { patientId, firstName: 'Smoke', lastName: 'Test', birthDate: '2000-01-01', gender: 'other' });
  const patient = await client.get(`/api/patients/${patientId}`);
  const form = (await client.get('/api/forms?summary=true')).find((entry) => entry.name === 'Klinische Aufnahme');
  const blocks = (await client.get(`/api/forms/${form.id}`)).canonical_json.extensions['watehr.composition'].pages.flatMap((page) => page.blocks);
  const parent = await client.post('/api/composition-sessions', { compositionFormId: form.id, ...context(patient), mode: 'create', forceNew: true });
  const fill = async (blockId, values) => {
    const block = blocks.find((entry) => entry.id === blockId);
    const session = await client.post('/api/form-sessions', { formId: block.formId, ...context(patient), mode: 'create', forceNew: true, compositionContext: { compositionSessionId: parent.id, blockId } });
    const place = `/api/composition-sessions/${parent.id}/blocks/${blockId}`;
    await (block.manualAdd ? client.post(`${place}/instances`, { childSessionId: session.id }) : client.put(place, { childSessionId: session.id }));
    const current = await client.get(`/api/form-sessions/${session.id}`);
    await client.patch(`/api/form-sessions/${session.id}`, { values: { ...current.values, ...values }, expectedRevision: current.revision });
  };
  await fill('form-demo_labor-befund', { zeit: '2026-01-02T08:00', untersuchung: 'Smoke-Test', befundstatus: 'at0038', werte: [
    { analyt: 'CRP', ergebnis: { magnitude: 12.5, unit: 'mg/l' }, referenz: 'unter 5' }, { analyt: 'Kreatinin', ergebnis: { magnitude: 0.9, unit: 'mg/dl' } }] });
  await fill('form-demo_diagnose-diagnose', { zeit: '2026-01-02T08:05', diagnose: 'Testdiagnose', status: 'at0026' });
  const { valid, issues } = await client.post(`/api/composition-sessions/${parent.id}/validate`);
  assert.notEqual(valid, false, JSON.stringify(issues));
  const transaction = await client.post(`/api/composition-sessions/${parent.id}/transaction`);
  const saved = await client.post(`/api/composition-sessions/transaction/${transaction.id}/commit`);
  assert.equal(saved.status, 'committed');
  assert.equal(saved.operations.length, 2, 'each section is a Composition of its own');

  const where = `WHERE e/ehr_id/value = '${patient.ehrId}'`;
  const analytes = await administrator.aql(`SELECT a/items[at0024]/value/value AS name, a/items[at0001]/value/magnitude AS value, a/items[at0001]/value/units AS unit FROM EHR e CONTAINS COMPOSITION c CONTAINS OBSERVATION o[openEHR-EHR-OBSERVATION.laboratory_test_result.v1] CONTAINS CLUSTER a[openEHR-EHR-CLUSTER.laboratory_test_analyte.v1] ${where}`);
  assert.deepEqual(analytes.sort((a, b) => a.name.localeCompare(b.name)), [{ name: 'CRP', value: 12.5, unit: 'mg/l' }, { name: 'Kreatinin', value: 0.9, unit: 'mg/dl' }]);
  const contributions = await administrator.aql(`SELECT o/data[at0001]/items[at0002]/value/value AS name FROM EHR e CONTAINS COMPOSITION c CONTAINS EVALUATION o[openEHR-EHR-EVALUATION.problem_diagnosis.v1] ${where}`);
  assert.deepEqual(contributions, [{ name: 'Testdiagnose' }]);
  const { widgets } = await administrator.get('/api/widgets');
  const { rows } = await client.post(`/api/widgets/${widgets.find((widget) => widget.name === 'CRP (mg/l)').id}/query`, context(patient));
  assert.deepEqual(rows.map((row) => row.Wert), [12.5], 'the widget shows what was just saved');
}

export async function smoke(args) {
  if (!readEnv() || !containers().length) throw new DemoError('There is no demo to check.', 'Start it with: npm run demo:start');
  try {
    await step('Services are healthy, only the app port is open', checkHealth);
    await step('Signing in', checkSignIn);
    const client = await admin();
    const original = await inventory(client);
    if (args.includes('--full') && original.patients.some((id) => id.startsWith('SMOKE-'))) throw new DemoError('An earlier check left a test patient, so there is no original state to compare with.', 'Run npm run demo:reset first.');
    await step('Demo content', () => checkContent(client));
    await step('Submit a form, read it back with AQL', () => checkSubmit(client));
    if (!args.includes('--full')) return console.log('\nThe demo works.');

    const before = await inventory(client);
    await stop();
    await start();
    await step('The restart added and lost nothing', async () => assert.deepEqual(await inventory(await admin()), before));
    const password = readEnv()[ACCOUNTS[0].secret];
    await reset();
    await step('The reset brought back the original state', async () => {
      const after = await inventory(await admin());
      assert.equal(after.uids.length, loadContent().documents.reduce((sum, document) => sum + document.parts.length, 0), 'every Composition exists once');
      assert.deepEqual({ ...after, uids: after.uids.length }, { ...original, uids: original.uids.length });
      assert.notEqual(readEnv()[ACCOUNTS[0].secret], password, 'and new credentials');
    });
    await step('The demo works after the reset', async () => { await checkHealth(); await checkSignIn(); });
    console.log('\nThe demo works, also after a restart and a reset.');
  } catch (error) {
    if (error.code === 'ERR_ASSERTION') throw new DemoError(`The check failed: ${error.message}`, 'npm run demo:logs shows the output of the containers.');
    throw error;
  }
}
