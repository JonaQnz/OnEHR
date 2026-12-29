const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { withPlatformPlugin } = require('../support/samplePlugin');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');

const SYSTEM = { username: 'system-account', password: 'stored-for-the-server' };
const unavailable = (message) => Object.assign(new Error(message), { code: 'LOGIN_UNAVAILABLE' });

/** onEHR signing people in through a platform that knows the server's own account and one person. */
async function platformServer(t) {
  const state = { asked: [], audit: [], failure: undefined, issuer: 'platform-keycloak:https://token.invalid' };
  const signIn = async ({ username, password }) => {
    state.asked.push({ username, password });
    if (state.failure) throw state.failure;
    // Like a careless provider: nothing typed in means the server's own account.
    const person = { username: username || SYSTEM.username, password: password || SYSTEM.password };
    if (![SYSTEM, { username: 'anna', password: 'right' }].some((known) => known.username === person.username && known.password === person.password)) throw new Error('Invalid user credentials');
    return { issuer: state.issuer, subject: person.username, roles: ['USER'] };
  };
  const connection = { id: 'platform', name: 'Klinik', url: 'https://ehr.invalid', authPlugin: 'platform-keycloak', keycloakBaseUrl: 'https://token.invalid', keycloakRealm: 'r', keycloakClientId: 'c', ...SYSTEM, signIn };
  const originalConfig = configService.getConfig;
  t.mock.method(configService, 'getConfig', () => ({ ...originalConfig(), userAuthMode: 'platform', activeEhrbaseConnectionId: 'platform', ehrbaseConnections: [connection] }));
  t.mock.method(configService, 'getActiveEhrbaseConnection', () => connection);
  await withPlatformPlugin(t);
  const user = { id: 'u1', status: 'active', displayName: 'Anna', roles: [{ role: 'USER' }], identities: [] };
  const originals = { identityLink: prisma.identityLink.findUnique, session: prisma.applicationSession.create, audit: prisma.auditEvent.create, transaction: prisma.$transaction };
  prisma.identityLink.findUnique = async () => ({ id: 'l1', user });
  prisma.applicationSession.create = async ({ data }) => data;
  prisma.auditEvent.create = async ({ data }) => { state.audit.push(data); return data; };
  prisma.$transaction = async (work) => work({ identityLink: { update: async () => ({}) }, applicationUser: { update: async () => user }, auditEvent: { create: async () => ({}) } });
  t.mock.method(console, 'error', () => {});
  const server = await startTestServer();
  t.after(async () => {
    prisma.identityLink.findUnique = originals.identityLink; prisma.applicationSession.create = originals.session;
    prisma.auditEvent.create = originals.audit; prisma.$transaction = originals.transaction;
    await server.close();
  });
  const login = async (body) => {
    const response = await fetch(`${server.baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, cookie: response.headers.get('set-cookie'), body: await response.json() };
  };
  return { login, state, user };
}

test('nobody signs in with the account the server itself uses', async (t) => {
  const { login, state } = await platformServer(t);
  for (const body of [{}, { username: '', password: '' }, { username: SYSTEM.username, password: '' }, { username: '', password: 'x' }, { username: '  ', password: ' ' }]) {
    const result = await login(body);
    assert.notEqual(result.status, 200, JSON.stringify(body));
    assert.equal(result.cookie, null, JSON.stringify(body));
  }
  assert.deepEqual(state.asked, [], 'the platform is never asked about nobody');
  assert.equal((await login({ username: 'anna', password: 'wrong' })).status, 401);
  const signedIn = await login({ username: 'anna', password: 'right' });
  assert.equal(signedIn.status, 200);
  assert.ok(signedIn.cookie);
  assert.deepEqual(state.asked.at(-1), { username: 'anna', password: 'right' }, 'exactly what was typed');
  assert.equal(state.audit.at(-1).metadata.source, 'platform-keycloak', 'the audit log names the sign-in method of the connection');
});

test('a sign-in method cannot vouch for accounts of another one', async (t) => {
  const { login, state } = await platformServer(t);
  for (const issuer of ['https://token.invalid', 'forms:local', 'another-method:https://token.invalid', 'platform-keycloak']) {
    state.issuer = issuer;
    const result = await login({ username: 'anna', password: 'right' });
    assert.equal(result.status, 503, issuer);
    assert.equal(result.cookie, null, issuer);
  }
});

test('a sign-in service that does not answer is not a wrong password and locks nobody out', async (t) => {
  const { login, state } = await platformServer(t);
  state.failure = unavailable('connect ECONNREFUSED secret-host.internal');
  for (let i = 0; i < 16; i += 1) {
    const result = await login({ username: 'anna', password: 'right' });
    assert.equal(result.status, 503);
    assert.match(result.body.error, /antwortet nicht/);
    assert.doesNotMatch(JSON.stringify(result.body), /internal|ECONN/);
  }
  assert.equal(state.audit.at(-1).metadata.reason, 'unavailable');
  state.failure = undefined;
  assert.equal((await login({ username: 'anna', password: 'right' })).status, 200, '16 outages later the password still works at once');
});

test('someone whose account is closed is told so, and an inner error stays inside', async (t) => {
  const { login, user } = await platformServer(t);
  user.status = 'inactive';
  const closed = await login({ username: 'anna', password: 'right' });
  assert.equal(closed.status, 403); assert.match(closed.body.error, /gesperrt/);
  prisma.identityLink.findUnique = async () => { throw new Error('connect ECONNREFUSED database.internal:5432'); };
  const broken = await login({ username: 'anna', password: 'right' });
  assert.equal(broken.status, 500); assert.doesNotMatch(JSON.stringify(broken.body), /database|ECONN/);
});
