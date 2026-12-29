const assert = require('node:assert/strict');
const test = require('node:test');
const { PLUGIN_API_VERSION, defineFunctionPackage } = require('../dist');

test('exposes a stable public SDK contract', () => {
  assert.equal(PLUGIN_API_VERSION, '1.0');
  const pkg = defineFunctionPackage({ id: 'test.functions', version: '1.0.0', functions: [] });
  assert.deepEqual(pkg, { id: 'test.functions', version: '1.0.0', functions: [] });
});

test('registerView declares a view, draws it and limits what its buttons may run', async () => {
  const { PluginRegistry } = require('..');
  const manifest = { id: 'views', version: '1.0.0', apiVersion: '1.0', name: 'Views', extensionPoints: ['ui'], permissions: [] };
  const view = { key: 'status', viewId: 'views.status', label: 'Status', slot: 'plugin', render: ({ input }) => ({ blocks: [{ type: 'text', text: String(input?.name || 'leer') }] }),
    actions: { 'views.a': () => ({ message: 'a' }), 'views.b': { run: () => ({ message: 'b' }), readsOnly: true } } };
  const registry = new PluginRegistry();
  await registry.register({ manifest, activate: (context) => context.registerView(view) });
  assert.deepEqual(registry.getContributions(), [{ extensionPoint: 'ui', key: 'status', slot: 'plugin', label: 'Status', actionId: 'views.status', actions: [{ actionId: 'views.a', readsOnly: false }, { actionId: 'views.b', readsOnly: true }], pluginId: 'views' }]);
  assert.deepEqual(await registry.runAction('views', 'views.status', { form: {}, input: { name: 'x' } }), { view: { blocks: [{ type: 'text', text: 'x' }] } });
  assert.equal((await registry.runAction('views', 'views.b', { form: {} })).message, 'b');
  const other = new PluginRegistry();
  await assert.rejects(other.register({ manifest, activate: (context) => context.registerView({ ...view, slot: 'login' }) }), /unknown place/);
  await assert.rejects(other.register({ manifest: { ...manifest, extensionPoints: ['settings'] }, activate: (context) => context.registerView(view) }), /has not declared ui/);
});

test('deactivateAll waits for every plugin, also when one of them fails', async () => {
  const { PluginRegistry } = require('..');
  const warnings = [];
  const registry = new PluginRegistry({ debug() {}, info() {}, error() {}, warn: (message, { pluginId }) => warnings.push([message, pluginId]) });
  const stopped = [];
  const add = (id, deactivate) => registry.register({ manifest: { id, version: '1.0.0', apiVersion: '1.0', name: id, extensionPoints: ['ui'], permissions: [] }, activate() {}, ...(deactivate ? { deactivate } : {}) });
  await add('fails', () => { throw new Error('x'); });
  await add('without');
  await add('slow', async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); stopped.push('slow'); });
  await registry.deactivateAll();
  assert.deepEqual([stopped, warnings], [['slow'], [['Plugin deactivate failed', 'fails']]]);
});
