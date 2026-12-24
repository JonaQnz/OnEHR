const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const userService = require('../../dist/services/userService');

/** A server with local accounts, one person and an in-memory session table. */
async function localServer(t, config = {}) {
  const state = { sessions: new Map(), audit: [] };
  const user = { id: 'u1', username: 'anna', status: 'active', roles: [{ role: 'USER' }], identities: [] };
  const originals = { session: { ...prisma.applicationSession }, audit: prisma.auditEvent.create, verify: userService.verifyLocalPassword, config: configService.getConfig };
  const base = configService.getConfig();
  configService.getConfig = () => ({ ...base, userAuthMode: 'local', sessionCookieSecure: undefined, ...config });
  userService.verifyLocalPassword = async (username, password) => (password === 'right'
    ? { userId: user.id, subject: username, issuer: 'forms:local', authSource: 'local', roles: ['USER'], permissions: [] } : null);
  prisma.applicationSession.create = async ({ data }) => { state.sessions.set(data.id, { ...data, revokedAt: null, user }); return data; };
  prisma.applicationSession.findUnique = async ({ where }) => state.sessions.get(where.id) || null;
  prisma.applicationSession.update = async () => ({});
  prisma.applicationSession.updateMany = async ({ where, data }) => { Object.assign(state.sessions.get(where.id) || {}, data); return { count: 1 }; };
  prisma.auditEvent.create = async ({ data }) => { state.audit.push(data); return data; };
  const server = await startTestServer();
  t.after(async () => {
    for (const name of ['create', 'findUnique', 'update', 'updateMany']) prisma.applicationSession[name] = originals.session[name];
    prisma.auditEvent.create = originals.audit; userService.verifyLocalPassword = originals.verify; configService.getConfig = originals.config;
    await server.close();
  });
  const login = async (headers = {}) => {
    const response = await fetch(`${server.baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ username: 'anna', password: 'right' }) });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    return { cookie, token: decodeURIComponent(cookie.match(/^forms_session=([^;]+)/)[1]) };
  };
  const signedIn = async (token) => (await (await fetch(`${server.baseUrl}/api/auth/me`, { headers: { Cookie: `forms_session=${token}` } })).json()).authenticated;
  return { server, state, login, signedIn };
}

test('the database and the audit log never hold what is in the cookie', async (t) => {
  const { server, state, login, signedIn } = await localServer(t);
  const { token } = await login();
  const [stored] = state.sessions.keys();
  assert.equal(await signedIn(token), true);
  assert.equal(await signedIn(stored), false, 'what the database shows signs nobody in');

  await fetch(`${server.baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: `forms_session=${token}` } });
  assert.deepEqual(state.audit.map((event) => [event.action, event.resourceId]), [['auth.login.success', stored], ['auth.logout', stored]], 'login and logout can still be matched');
  assert.ok(!JSON.stringify([...state.sessions.keys(), ...state.audit]).includes(token));
  assert.equal(await signedIn(token), false);
});

test('a session stored by an earlier version, with the token itself as its id, is over', async (t) => {
  const { state, login, signedIn } = await localServer(t);
  await login();
  const [stored] = state.sessions.keys();
  state.sessions.set('old-raw-token', { ...state.sessions.get(stored), id: 'old-raw-token' });
  assert.equal(await signedIn('old-raw-token'), false);
});

test('the cookie requires HTTPS as soon as the browser uses it, unless the server says otherwise', async (t) => {
  const https = { Origin: 'https://onehr.example' };
  const http = { Origin: 'http://onehr.example' };
  await t.test('not set', async (inner) => {
    const { login } = await localServer(inner);
    assert.match((await login(https)).cookie, /; HttpOnly; Path=\/; SameSite=Lax; Secure$/);
    assert.doesNotMatch((await login(http)).cookie, /Secure/, 'the browser would throw such a cookie away');
    assert.doesNotMatch((await login()).cookie, /Secure/);
  });
  await t.test('true', async (inner) => {
    const { login } = await localServer(inner, { sessionCookieSecure: true });
    assert.match((await login(http)).cookie, /; Secure$/);
  });
  await t.test('false', async (inner) => {
    const { login } = await localServer(inner, { sessionCookieSecure: false });
    assert.doesNotMatch((await login(https)).cookie, /Secure/);
  });
});

test('SESSION_COOKIE_SECURE is only decided by true and false', () => {
  assert.deepEqual(['true', ' TRUE ', 'false', '', undefined, 'maybe'].map(configService.optionalBoolean), [true, true, false, undefined, undefined, undefined]);
});
