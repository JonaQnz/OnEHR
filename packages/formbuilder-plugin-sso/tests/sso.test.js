const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
const { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } = require('jose');
const { PluginRegistry } = require('plugin-api');
const { default: plugin, admit, createProvider, groupsOf, problemOf } = require('../dist');

const REDIRECT = 'https://onehr.example/api/auth/sso/oidc/callback';
const VERIFIER = 'v'.repeat(43);

/** A small OpenID provider: hands out one code and checks what the client sends. */
async function identityProvider(t, { claims = {}, userinfo, sign, discovery = {}, tokenStatus = 200 } = {}) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const seen = [];
  const state = { claims, tokenStatus };
  const server = http.createServer(async (req, res) => {
    const reply = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const issuer = `http://127.0.0.1:${server.address().port}/realms/klinik`;
    if (req.url.endsWith('/.well-known/openid-configuration')) return reply({ issuer, authorization_endpoint: `${issuer}/auth?x=1`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, ...(userinfo ? { userinfo_endpoint: `${issuer}/userinfo` } : {}), ...discovery });
    if (req.url.endsWith('/keys')) return reply({ keys: [{ ...await exportJWK(publicKey), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    if (req.url.endsWith('/userinfo')) return reply(userinfo);
    let body = ''; for await (const part of req) body += part;
    seen.push({ body: Object.fromEntries(new URLSearchParams(body)), authorization: req.headers.authorization });
    if (state.tokenStatus !== 200) return reply({ error: 'invalid_client' }, state.tokenStatus);
    const payload = { iss: issuer, aud: 'onehr', sub: 'u-1', nonce: 'n-1', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...state.claims };
    const id_token = sign ? await sign(payload) : await new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
    return reply({ id_token, access_token: 'at' });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { issuer: `http://127.0.0.1:${server.address().port}/realms/klinik`, seen, state, server };
}
const settingsFor = (idp, more = {}) => ({ issuer: idp.issuer, clientId: 'onehr', clientSecret: 'ge heim', publicUrl: 'https://onehr.example', access: 'all', ...more });
const finish = (settings, more = {}) => createProvider(() => settings).complete({ redirectUri: REDIRECT, params: { code: 'c-1', state: 's' }, nonce: 'n-1', codeVerifier: VERIFIER, ...more });

test('sends the browser to the service with everything that ties the answer to this sign-in', async (t) => {
  const idp = await identityProvider(t);
  const url = new URL(await createProvider(() => settingsFor(idp)).begin({ redirectUri: REDIRECT, state: 'S', nonce: 'N', codeChallenge: 'C' }));
  assert.equal(url.pathname, '/realms/klinik/auth');
  assert.deepEqual(Object.fromEntries(url.searchParams), { x: '1', response_type: 'code', client_id: 'onehr', redirect_uri: REDIRECT, scope: 'openid profile email', state: 'S', nonce: 'N', code_challenge: 'C', code_challenge_method: 'S256' });
});

test('exchanges the code and reads who it is; the roles stay with onEHR unless rules say otherwise', async (t) => {
  const idp = await identityProvider(t, { claims: { name: 'Erika Muster', email: 'erika@klinik.example' } });
  assert.deepEqual(await finish(settingsFor(idp)), { issuer: idp.issuer, subject: 'u-1', displayName: 'Erika Muster', email: 'erika@klinik.example' });
  assert.deepEqual(idp.seen[0].body, { grant_type: 'authorization_code', code: 'c-1', redirect_uri: REDIRECT, code_verifier: VERIFIER });
  assert.equal(idp.seen[0].authorization, `Basic ${Buffer.from('onehr:ge+heim').toString('base64')}`);
  await finish(settingsFor(idp, { clientSecret: '' }));
  assert.equal(idp.seen[1].authorization, undefined);
  assert.equal(idp.seen[1].body.client_id, 'onehr');
});

test('a token that is not meant for this sign-in is refused', async (t) => {
  const idp = await identityProvider(t);
  const refused = async (claims, pattern) => { idp.state.claims = claims; await assert.rejects(finish(settingsFor(idp)), pattern); };
  await refused({ nonce: 'other' }, /anderen Anmeldung/);
  await refused({ aud: 'other-app' }, /ERR_JWT_CLAIM_VALIDATION_FAILED/);
  await refused({ iss: 'https://evil.example' }, /ERR_JWT_CLAIM_VALIDATION_FAILED/);
  await refused({ exp: Math.floor(Date.now() / 1000) - 3600 }, /ERR_JWT_EXPIRED/);
  await refused({ aud: ['onehr', 'other'] }, /andere Anwendung/);
  await refused({ azp: 'other' }, /andere Anwendung/);
  idp.state.claims = {};
  await assert.rejects(finish(settingsFor(idp), { params: { code: 'c', iss: 'https://evil.example' } }), /anderen Aussteller/);

  const stranger = await generateKeyPair('RS256');
  const forged = await identityProvider(t, { sign: (payload) => new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(stranger.privateKey) });
  await assert.rejects(finish(settingsFor(forged)), /ERR_JWS_SIGNATURE_VERIFICATION_FAILED/);
  const unsigned = await identityProvider(t, { sign: async (payload) => new UnsecuredJWT(payload).encode() });
  await assert.rejects(finish(settingsFor(unsigned)), /ungültig/);
  const symmetric = await identityProvider(t, { sign: (payload) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(Buffer.from('ge heim'.padEnd(32, 'x'))) });
  await assert.rejects(finish(settingsFor(symmetric)), /ERR_JOSE_ALG_NOT_ALLOWED/);
});

test('who may come in, and who is administrator', () => {
  const person = (groups = [], verifiedEmail) => ({ subject: 'Sub-1', groups, ...(verifiedEmail ? { verifiedEmail } : {}) });
  const rules = { access: 'groups', allowedGroups: 'Ärzte\nPflege', adminGroups: 'IT', adminUsers: 'chef@klinik.example' };
  assert.equal(admit(rules, person()), undefined);
  assert.equal(admit(rules, person(['ärzte', 'IT-Azubis'])), undefined, 'group names match exactly');
  assert.deepEqual(admit(rules, person(['Pflege'])), { roles: ['USER'] });
  assert.deepEqual(admit(rules, person(['IT'])), { roles: ['ADMIN'] });
  assert.deepEqual(admit(rules, person([], 'Chef@klinik.example')), { roles: ['ADMIN'] });
  assert.deepEqual(admit({ allowedGroups: 'Pflege' }, person(['Pflege'])), {}, 'no rule for administrators: roles are managed in onEHR');
  assert.equal(admit({ allowedGroups: '' }, person()), undefined, 'closed unless opened on purpose');
  assert.deepEqual(groupsOf({ realm_access: { roles: ['a', 1] } }, 'realm_access.roles'), ['a']);
  assert.deepEqual(groupsOf({ 'https://x.example/groups': 'b' }, 'https://x.example/groups'), ['b']);
});

test('an unconfirmed address makes nobody an administrator', async (t) => {
  const idp = await identityProvider(t, { claims: { email: 'chef@klinik.example', email_verified: false } });
  const settings = settingsFor(idp, { access: 'groups', adminUsers: 'chef@klinik.example' });
  await assert.rejects(finish(settings), { code: 'LOGIN_NOT_ALLOWED' });
  idp.state.claims = { email: 'chef@klinik.example', email_verified: true };
  assert.deepEqual((await finish(settings)).roles, ['ADMIN']);
});

test('groups can come from the user info, but only about the same person', async (t) => {
  const own = await identityProvider(t, { userinfo: { sub: 'u-1', name: 'Erika', groups: ['Pflege'] } });
  assert.equal((await finish(settingsFor(own, { access: 'groups', allowedGroups: 'Pflege' }))).displayName, 'Erika');
  const other = await identityProvider(t, { userinfo: { sub: 'u-2', groups: ['Pflege'] } });
  await assert.rejects(finish(settingsFor(other, { access: 'groups', allowedGroups: 'Pflege' })), { code: 'LOGIN_NOT_ALLOWED' });
});

test('there is no button until the set-up is complete and safe', () => {
  const good = { issuer: 'https://sso.example/realms/a', clientId: 'x', publicUrl: 'https://onehr.example', allowedGroups: 'Pflege' };
  assert.equal(problemOf(good), undefined);
  assert.match(problemOf({ ...good, clientId: '' }), /Client-ID/);
  assert.match(problemOf({ ...good, issuer: 'http://sso.example' }), /https/);
  assert.match(problemOf({ ...good, publicUrl: 'http://onehr.example' }), /https/);
  assert.match(problemOf({ ...good, allowedGroups: '' }), /Gruppen/);
  assert.equal(problemOf({ ...good, allowedGroups: '', access: 'all' }), undefined);
  assert.match(problemOf({ ...good, issuer: 'https://accounts.google.com', access: 'all' }), /jeder ein Konto/);
  assert.equal(createProvider(() => ({})).config(), undefined);
});

test('says whether the service is away, refuses the client or calls itself something else', async (t) => {
  const idp = await identityProvider(t, { tokenStatus: 401 });
  await assert.rejects(finish(settingsFor(idp)), /Status 401 \(invalid_client\)/);
  idp.state.tokenStatus = 503;
  await assert.rejects(finish(settingsFor(idp)), { code: 'LOGIN_UNAVAILABLE' });
  const away = { ...settingsFor(idp), issuer: 'http://127.0.0.1:1' };
  await assert.rejects(finish(away), { code: 'LOGIN_UNAVAILABLE' });
  const renamed = await identityProvider(t, { discovery: { issuer: 'https://evil.example' } });
  await assert.rejects(finish(settingsFor(renamed)), /nennt sich/);
  const downgraded = await identityProvider(t, { discovery: { token_endpoint: 'http://evil.example/token' } });
  await assert.rejects(finish(settingsFor(downgraded)), /https/);
});

test('the check names the address to enter at the service', async (t) => {
  const idp = await identityProvider(t);
  const settings = settingsFor(idp);
  const registry = new PluginRegistry({ debug() {}, info() {}, warn() {}, error() {} }, undefined, () => settings);
  await registry.register(plugin);
  assert.equal(registry.listLoginProviders()[0].id, 'oidc');
  assert.match((await registry.runAction('sso', 'sso.check', { form: {} })).message, /https:\/\/onehr\.example\/api\/auth\/sso\/oidc\/callback$/);
  settings.access = 'groups';
  assert.match((await registry.runAction('sso', 'sso.check', { form: {} })).errors[0].message, /antwortet\. Bitte festlegen, welche Gruppen/);
  registry.unregister('sso');
  assert.equal(registry.listLoginProviders().length, 0);
  assert.equal(createHash('sha256').update(VERIFIER).digest('base64url').length, 43);
});
