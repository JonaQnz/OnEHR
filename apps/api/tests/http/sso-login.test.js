const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const prisma = require('../../dist/db/prisma').default;
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');
const { safeReturnTo } = require('../../dist/services/ssoLoginService');

const ISSUER = 'https://sso.example/realms/klinik';

async function setUp(t, { publicUrl = 'https://onehr.example', complete, status = 'active' } = {}) {
  const sessions = []; const audits = []; const links = []; const completed = []; const begun = [];
  const keep = { session: prisma.applicationSession.create, audit: prisma.auditEvent.create, link: prisma.identityLink.findUnique, transaction: prisma.$transaction };
  const user = { id: 'u1', username: null, displayName: 'Erika', email: null, status, roles: [{ role: 'USER' }], identities: [{ issuer: ISSUER, externalSubject: 'sub-1' }] };
  prisma.applicationSession.create = async ({ data }) => { sessions.push(data); return data; };
  prisma.auditEvent.create = async ({ data }) => { audits.push(data); return data; };
  prisma.identityLink.findUnique = async ({ where }) => { links.push(where.issuer_externalSubject); return { id: 'l1', user }; };
  prisma.$transaction = async (run) => run({ identityLink: { update: async () => ({}) }, applicationUser: { update: async () => user }, auditEvent: { create: async () => ({}) } });
  t.after(() => { prisma.applicationSession.create = keep.session; prisma.auditEvent.create = keep.audit; prisma.identityLink.findUnique = keep.link; prisma.$transaction = keep.transaction; });
  const settings = { publicUrl };
  await pluginRegistry.register({
    manifest: { id: 'test-login', version: '1.0.0', apiVersion: '1.0', name: 'Test', extensionPoints: ['login'], permissions: [] },
    activate(context) {
      context.registerLoginProvider({
        id: 'test', displayName: 'Test', config: () => (settings.publicUrl ? { label: 'Klinikkonto', publicUrl: settings.publicUrl } : undefined),
        begin: async (request) => { begun.push(request); return `https://sso.example/auth?state=${request.state}`; },
        complete: async (request) => { completed.push(request); return complete ? complete(request) : { issuer: ISSUER, subject: 'sub-1' }; },
      });
    },
  });
  t.after(() => pluginRegistry.unregister('test-login'));
  const server = await startTestServer();
  t.after(() => server.close());
  const get = (path, cookie) => fetch(`${server.baseUrl}/api/auth${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  const start = async (returnTo = '/') => {
    const response = await get(`/sso/test/start?returnTo=${encodeURIComponent(returnTo)}`);
    return { response, state: new URL(response.headers.get('location')).searchParams.get('state'), cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  return { get, start, sessions, audits, links, completed, begun, settings };
}
const cookiesOf = (response) => (response.headers.getSetCookie ? response.headers.getSetCookie() : response.headers.get('set-cookie').split(/, (?=\w+=)/));

test('from the button to a session, back at the page that was open', async (t) => {
  const w = await setUp(t);
  const config = await (await w.get('/config')).json();
  assert.deepEqual(config.providers, [{ id: 'test', label: 'Klinikkonto', url: 'https://onehr.example/api/auth/sso/test/start' }]);

  const { response, state, cookie } = await w.start('/patients/7?tab=a');
  assert.equal(response.status, 302);
  assert.match(response.headers.get('set-cookie'), /^onehr_sso=[\w-]{43}; Max-Age=600; HttpOnly; Path=\/api\/auth\/sso; SameSite=Lax; Secure$/);
  assert.equal(cookie, `onehr_sso=${state}`);
  assert.equal(w.begun[0].redirectUri, 'https://onehr.example/api/auth/sso/test/callback');

  const back = await w.get(`/sso/test/callback?code=c1&state=${state}`, cookie);
  assert.equal(back.headers.get('location'), 'https://onehr.example/patients/7?tab=a');
  assert.equal(back.headers.get('cache-control'), 'no-store');
  const [session, cleared] = cookiesOf(back);
  assert.match(session, /HttpOnly; Path=\/; SameSite=Lax; Secure$/);
  assert.match(cleared, /^onehr_sso=; Max-Age=0/);
  assert.equal(w.sessions.length, 1);
  assert.ok(!session.includes(w.sessions[0].id), 'only a hash of the token is stored');
  assert.deepEqual(w.links[0], { issuer: ISSUER, externalSubject: 'sub-1' });
  assert.equal(createHash('sha256').update(w.completed[0].codeVerifier).digest('base64url'), w.begun[0].codeChallenge);
  assert.equal(w.completed[0].nonce, w.begun[0].nonce);
  assert.deepEqual([w.audits[0].action, w.audits[0].metadata.source], ['auth.login.success', 'sso:test']);

  assert.equal((await w.get(`/sso/test/callback?code=c1&state=${state}`, cookie)).headers.get('location'), 'https://onehr.example/?sso=expired', 'once only');
  assert.equal(w.sessions.length, 1);
});

test('only the browser that began may finish', async (t) => {
  const w = await setUp(t);
  const mine = await w.start(); const other = await w.start();
  for (const cookie of [undefined, other.cookie, 'onehr_sso=']) {
    assert.match((await w.get(`/sso/test/callback?code=c&state=${mine.state}`, cookie)).headers.get('location'), /sso=expired/);
  }
  assert.match((await w.get('/sso/test/callback?code=c&state=invented', 'onehr_sso=invented')).headers.get('location'), /sso=expired/);
  assert.match((await w.get(`/sso/test/callback?code=c&state=${mine.state}&state=x`, mine.cookie)).headers.get('location'), /sso=expired/);
  assert.equal(w.completed.length + w.sessions.length, 0);
});

test('the reason of a failure reaches the page as a word, not as a message', async (t) => {
  const reasons = { 'not-allowed': 'LOGIN_NOT_ALLOWED', unavailable: 'LOGIN_UNAVAILABLE', failed: undefined };
  const w = await setUp(t, { complete: () => { throw Object.assign(new Error('internal detail'), { code: w.code }); } });
  for (const [reason, code] of Object.entries(reasons)) {
    w.code = code;
    const { state, cookie } = await w.start();
    assert.equal((await w.get(`/sso/test/callback?code=c&state=${state}`, cookie)).headers.get('location'), `https://onehr.example/?sso=${reason}`);
  }
  const { state, cookie } = await w.start();
  assert.match((await w.get(`/sso/test/callback?error=access_denied&state=${state}`, cookie)).headers.get('location'), /sso=denied$/);
  assert.equal(w.sessions.length, 0);
  assert.deepEqual(w.audits.map((entry) => entry.metadata.reason), ['not-allowed', 'unavailable', 'failed', 'denied']);
});

test('a locked account stays out, and no provider may speak for the accounts of onEHR itself', async (t) => {
  const w = await setUp(t, { status: 'disabled', complete: () => ({ issuer: w.issuer || ISSUER, subject: 'sub-1' }) });
  const first = await w.start();
  assert.match((await w.get(`/sso/test/callback?code=c&state=${first.state}`, first.cookie)).headers.get('location'), /sso=locked$/);
  w.issuer = 'forms:local';
  const second = await w.start();
  assert.match((await w.get(`/sso/test/callback?code=c&state=${second.state}`, second.cookie)).headers.get('location'), /sso=failed$/);
  assert.equal(w.links.length, 1);
});

test('without a finished set-up there is no button and no way in', async (t) => {
  const w = await setUp(t);
  w.settings.publicUrl = '';
  assert.deepEqual((await (await w.get('/config')).json()).providers, []);
  assert.equal((await w.get('/sso/test/start')).status, 404);
  assert.equal((await w.get('/sso/unknown/start')).status, 404);
  assert.equal((await w.get('/sso/test/callback?code=c&state=s')).headers.get('location'), '/?sso=expired');
  w.settings.publicUrl = 'http://localhost:3000/onehr/';
  const response = await w.get('/sso/test/start');
  assert.match(response.headers.get('set-cookie'), /Path=\/onehr\/api\/auth\/sso; SameSite=Lax$/);
  assert.equal(w.begun.at(-1).redirectUri, 'http://localhost:3000/onehr/api/auth/sso/test/callback');
});

test('the way back never leaves onEHR', () => {
  assert.equal(safeReturnTo('/forms/1?x=1#y'), '/forms/1?x=1#y');
  for (const value of ['https://evil.example', '//evil.example', '/\\evil.example', '/a\\b', '/\t/evil.example', '/..//evil.example', 'javascript:alert(1)', '', undefined, ['/a']]) assert.equal(safeReturnTo(value), '/', String(value));
});
