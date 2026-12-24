const assert = require('node:assert/strict');
const test = require('node:test');
const { PluginRegistry } = require('../dist');

test('the host learns which plugin a message is from and gets the error itself', async () => {
  const seen = [];
  const note = (message, details) => seen.push([message, details]);
  const registry = new PluginRegistry({ debug: note, info: note, warn: note, error: note });
  const broken = new Error('broken');
  await registry.register({
    manifest: { id: 'org.test.talks', version: '1.0.0', apiVersion: '1.0', name: 'Talks', extensionPoints: ['lifecycle'] },
    activate(context) {
      context.logger.info('ready', { pluginId: 'someone.else', size: 3 });
      context.registerHook('beforeSubmit', () => { throw broken; });
    },
  });
  await registry.runHook('beforeSubmit', { data: {} });
  assert.deepEqual(seen[0], ['Plugin message', { size: 3, pluginId: 'org.test.talks', text: 'ready' }]);
  assert.equal(seen[1][0], 'Plugin lifecycle hook failed');
  assert.equal(seen[1][1].pluginId, 'org.test.talks');
  assert.equal(seen[1][1].cause, broken);
});
