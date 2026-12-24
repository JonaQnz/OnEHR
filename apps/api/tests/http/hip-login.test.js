const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const { startTestServer } = require('../support/httpServer');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const plugins = require('../../dist/plugins/pluginRegistry');

const SYSTEM = { username: 'system-account', password: 'stored-for-the-server' };
const INVALID = { error: 'invalid_grant', error_description: 'Invalid user credentials' };

/** onEHR signing in through a Keycloak that knows the server's own account and one person. */
async function hipServer(t, connection = {}) {
  const state = { asked: [], audit: [], answer: undefined };
  const keycloak = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; }).on('end', () => {
      const form = Object.fromEntries(new URLSearchParams(body));
      state.asked.push(form);
      const known = form.grant_type === 'client_credentials' || (form.username === SYSTEM.username && form.password === SYSTEM.password) || (form.username === 'anna' && form.password === 'right');
      const [status, data] = state.answer || (known ? [200, { access_token: 'opaque', expires_in: 60 }] : [401, INVALID]);
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    });
  });
  await new Promise((done) => { keycloak.listen(0, '127.0.0.1', done); });
  const originalConfig = configService.getConfig; const originalConnection = configService.getActiveEhrbaseConnection;
  const hip = { id: 'hip', name: 'HIP', url: 'https://ehr.example', authPlugin: 'hip-keycloak', keycloakBaseUrl: `http://127.0.0.1:${keycloak.address().port}`, keycloakRealm: 'r', keycloakClientId: 'c', ...SYSTEM, ...connection };
  configService.getConfig = () => ({ ...originalConfig(), userAuthMode: 'hip', activeEhrbaseConnectionId: 'hip', ehrbaseConnections: [hip] });
  configService.getActiveEhrbaseConnection = () => hip;
  await plugins.loadPluginPackage('formbuilder-plugin-hip');
  const user = { id: 'u1', status: 'active', displayName: 'Anna', roles: [{ role: 'USER' }], identities: [] };
  const originals = { identityLink: prisma.identityLink.findUnique, session: prisma.applicationSession.create, audit: prisma.auditEvent.create, transaction: prisma.$transaction };
  prisma.identityLink.findUnique = async () => ({ id: 'l1', user });
  prisma.applicationSession.create = async ({ data }) => data;
  prisma.auditEvent.create = async ({ data }) => { state.audit.push(data); return data; };
  prisma.$transaction = async (work) => work({ identityLink: { update: async () => ({}) }, applicationUser: { update: async () => user }, auditEvent: { create: async () => ({}) } });
  const server = await startTestServer();
  t.after(async () => {
    configService.getConfig = originalConfig; configService.getActiveEhrbaseConnection = originalConnection;
    prisma.identityLink.findUnique = originals.identityLink; prisma.applicationSession.create = originals.session;
    prisma.auditEvent.create = originals.audit; prisma.$transaction = originals.transaction;
    await plugins.unloadPluginPackage('formbuilder-plugin-hip'); await server.close(); keycloak.close();
  });
  const login = async (body) => {
    const response = await fetch(`${server.baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, cookie: response.headers.get('set-cookie'), body: await response.json() };
  };
  return { login, state, user, hip };
}

test('nobody signs in with the account the server itself uses', async (t) => {
  const { login, state } = await hipServer(t);
  for (const body of [{}, { username: '', password: '' }, { username: SYSTEM.username, password: '' }, { username: '', password: 'x' }, { username: '  ', password: ' ' }]) {
    const result = await login(body);
    assert.notEqual(result.status, 200, JSON.stringify(body));
    assert.equal(result.cookie, null, JSON.stringify(body));
  }
  assert.ok(state.asked.every((form) => form.password !== SYSTEM.password), 'the stored password never stands in for a missing one');
  assert.equal((await login({ username: 'anna', password: 'wrong' })).status, 401);
  assert.equal((await login({ username: 'anna', password: 'right' })).status, 200);
});

test('a connection that signs the server in without a user still checks the password of a person', async (t) => {
  const { login, state } = await hipServer(t, { keycloakGrantType: 'client_credentials' });
  assert.equal((await login({ username: 'anna', password: 'wrong' })).status, 401);
  assert.equal(state.asked.at(-1).grant_type, 'password');
  assert.equal((await login({ username: 'anna', password: 'right' })).status, 200);
});

test('a Keycloak that does not answer is not a wrong password and locks nobody out', async (t) => {
  const { login, state } = await hipServer(t);
  for (const [status, data] of [[503, {}], [404, {}], [401, { error: 'invalid_client' }], [400, { error: 'unauthorized_client', error_description: 'secret-host.internal' }]]) {
    state.answer = [status, data];
    for (let i = 0; i < 4; i += 1) {
      const result = await login({ username: 'anna', password: 'right' });
      assert.equal(result.status, 503);
      assert.match(result.body.error, /antwortet nicht/);
      assert.doesNotMatch(JSON.stringify(result.body), /internal|invalid_client/);
    }
  }
  assert.equal(state.audit.at(-1).metadata.reason, 'unavailable');
  state.answer = undefined;
  assert.equal((await login({ username: 'anna', password: 'right' })).status, 200, '16 outages later the password still works at once');
});

test('someone whose account is closed is told so, and an inner error stays inside', async (t) => {
  const { login, user } = await hipServer(t);
  user.status = 'inactive';
  const closed = await login({ username: 'anna', password: 'right' });
  assert.equal(closed.status, 403); assert.match(closed.body.error, /gesperrt/);
  prisma.identityLink.findUnique = async () => { throw new Error('connect ECONNREFUSED database.internal:5432'); };
  const broken = await login({ username: 'anna', password: 'right' });
  assert.equal(broken.status, 500); assert.doesNotMatch(JSON.stringify(broken.body), /database|ECONN/);
});
