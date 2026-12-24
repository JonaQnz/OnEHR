const assert = require('node:assert/strict');
const test = require('node:test');
const { PluginRegistry } = require('plugin-api');

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const manifest = (more = {}) => ({ id: 'test.host', version: '1.0.0', apiVersion: '1.0', name: 'T', extensionPoints: ['login', 'runtime'], permissions: [], ...more });

test('patients and sent forms are only there with the matching permission', async () => {
  const calls = [];
  const services = () => ({ patients: { find: async () => { calls.push('find'); }, save: async () => { calls.push('save'); } }, records: { forms: async () => { calls.push('forms'); return []; } } });
  const contextWith = async (permissions, host = services) => {
    let context;
    const registry = new PluginRegistry(quiet, undefined, undefined, undefined, host);
    await registry.register({ manifest: manifest({ permissions }), activate(given) { context = given; } });
    return context;
  };
  const none = await contextWith([]);
  await assert.rejects(none.patients.find('1'), /patient:read/);
  await assert.rejects(none.patients.save({}), /patient:write/);
  await assert.rejects(none.records.forms(), /records:read/);
  await assert.rejects((await contextWith(['patient:read'])).patients.save({}), /patient:write/, 'reading does not include writing');
  assert.deepEqual(calls, []);
  await (await contextWith(['patient:write'])).patients.save({});
  await (await contextWith(['records:read'])).records.forms();
  assert.deepEqual(calls, ['save', 'forms']);
  await assert.rejects((await contextWith(['records:read'], () => ({}))).records.forms(), /does not offer/);
});

test('a login provider needs its extension point, an id and all three parts, and goes with its plugin', async () => {
  const provider = { id: 'a', displayName: 'A', config: () => undefined, begin: async () => '', complete: async () => ({}) };
  const attempt = async (given, more) => { const registry = new PluginRegistry(quiet); await registry.register({ manifest: manifest(more), activate(context) { context.registerLoginProvider(given); } }); return registry; };
  await assert.rejects(attempt(provider, { extensionPoints: ['runtime'] }));
  await assert.rejects(attempt({ ...provider, id: '../x' }), /valid id/);
  await assert.rejects(attempt({ ...provider, complete: undefined }), /must implement/);
  const registry = await attempt(provider);
  assert.deepEqual(registry.listLoginProviders().map((item) => item.id), ['a']);
  await assert.rejects(registry.register({ manifest: manifest({ id: 'other' }), activate(context) { context.registerLoginProvider(provider); } }), /already registered/);
  registry.unregister('test.host');
  assert.deepEqual(registry.listLoginProviders(), []);
});

test('an action may ask for more time, but not for any amount', async () => {
  const registry = new PluginRegistry(quiet, 20);
  const slow = () => new Promise((done) => setTimeout(() => done({ message: 'fertig' }), 60));
  await registry.register({ manifest: manifest(), activate(context) { context.registerAction('t.slow', slow, { timeoutMs: 1000 }); context.registerAction('t.usual', slow); } });
  assert.equal((await registry.runAction('test.host', 't.slow', { form: {} })).message, 'fertig');
  assert.ok((await registry.runAction('test.host', 't.usual', { form: {} })).errors?.length);
  assert.equal(registry.actions.get('test.host:t.slow')?.timeoutMs ?? 1000, 1000);
});

test('the schema and the check of the hub know every permission and extension point', () => {
  const { PLUGIN_EXTENSION_POINTS, PLUGIN_PERMISSIONS } = require('plugin-api');
  const { properties } = require('../schemas/plugin-manifest-v1.schema.json');
  assert.deepEqual([...properties.permissions.items.enum].sort(), [...PLUGIN_PERMISSIONS].sort());
  assert.deepEqual([...properties.extensionPoints.items.enum].sort(), [...PLUGIN_EXTENSION_POINTS].sort());
  const kit = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../registry-kit/plugin.cjs'), 'utf8');
  for (const permission of PLUGIN_PERMISSIONS) assert.ok(kit.includes(`'${permission}'`), permission);
});
