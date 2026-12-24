const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const config = require('../../dist/services/configService');
const checks = require('../../dist/services/settingsChecks');

test('only administrators can save or test, designers only see the public hub fields', async t => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  const hub = { sources: [], submissionRepository: 'org/forms' };
  t.mock.method(config,'getConfig', () => ({ userAuthMode: 'local', hub, sessionLifetimeMinutes: 480 }));
  const save = t.mock.method(config,'saveConfig', () => {});
  const check = t.mock.method(checks,'checkSetting', async () => ({ state:'ok', message:'Test' }));
  const post = (body, path='') => fetch(server.baseUrl+'/api/config'+path, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  });
  auth.asUser(['form.design']);
  assert.deepEqual(await (await fetch(server.baseUrl+'/api/config/hub')).json(),hub);
  assert.equal((await post({})).status,403);
  assert.equal((await post({},'/check/ai')).status,403);
  assert.equal(check.mock.callCount(),0);
  auth.asAdmin();
  assert.equal((await post({sessionLifetimeMinutes:0})).status,400);
  assert.equal(save.mock.callCount(),0);
  assert.equal((await post({sessionLifetimeMinutes:60})).status,200);
  assert.equal(save.mock.callCount(),1);
  assert.equal((await post({},'/check/ai')).status,200);
  assert.equal(check.mock.callCount(),1);
});

test('HAPI accepts an empty server override and rejects non-HTTP destinations before persisting', async t => {
  const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  auth.asAdmin();
  t.mock.method(pluginRegistry, 'getContributions', () => [{
    pluginId: 'hapi-terminology', scope: 'global', extensionPoint: 'settings',
    propertySchema: { properties: { baseUrl: { type: 'string', format: 'uri' }, customTerminologyCanonicalBase: { type: 'string', format: 'uri' } } },
  }]);
  const save = t.mock.method(config, 'savePluginSettings', () => {});
  const post = baseUrl => fetch(server.baseUrl+'/api/plugins/settings/hapi-terminology', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ baseUrl }),
  });
  assert.equal((await post('file:///test')).status,400);
  assert.equal((await post('')).status,200);
  assert.equal((await post('https://fhir.example/fhir')).status,200);
  assert.equal(save.mock.callCount(),2);
});
