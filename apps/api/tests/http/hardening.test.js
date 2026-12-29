const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const userAuthService = require('../../dist/services/userAuthService');
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');
const { invalidSettingValue } = require('../../dist/routes/pluginRoutes');
const { AttemptLimiter } = require('../../dist/middleware/attemptLimiter');

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('the brake forgets after its window and never grows without bound', () => {
  let now = 0;
  const limiter = new AttemptLimiter(2, 1000, 3, () => now);
  limiter.fail('a'); assert.equal(limiter.blocked('a'), false);
  limiter.fail('a'); assert.equal(limiter.blocked('a'), true);
  assert.equal(limiter.retryAfter('a'), 1);
  now = 1001; assert.equal(limiter.blocked('a'), false);
  for (let i = 0; i < 50; i += 1) limiter.fail(`k${i}`);
  assert.ok(limiter.failures.size <= 3);
});

test('guessing a password is stopped for that user name only, not for colleagues at the same address', async (t) => {
  const auth = installTestAuth();
  const login = userAuthService.loginLocal;
  let checked = 0;
  userAuthService.loginLocal = async (username, password) => {
    checked += 1;
    if (password !== 'right') throw new userAuthService.UserAuthError(401, 'no');
    return { cookie: 'x=y', context: { principal: { userId: username, subject: username, issuer: 'test', authSource: 'local', roles: [], permissions: [] }, sessionId: 's' } };
  };
  const server = await startTestServer();
  t.after(async () => { userAuthService.loginLocal = login; auth.restore(); await server.close(); });
  const attempt = (username, password) => post(`${server.baseUrl}/api/auth/login`, { username, password });
  for (let i = 0; i < 10; i += 1) assert.equal((await attempt('anna', 'wrong')).status, 401);
  const stopped = await attempt(' ANNA ', 'right');
  assert.equal(stopped.status, 429, 'spelling the name differently does not help');
  assert.ok(Number(stopped.headers.get('retry-after')) > 0);
  assert.equal(checked, 10, 'the password is not even looked at');
  assert.equal((await attempt('ben', 'right')).status, 200);
});

test('every answer carries the protective headers, and forms under /embed stay embeddable', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const headers = async (path) => (await fetch(server.baseUrl + path)).headers;
  const health = await headers('/api/health');
  assert.deepEqual(['x-content-type-options', 'x-frame-options', 'cache-control', 'x-powered-by'].map((name) => health.get(name)), ['nosniff', 'SAMEORIGIN', 'no-store', null]);
  assert.equal((await headers('/embed/forms/1')).get('x-frame-options'), null);
  assert.equal((await headers('/p/abc')).get('x-frame-options'), 'DENY');
  assert.match((await headers('/api/guest/abc')).get('content-security-policy'), /frame-ancestors 'none'/);
});

test('plugin settings are checked against what the plugin declared', () => {
  const properties = {
    url: { type: 'string', format: 'uri', title: 'Adresse' }, mail: { type: 'string', format: 'email' }, on: { type: 'boolean' },
    mode: { type: 'string', enum: ['a', 'b'] }, head: { type: 'object', properties: { site: { type: 'string', format: 'uri', title: 'Seite' } } },
  };
  const check = (values) => invalidSettingValue(properties, values);
  assert.equal(check({ url: 'https://x.example/hook', mail: 'a@b.de', on: true, mode: 'a', head: { site: '' } }), undefined);
  assert.equal(check({ url: '' }), undefined, 'empty means not set');
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@x.example', 42]) assert.match(check({ url }), /Adresse/, String(url));
  for (const bad of [{ mail: 'a@b.de\nBcc: x@y.de' }, { on: 'yes' }, { mode: 'c' }, { head: [] }, { head: { site: 'ftp://x' } }]) assert.ok(check(bad), JSON.stringify(bad));
});

test('plugin actions and views obey the server: rights, ownership, closed forms, no made-up patient', async (t) => {
  const auth = installTestAuth();
  const config = configService.getConfig;
  const seen = [];
  const note = (name) => (context) => { seen.push([name, context]); return { message: name }; };
  await pluginRegistry.register({
    manifest: { id: 'test-ui', version: '1.0.0', apiVersion: '1.0', name: 'Test', extensionPoints: ['ui', 'settings', 'runtime'], permissions: ['patient:read'] },
    activate(context) {
      context.registerSettingsPanel({ key: 'test-ui', panelId: 'test-ui', label: 'Test', scope: 'global', actionId: 'ui.check' });
      context.registerAction('ui.check', note('check'));
      context.registerAction('ui.internal', note('internal'));
      context.registerView({ key: 'test-ui-page', viewId: 'ui.page', label: 'Seite', slot: 'plugin', render: () => ({ blocks: [] }), actions: { 'ui.clear': note('clear') } });
      context.registerView({ key: 'test-ui-form', viewId: 'ui.form', label: 'Formular', slot: 'session', render: (action) => { seen.push(['form', action]); return { html: '<p>Hallo</p>' }; },
        actions: { 'ui.change': note('change'), 'ui.print': { run: note('print'), readsOnly: true } } });
    },
  });
  const original = { session: prisma.formSession.findUnique, form: prisma.form.findUnique };
  const session = { id: 's1', formId: 'f1', patientId: 'P1', patientNamespace: null, userId: 'test-user', mode: 'create', status: 'in_progress' };
  prisma.formSession.findUnique = async ({ where }) => (where.id === 's1' ? { ...session } : null);
  prisma.form.findUnique = async () => ({ id: 'f1', version: '2', name: 'Echt', canonical_json: { layout: { type: 'form' } } });
  const server = await startTestServer();
  t.after(async () => { Object.assign(prisma.formSession, { findUnique: original.session }); Object.assign(prisma.form, { findUnique: original.form }); pluginRegistry.unregister('test-ui'); auth.restore(); configService.getConfig = config; await server.close(); });
  const run = (actionId, body = {}) => post(`${server.baseUrl}/api/plugins/actions/test-ui/${actionId}`, body);

  auth.asAnonymous();
  assert.equal((await run('ui.form', { sessionId: 's1' })).status, 401);
  auth.asUser(['form.execute']);
  for (const id of ['ui.check', 'ui.page', 'ui.clear']) assert.equal((await run(id)).status, 403, `${id} is for administrators`);
  assert.equal((await run('ui.internal')).status, 404, 'an action that was never declared cannot be reached');
  assert.equal((await run('ui.form')).status, 400, 'a view next to a form needs a form');
  assert.equal(seen.length, 0);

  const drawn = await run('ui.form', { sessionId: 's1', formId: 'other', patientId: 'P2', form: { name: 'Gefälscht' }, input: { a: 1 }, metadata: { status: 'submitted', mode: 'view', patient: { lastName: 'Erfunden' }, pluginSettings: { x: 1 } } });
  assert.deepEqual((await drawn.json()).view, { html: '<p>Hallo</p>' });
  const context = seen[0][1];
  assert.deepEqual([context.formId, context.patientId, context.form.name, context.metadata.status, context.metadata.mode, context.metadata.patient, context.input], ['f1', 'P1', 'Echt', 'in_progress', 'create', undefined, { a: 1 }]);
  assert.equal(context.metadata.pluginSettings.x, undefined);

  session.status = 'submitted';
  assert.equal((await run('ui.change', { sessionId: 's1' })).status, 409);
  assert.equal((await run('ui.print', { sessionId: 's1' })).status, 200);
  session.userId = 'someone-else';
  assert.equal((await run('ui.print', { sessionId: 's1' })).status, 403);
  assert.equal((await run('ui.print', { sessionId: 'gone' })).status, 404);

  auth.asAdmin();
  // Without a session nothing is known about a patient, and `metadata` is never taken from the caller.
  assert.equal((await run('ui.clear', { patientId: 'P2', metadata: { patient: { lastName: 'Erfunden' }, ehrId: 'ehr-2', status: 'draft' }, input: { a: 1 } })).status, 200);
  const [, cleared] = seen.at(-1);
  assert.deepEqual([cleared.patientId, cleared.input, Object.keys(cleared.metadata).sort()], [undefined, { a: 1 }, ['authSource', 'pluginSettings']]);
});

test('no markup can run script in the app, and form scripts have no way out', async (t) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-web-'));
  fs.mkdirSync(path.join(dist, 'assets'));
  for (const file of ['index.html', 'plugin-frame.html', 'assets/formScript.worker-1.js']) fs.writeFileSync(path.join(dist, file), '/* x */');
  const before = process.env.WEB_DIST_DIR;
  process.env.WEB_DIST_DIR = dist;
  const server = await startTestServer();
  t.after(async () => {
    if (before === undefined) delete process.env.WEB_DIST_DIR; else process.env.WEB_DIST_DIR = before;
    await server.close(); fs.rmSync(dist, { recursive: true });
  });
  const policy = async (file) => { const response = await fetch(server.baseUrl + file); assert.equal(response.status, 200, file); return response.headers.get('content-security-policy'); };
  const page = await policy('/plugins');
  assert.match(page, /script-src 'self';/);
  assert.doesNotMatch(page, /unsafe/);
  assert.match(await policy('/p/abc'), /script-src 'self';.*frame-ancestors 'none'/);
  assert.match(await policy('/assets/formScript.worker-1.js'), /^default-src 'none'; script-src 'self' blob:$/, 'no connect-src, no unsafe-eval');
  assert.match(await policy('/plugin-frame.html'), /^sandbox allow-scripts; default-src 'none'/, 'never runs under the address of onEHR');
});

test('a body of 50 MB is only read for someone who may import it', async (t) => {
  const auth = installTestAuth();
  const server = await startTestServer();
  t.after(async () => { auth.restore(); await server.close(); });
  // Not JSON: whoever reads it answers 400, whoever checks the rights first does not.
  const send = async (path) => (await fetch(server.baseUrl + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `{"broken": ${'x'.repeat(200_000)}` })).status;
  const paths = ['/api/forms/import/bundle', '/api/forms/import/bundle/plan', '/api/forms/import/full', '/api/templates/import', '/api/terminology/import'];
  const all = async () => [...new Set(await Promise.all(paths.map(send)))];
  auth.asAnonymous();
  assert.deepEqual(await all(), [401]);
  auth.asUser(['form.execute', 'terminology.manage']);
  assert.deepEqual(await all(), [403], 'a terminology also needs the right to publish it');
  auth.asUser(['form.design', 'terminology.manage', 'terminology.publish']);
  assert.deepEqual(await all(), [400]);
});

test('forms and answers may have up to 5 MB, for those who may save them', async (t) => {
  const auth = installTestAuth();
  const server = await startTestServer();
  t.after(async () => { auth.restore(); await server.close(); });
  // Not JSON either: 400 means it was read to the end.
  const send = async ([method, path], size) => {
    const response = await fetch(server.baseUrl + path, { method, headers: { 'Content-Type': 'application/json' }, body: `{"broken": ${'x'.repeat(size)}` });
    return [response.status, (await response.json()).error];
  };
  const statuses = async (requests, size) => [...new Set((await Promise.all(requests.map((request) => send(request, size)))).map(([status]) => status))];
  const forms = [['POST', '/api/forms'], ['PUT', '/api/forms/f1'], ['POST', '/api/forms/f1/script/check'], ['PUT', '/api/mappings/templates/t1/plan']];
  const answers = [['POST', '/api/form-sessions'], ['PATCH', '/api/form-sessions/s1'], ['POST', '/api/form-sessions/s1/provider/submit'], ['POST', '/api/composition-sessions'], ['POST', '/api/form-launches'], ['POST', '/api/plugins/actions/p/a']];

  auth.asAnonymous();
  assert.deepEqual(await statuses([...forms, ...answers], 300_000), [401]);
  auth.asUser(['form.execute']);
  assert.deepEqual(await statuses(forms, 300_000), [403], 'refused before it is read');
  assert.deepEqual(await statuses(answers, 300_000), [400]);
  auth.asUser(['form.design']);
  assert.deepEqual(await statuses(forms, 300_000), [400]);
  assert.deepEqual(await statuses(answers, 300_000), [403]);

  // Beyond the limit people learn what is wrong.
  auth.asUser(['form.design', 'form.execute']);
  assert.deepEqual(await statuses([...forms, ...answers], 5_300_000), [413]);
  assert.match((await send(forms[0], 5_300_000))[1], /Formular ist größer als 5 MB.*aufteilen/);
  assert.match((await send(answers[1], 5_300_000))[1], /Angaben sind zusammen größer als 5 MB/);

  // Nothing changes for other addresses, above all not for visitors without an account.
  assert.deepEqual(await send(['PUT', '/api/guest/abc/values'], 110_000), [413, 'Die Angaben sind zu lang. Bitte kürzen.']);
  assert.deepEqual(await statuses([['POST', '/api/auth/login'], ['POST', '/api/widgets'], ['POST', '/api/plugins/settings/p']], 110_000), [413]);
});

test('a form of 300 kB is saved as it is', async (t) => {
  const prisma = require('../../dist/db/prisma').default;
  const auth = installTestAuth();
  const server = await startTestServer();
  const before = { findUnique: prisma.form.findUnique, update: prisma.form.update, updateMany: prisma.form.updateMany, transaction: prisma.$transaction };
  t.after(async () => { Object.assign(prisma.form, { findUnique: before.findUnique, update: before.update, updateMany: before.updateMany }); prisma.$transaction = before.transaction; auth.restore(); await server.close(); });
  auth.asUser(['form.design']);
  const children = Array.from({ length: 1_000 }, (_, index) => ({ type: 'input-text', id: `feld_${index}`, name: `feld_${index}`, label: `Feld ${index}`, description: 'x'.repeat(200) }));
  const definition = { id: 'f1', name: 'Groß', version: '1.0.0', locales: {}, bindings: {}, sourceTemplates: [], layout: { type: 'form', children } };
  assert.ok(JSON.stringify(definition).length > 290_000);
  let row = { id: 'f1', name: 'Groß', version: '1.0.0', status: 'draft', parent_id: null, kind: 'form', canonical_json: { ...definition, layout: { type: 'form', children: [] }, revision: 1 } };
  Object.assign(prisma.form, {
    findUnique: async () => row,
    update: async ({ data }) => { row = { ...row, ...data }; return row; },
    updateMany: async ({ data }) => { row = { ...row, ...data }; return { count: 1 }; },
  });
  prisma.$transaction = async (work) => (typeof work === 'function' ? work(prisma) : Promise.all(work));
  const response = await fetch(`${server.baseUrl}/api/forms/f1`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(definition) });
  assert.equal(response.status, 200, await response.clone().text().then((body) => body.slice(0, 300)));
  assert.equal(row.canonical_json.layout.children.length, 1_000);
});
