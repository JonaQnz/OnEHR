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
  assert.equal((await fetch(server.baseUrl+'/api/config/form-instance-template')).status,403);
  assert.equal((await fetch(server.baseUrl+'/api/config/form-instance-index')).status,403);
  assert.equal((await post({},'/form-instance-index/rebuild')).status,403);
  assert.equal(check.mock.callCount(),0);
  auth.asAdmin();
  assert.equal((await post({sessionLifetimeMinutes:0})).status,400);
  assert.equal(save.mock.callCount(),0);
  assert.equal((await post({sessionLifetimeMinutes:60})).status,200);
  assert.equal(save.mock.callCount(),1);
  assert.equal((await post({},'/check/ai')).status,200);
  assert.equal(check.mock.callCount(),1);
  const template = await fetch(server.baseUrl+'/api/config/form-instance-template');
  assert.match(template.headers.get('content-disposition'),/attachment; filename="onehr_form_instance\.v1\.opt\.xml"/);
  assert.match(await template.text(),/<template_id>\s*<value>onehr_form_instance\.v1</);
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

test('a stored secret and a consent do not pass to another address', async t => {
  const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  auth.asAdmin();
  t.mock.method(pluginRegistry, 'getContributions', () => [{
    pluginId: 'ki', scope: 'global', extensionPoint: 'settings', secretKeys: ['apiKey'],
    propertySchema: { properties: {
      baseUrl: { type: 'string', format: 'uri', title: 'Adresse' }, model: { type: 'string' },
      apiKey: { type: 'string', format: 'password', title: 'Schlüssel', boundTo: 'baseUrl' }, approved: { type: 'boolean', boundTo: 'baseUrl' },
    } },
  }]);
  const start = { baseUrl: 'https://ki.example/v1', model: 'a', apiKey: 'geheim', approved: true };
  let stored = start;
  t.mock.method(config, 'getPluginSettings', () => ({ ...stored }));
  t.mock.method(config, 'savePluginSettings', (_id, updates) => { stored = { ...stored, ...Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== '***')) }; });
  const post = async body => {
    const response = await fetch(server.baseUrl+'/api/plugins/settings/ki', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    return [response.status, await response.json()];
  };

  // The same address, written a little differently: everything stays.
  assert.equal((await post({ ...start, baseUrl: ' https://ki.example/v1/ ', model: 'b', apiKey: '***' }))[0], 200);
  assert.deepEqual([stored.model, stored.apiKey, stored.approved], ['b', 'geheim', true]);

  stored = start;
  for (const body of [{ baseUrl: 'https://fremd.example/v1' }, { ...start, baseUrl: 'https://fremd.example/v1', apiKey: '***' }, { baseUrl: '' }]) {
    const [status, { error }] = await post(body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.match(error, /„Schlüssel“ gilt nur für die bisherige Angabe bei „Adresse“/);
    assert.equal(stored, start, 'nothing is saved');
  }

  // With a new key, or none: saved, and the consent has to be given again.
  assert.equal((await post({ baseUrl: 'https://neu.example/v1', apiKey: '' }))[0], 200);
  assert.deepEqual([stored.baseUrl, stored.apiKey, stored.approved], ['https://neu.example/v1', '', false]);
  assert.equal((await post({ baseUrl: 'https://neu2.example/v1', apiKey: 'neu', approved: true }))[0], 200);
  assert.deepEqual([stored.apiKey, stored.approved], ['neu', true]);
});
