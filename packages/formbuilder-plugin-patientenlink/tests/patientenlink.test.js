const assert = require('node:assert/strict');
const test = require('node:test');
const { PluginRegistry } = require('plugin-api');
const { PatientLinks, validDays } = require('../dist/index');
const plugin = require('../dist/index').default;

function memoryStorage() {
  const data = new Map();
  return { data, read: async (key) => structuredClone(data.get(key)), write: async (key, value) => { data.set(key, structuredClone(value)); } };
}
function clock(start = '2026-12-24T10:00:00Z') { let now = Date.parse(start); return { now: () => new Date(now), advance: (ms) => { now += ms; } }; }
const DAY = 24 * 3600e3;

test('a link opens one session, keeps only its hash, and ends when sent', async () => {
  const storage = memoryStorage();
  const links = new PatientLinks(storage);
  const { token, expiresAt } = await links.create('s1', 'u1', 7);
  assert.match(token, /^[\w-]{43}$/);
  assert.ok(!JSON.stringify([...storage.data.values()]).includes(token), 'the code itself is never stored');
  assert.equal((await links.find(token)).sessionId, 's1');
  assert.equal(Date.parse(expiresAt) - Date.now() > 6.9 * DAY, true);
  assert.equal(await links.find(`${token.slice(0, -1)}x`), undefined);
  assert.equal(await links.find('kurz'), undefined);
  const second = await links.create('s1', 'u1', 7); const other = await links.create('s2', 'u1', 7);
  await links.complete(token);
  assert.equal(await links.find(token), undefined);
  assert.equal(await links.find(second.token), undefined, 'a second link cannot change what was sent');
  assert.ok(await links.find(other.token), 'other forms are not affected');
});

test('links expire, can be withdrawn, and old ones are cleaned up', async () => {
  const time = clock();
  const storage = memoryStorage();
  const links = new PatientLinks(storage, time.now);
  const first = await links.create('s1', 'u1', 1);
  const second = await links.create('s1', 'u1', 7);
  const other = await links.create('s2', 'u1', 7);
  time.advance(DAY + 1);
  assert.equal(await links.find(first.token), undefined, 'expired');
  assert.equal(await links.revoke('s1'), 1, 'only the open one counts');
  assert.equal(await links.find(second.token), undefined);
  assert.ok(await links.find(other.token));
  time.advance(40 * DAY);
  await links.create('s3', 'u1', 7);
  assert.equal(Object.keys(storage.data.get('links')).length, 1, 'ended links go after a month');
  assert.deepEqual([validDays({}), validDays({ validDays: '0' }), validDays({ validDays: '500' }), validDays({ validDays: 'abc' })], [7, 1, 90, 7]);
});

test('switched on in the real registry, it offers its panel and answers for its codes', async () => {
  const registry = new PluginRegistry(console, undefined, () => ({ organisation: 'Praxis Muster', validDays: '3', appUrl: 'https://onehr.example.de/' }));
  await registry.register(plugin);
  const views = registry.getContributions().filter((item) => item.extensionPoint === 'ui');
  assert.deepEqual(views.map((item) => [item.slot, item.actionId]), [['session', 'patientenlink.session'], ['plugin', 'patientenlink.overview']]);
  assert.deepEqual(views[0].actions, [{ actionId: 'patientenlink.create', readsOnly: false }, { actionId: 'patientenlink.revoke', readsOnly: true }]);
  assert.equal(registry.getContributions().find((item) => item.extensionPoint === 'guestAccess').providerId, 'patientenlink');

  const refused = await registry.runAction('patientenlink', 'patientenlink.create', { form: {}, metadata: {} });
  assert.match(refused.errors[0].message, /zuerst speichern/);
  const closed = await registry.runAction('patientenlink', 'patientenlink.create', { sessionId: 's1', form: {}, metadata: { status: 'submitted' } });
  assert.match(closed.errors[0].message, /abgesendet/);

  const made = await registry.runAction('patientenlink', 'patientenlink.create', { sessionId: 's1', userId: 'u1', form: {}, metadata: { status: 'in_progress' } });
  assert.match(made.share.url, /^https:\/\/onehr\.example\.de\/p\/[\w-]{43}$/);
  const token = made.share.url.split('/p/')[1];
  const [provider] = registry.listGuestAccessProviders();
  const grant = await provider.resolve(token);
  assert.deepEqual([grant.sessionId, grant.organisation], ['s1', 'Praxis Muster']);
  assert.ok(Date.parse(grant.expiresAt) - Date.now() < 3.01 * DAY);

  const panel = async (status = 'in_progress') => (await registry.runAction('patientenlink', 'patientenlink.session', { sessionId: 's1', form: {}, metadata: { status } })).view.blocks;
  assert.match((await panel())[0].text, /Wartet auf den Patienten/);
  assert.ok(!JSON.stringify(await panel()).includes(token), 'the link itself is shown only once');
  assert.ok(!(await panel('submitted')).some((block) => block.type === 'form'), 'no new link for a sent form');
  const overview = (await registry.runAction('patientenlink', 'patientenlink.overview', { form: {} })).view.blocks;
  assert.deepEqual(overview[0].items.map((item) => item.value), [1, 0, 0, 0]);
  assert.ok(!JSON.stringify(overview).includes('s1'), 'the overview names no session');

  const revoked = await registry.runAction('patientenlink', 'patientenlink.revoke', { sessionId: 's1', form: {} });
  assert.match(revoked.message, /Ein offener Link ist jetzt ungültig/);
  assert.equal(await provider.resolve(token), undefined);
  registry.unregister('patientenlink');
  assert.equal(registry.listGuestAccessProviders().length, 0);
});
