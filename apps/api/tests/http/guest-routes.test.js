const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const prisma = require('../../dist/db/prisma').default;
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');

const TOKEN = 'a'.repeat(43);
const form = {
  id: 'f1', name: 'Schmerzfragebogen', version: '1', schemaVersion: '1.0', sourceTemplates: [], bindings: {}, locales: { en: {} },
  layout: { type: 'form', children: [{ type: 'input-text', id: 'schmerz', label: 'Wie stark sind Ihre Schmerzen?', required: true }] },
};

/** One session in memory, written the way formSessionService writes it. */
function installSessionStore(t, overrides = {}) {
  let row = {
    id: 's1', formId: 'f1', formVersion: '1', mode: 'create', patientId: 'MRN-4711', patientNamespace: null, userId: 'u-doctor', authMode: 'local',
    status: 'in_progress', lifecycleState: 'new', values: { schmerz: '' }, runtimeContext: {}, validation: [], revision: 3,
    createdAt: new Date('2026-12-24T09:00:00Z'), updatedAt: new Date('2026-12-24T09:00:00Z'), ...overrides,
  };
  const original = { find: prisma.formSession.findUnique, update: prisma.formSession.update, form: prisma.form.findUnique, patientFirst: prisma.patient.findFirst, patientMany: prisma.patient.findMany, patientUnique: prisma.patient.findUnique, audit: prisma.auditEvent.create };
  const audits = [];
  prisma.formSession.findUnique = async ({ where }) => (where.id === row.id ? structuredClone(row) : null);
  prisma.formSession.update = async ({ where, data }) => {
    if (where.id !== row.id || (where.revision !== undefined && where.revision !== row.revision)) throw Object.assign(new Error('gone'), { code: 'P2025' });
    const { revision, ...rest } = data;
    row = { ...row, ...structuredClone(rest), revision: revision?.increment ? row.revision + revision.increment : row.revision, updatedAt: new Date() };
    return structuredClone(row);
  };
  prisma.form.findUnique = async ({ where }) => (where.id === 'f1' ? { id: 'f1', name: form.name, version: '1', canonical_json: form } : null);
  prisma.patient.findFirst = async () => null;
  prisma.patient.findMany = async () => [];
  prisma.patient.findUnique = async () => null;
  prisma.auditEvent.create = async ({ data }) => { audits.push(data); return data; };
  t.after(() => Object.assign(prisma.formSession, { findUnique: original.find, update: original.update }) && Object.assign(prisma.form, { findUnique: original.form }) && Object.assign(prisma.patient, { findFirst: original.patientFirst, findMany: original.patientMany, findUnique: original.patientUnique }) && Object.assign(prisma.auditEvent, { create: original.audit }));
  return { row: () => row, audits };
}

async function installProvider(t) {
  const completed = [];
  await pluginRegistry.register({
    manifest: { id: 'test-guest', version: '1.0.0', apiVersion: '1.0', name: 'Test', extensionPoints: ['guestAccess'], permissions: [] },
    activate(context) {
      context.registerGuestAccessProvider({
        id: 'test-guest', displayName: 'Test',
        resolve: async (token) => (token === TOKEN && !completed.includes(token) ? { sessionId: 's1', expiresAt: '2026-12-31T00:00:00.000Z', intro: 'Bitte ausfüllen.', organisation: 'Praxis Muster' } : undefined),
        complete: async (token) => { completed.push(token); },
      });
    },
  });
  t.after(() => pluginRegistry.unregister('test-guest'));
  return completed;
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('a valid code opens exactly its form, without the patient, until it is sent', async (t) => {
  const store = installSessionStore(t);
  const completed = await installProvider(t);
  const server = await startTestServer();
  t.after(() => server.close());
  const url = (path = '') => `${server.baseUrl}/api/guest/${TOKEN}${path}`;

  const opened = await fetch(url());
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get('cache-control'), 'no-store');
  const body = await opened.json();
  assert.deepEqual([body.title, body.organisation, body.intro, body.revision], ['Schmerzfragebogen', 'Praxis Muster', 'Bitte ausfüllen.', 3]);
  assert.ok(!JSON.stringify(body).includes('MRN-4711') && !JSON.stringify(body).includes('u-doctor'), 'nothing about the patient or the doctor');

  const saved = await fetch(url('/values'), json('PUT', { values: { schmerz: 'mittel' }, revision: 3 }));
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { revision: 4 });
  assert.equal(store.row().values.schmerz, 'mittel');
  assert.equal((await fetch(url('/values'), json('PUT', { values: { schmerz: 'x' }, revision: 3 }))).status, 409, 'an outdated copy does not overwrite');

  const incomplete = await fetch(url('/submit'), json('POST', { values: { schmerz: '' }, revision: 4 }));
  assert.equal(incomplete.status, 422);
  const problems = await incomplete.json();
  assert.equal(problems.issues[0].path, 'schmerz');
  assert.equal(completed.length, 0);

  const sent = await fetch(url('/submit'), json('POST', { values: { schmerz: 'stark' }, revision: problems.revision }));
  assert.equal(sent.status, 200);
  assert.equal(store.row().status, 'ready', 'waits for the team; nothing goes to EHRbase yet');
  assert.deepEqual(completed, [TOKEN]);
  assert.equal(store.audits[0].action, 'guest.submitted');
  assert.equal((await fetch(url())).status, 404, 'the code is used up');
});

test('closed forms and unknown codes say so, and guessing is slowed down', async (t) => {
  installSessionStore(t, { status: 'submitted' });
  await installProvider(t);
  const server = await startTestServer();
  t.after(() => server.close());
  assert.equal((await fetch(`${server.baseUrl}/api/guest/${TOKEN}`)).status, 410);
  const wrong = await fetch(`${server.baseUrl}/api/guest/${'b'.repeat(43)}`);
  assert.equal(wrong.status, 404);
  assert.match((await wrong.json()).error, /ungültig, abgelaufen/);
  let answer;
  for (let i = 0; i < 40 && answer?.status !== 429; i += 1) answer = await fetch(`${server.baseUrl}/api/guest/c${i}`);
  assert.equal(answer.status, 429);
  assert.ok(Number(answer.headers.get('retry-after')) > 0);
  assert.equal((await fetch(`${server.baseUrl}/api/guest/${TOKEN}`)).status, 410, 'whoever holds a real link is not shut out by the guessing of others at the same address');
});

test('a guest neither sees nor changes what the form does not show or let them edit', async (t) => {
  const fields = form.layout.children;
  form.layout.children = [...fields,
    { type: 'input-text', id: 'diagnose', label: 'Diagnose', readOnly: true },
    { type: 'input-text', id: 'intern', label: 'Intern', alwaysHidden: true }];
  t.after(() => { form.layout.children = fields; });
  const store = installSessionStore(t, { values: { schmerz: '', diagnose: 'M54.5', intern: 'Verdacht', altlast: 'x' } });
  await installProvider(t);
  const server = await startTestServer();
  t.after(() => server.close());
  const url = `${server.baseUrl}/api/guest/${TOKEN}`;
  const opened = await fetch(url);
  assert.deepEqual((await opened.json()).values, { schmerz: '', diagnose: 'M54.5' });
  assert.equal(opened.headers.get('x-frame-options'), 'DENY');
  assert.equal(opened.headers.get('referrer-policy'), 'no-referrer');

  const body = '{"revision":3,"values":{"schmerz":"stark","diagnose":"Z00","intern":"weg","fremd":1,"__proto__":{"admin":true}}}';
  assert.equal((await fetch(`${url}/values`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body })).status, 200);
  assert.deepEqual(store.row().values, { schmerz: 'stark', diagnose: 'M54.5', intern: 'Verdacht', altlast: 'x' });
  assert.equal({}.admin, undefined);
});

test('a guest may search the code lists of the form, and no others', async (t) => {
  const list = { id: 'orte', label: 'Orte', providerId: 'test-terms', bindingId: 'urn:orte', bindingVersion: '1' };
  const fields = form.layout.children;
  form.layout.children = [...fields,
    { type: 'input-text', id: 'ort', label: 'Wo?', codeMappings: { enabled: true, terminologies: [list] } },
    { type: 'input-text', id: 'intern', label: 'Intern', alwaysHidden: true, codeMappings: { enabled: true, terminologies: [{ ...list, id: 'geheim', bindingId: 'urn:geheim' }] } }];
  t.after(() => { form.layout.children = fields; });
  installSessionStore(t);
  await installProvider(t);
  const asked = [];
  const { terminologyProviderRegistry } = require('../../dist/services/terminologyProviderRegistry');
  const get = terminologyProviderRegistry.get;
  terminologyProviderRegistry.get = (id) => (id === 'test-terms' ? {
    id, displayName: 'Test', capabilities: ['search', 'validate'],
    search: async (input) => { asked.push(input); return [{ namespace: 'urn:x', code: 'KNIE', display: 'Knie' }]; },
    validate: async ({ code }) => ({ status: code === 'KNIE' ? 'valid' : 'invalid' }),
  } : undefined);
  t.after(() => { terminologyProviderRegistry.get = get; });
  const server = await startTestServer();
  t.after(() => server.close());
  const ask = (path, params, token = TOKEN) => fetch(`${server.baseUrl}/api/guest/${token}/terminology/${path}?${new URLSearchParams(params)}`);
  const own = { provider: 'test-terms', bindingId: 'urn:orte', bindingVersion: '1' };

  const found = await ask('search', { ...own, query: '', limit: '100000' });
  assert.equal(found.status, 200);
  assert.deepEqual((await found.json()).map((concept) => concept.code), ['KNIE']);
  assert.equal(asked[0].limit, 50, 'not the whole catalogue at once');
  assert.deepEqual(await (await ask('validate', { ...own, code: 'ARM' })).json(), { status: 'invalid' });

  for (const other of [{ ...own, bindingId: 'urn:geheim' }, { ...own, bindingId: 'urn:andere' }, { provider: 'test-terms' }, { ...own, namespace: 'http://snomed.info/sct' }, { ...own, provider: 'x' }]) {
    assert.equal((await ask('search', { ...other, query: 'a' })).status, 403);
  }
  // 429 when the test above has already used up the attempts of this address.
  assert.ok([404, 429].includes((await ask('search', { ...own, query: 'a' }, 'b'.repeat(43))).status), 'an unknown link opens nothing');
  assert.equal(asked.length, 1);
});

test('a result the form calculates is taken from the guest, a prefilled read-only value is not', () => {
  const { guestValues } = require('../../dist/routes/guestRoutes');
  const layout = { type: 'form', children: [
    { type: 'input-number', id: 'frage', label: 'Frage' },
    { type: 'input-number', id: 'score', label: 'Score', readOnly: true, required: true },
    { type: 'input-number', id: 'ampel', label: 'Ampel', alwaysHidden: true },
    { type: 'input-text', id: 'diagnose', label: 'Diagnose', readOnly: true }] };
  const formScript = { source: `
    // form.computed("diagnose", { dependsOn: [] });
    /* form.computed('diagnose', {}) */
    form.computed("score", { dependsOn: ["frage"], calculate: ({ frage }) => frage });
    form
      .computed('ampel', { dependsOn: ["score"], calculate: () => 1 });` };
  const stored = { frage: 1, score: 1, diagnose: 'M54.5' };
  const sent = { frage: 3, score: 3, ampel: 1, diagnose: 'Z00' };
  assert.deepEqual(guestValues({ layout, locales: {}, formScript }, stored, sent), { frage: 3, score: 3, ampel: 1, diagnose: 'M54.5' });
  assert.deepEqual(guestValues({ layout, locales: {} }, stored, sent), { frage: 3, score: 1, diagnose: 'M54.5' });
});
