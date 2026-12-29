const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const userService = require('../../dist/services/userService');
const { demoAccountNames, readDemoProgress } = require('../../dist/services/demoMode');

/** A server with the accounts "demo", "klinik" and "chef". Only the environment decides what the demo offers. */
async function server(t, env) {
  const audit = [], sessions = [];
  const users = Object.fromEntries([['demo', 'ADMIN', 'active'], ['klinik', 'USER', 'active'], ['weg', 'USER', 'inactive'], ['chef', 'ADMIN', 'active']]
    .map(([username, role, status]) => [username, { id: 'id-' + username, username, displayName: 'Name ' + username, status, roles: [{ role }] }]));
  const before = { find: userService.findLocalUser, config: configService.getConfig, create: prisma.applicationSession.create, audit: prisma.auditEvent.create, env: { ...process.env } };
  const base = configService.getConfig();
  configService.getConfig = () => ({ ...base, userAuthMode: 'local', sessionCookieSecure: undefined });
  userService.findLocalUser = async (name) => users[name] || null;
  prisma.applicationSession.create = async ({ data }) => { sessions.push(data); return data; };
  prisma.auditEvent.create = async ({ data }) => { audit.push(data); return data; };
  for (const name of ['APP_ENV', 'ONEHR_DEMO_LOGIN', 'DATA_DIR']) { delete process.env[name]; if (env[name] !== undefined) process.env[name] = env[name]; }
  const http = await startTestServer();
  t.after(async () => {
    userService.findLocalUser = before.find; configService.getConfig = before.config; prisma.applicationSession.create = before.create; prisma.auditEvent.create = before.audit;
    for (const name of ['APP_ENV', 'ONEHR_DEMO_LOGIN', 'DATA_DIR']) { delete process.env[name]; if (before.env[name] !== undefined) process.env[name] = before.env[name]; }
    await http.close();
  });
  const get = async (path) => (await fetch(`${http.baseUrl}/api/auth${path}`)).json();
  const login = (username, headers = {}, body = JSON.stringify({ username })) => fetch(`${http.baseUrl}/api/auth/demo-login`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
  return { get, login, sessions, audit };
}

for (const [name, env] of Object.entries({
  'by default': {},
  'in production, even with the variable': { APP_ENV: 'production', ONEHR_DEMO_LOGIN: 'demo,klinik' },
  'without an environment, even with the variable': { ONEHR_DEMO_LOGIN: 'demo,klinik' },
  'in an ordinary TEST deployment': { APP_ENV: 'test' },
  'with an empty variable': { APP_ENV: 'test', ONEHR_DEMO_LOGIN: ' , ' },
})) {
  test(`no sign-in without a password ${name}`, async (t) => {
    const { get, login, sessions } = await server(t, env);
    assert.equal('demo' in await get('/config'), false);
    assert.equal('demo' in await get('/me'), false);
    const response = await login('demo');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.deepEqual(sessions, []);
  });
}

test('the demo signs in the named accounts and nobody else', async (t) => {
  const { get, login, sessions, audit } = await server(t, { APP_ENV: 'test', ONEHR_DEMO_LOGIN: 'demo, klinik,weg,fehlt' });
  assert.equal((await get('/me')).demo, true);
  assert.deepEqual((await get('/config')).demo, { ready: false, done: 0, total: 0, accounts: [{ username: 'demo', displayName: 'Name demo', admin: true }, { username: 'klinik', displayName: 'Name klinik', admin: false }] });

  const response = await login('klinik');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).roles, ['USER'], 'the account keeps its own rights');
  assert.doesNotMatch(response.headers.get('set-cookie'), /Secure/);
  assert.match(response.headers.get('set-cookie'), /^forms_session=.+; HttpOnly; Path=\/; SameSite=Lax/);
  assert.match((await login('demo', { Origin: 'https://name-3001.app.github.dev' })).headers.get('set-cookie'), /; Secure$/);
  assert.deepEqual(audit.map((entry) => [entry.actorUserId, entry.action, entry.metadata.source]), [['id-klinik', 'auth.login.success', 'demo'], ['id-demo', 'auth.login.success', 'demo']]);

  for (const username of ['chef', 'weg', 'fehlt', 'DEMO', '']) assert.equal((await login(username)).status, 404, username);
  // What a form on another website could send without the browser asking first.
  assert.equal((await login('demo', { 'Content-Type': 'text/plain' })).status, 404);
  assert.equal(sessions.length, 2);
});

test('progress of the demo data comes from the record the seeding writes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onehr-demo-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const write = (...lines) => writeFileSync(join(dir, 'demo-seed.jsonl'), lines.join('\n'));
  assert.deepEqual(readDemoProgress(dir), { ready: false, done: 0, total: 0 });
  write('{"firstDay":"2026-12-29","total":3}', '{"key":"a","uids":["1"]}', '{"key":"b","ui');
  assert.deepEqual(readDemoProgress(dir), { ready: false, done: 1, total: 3 });
  write('{"total":3}', '{"key":"a"}', '{"key":"a"}', '{"key":"b"}', '{"key":"c"}', '{"complete":"abc"}', '');
  assert.deepEqual(readDemoProgress(dir), { ready: true, done: 3, total: 3 });
  assert.deepEqual(demoAccountNames({ APP_ENV: 'test', ONEHR_DEMO_LOGIN: 'a, b' }), ['a', 'b']);
});
