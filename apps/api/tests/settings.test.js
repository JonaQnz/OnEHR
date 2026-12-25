const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSettings } = require('../dist/services/settingsValidation');
const { checkSetting } = require('../dist/services/settingsChecks');
const config = require('../dist/services/configService');
const providers = require('../dist/services/terminologyProviderRegistry').terminologyProviderRegistry;
const connections = require('../dist/services/ehrbaseConnectionPlugins');
const patients = require('../dist/services/patientService');
const axios = require('axios');
const c = { id: 'one', name: 'Test', url: 'https://test.invalid', authPlugin: 'none' };
const current = { activeEhrbaseConnectionId: c.id, ehrbaseConnections: [c] };

test('only editable keys and meaningful ranges are accepted', () => {
  for (const patch of [{ autosaveEnabledByDefault: 'no' }, { sessionLifetimeMinutes: 4 }, { patientSyncIntervalSeconds: -1 },
    { autosaveDebounceMsDefault: 0 }, { userAuthMode: 'disabled-development-only' }, { pluginPackages: [] },
    { scriptAiApiKey: '***' }, { ehrbaseConnections: null }, { ehrbaseConnections: [c,c] },
    { activeEhrbaseConnectionId: 'absent' }, { userAuthMode: 'hip' }, { sessionCookieSecure: false },
    { scriptAiBaseUrl: 'file:///test' }, { sessionReuseDefault: 'invalid' }]) {
    assert.ok(validateSettings(patch, current), Object.keys(patch).join());
  }
  assert.equal(validateSettings({ sessionLifetimeMinutes: 5, patientSyncIntervalSeconds: 30, autosaveDebounceMsDefault: 500 }, current), undefined);
});

test('HIP mapping and injected profiles are independent of the two editable slots', async (t) => {
  const hip = { ...c, authPlugin: 'hip-keycloak', keycloakBaseUrl: c.url, keycloakRealm: 'test', keycloakClientId: 'app',
    fhirBaseUrl: 'https://fhir.invalid', fhirPatientFormId: 'person', fhirPatientMapping: { firstName: 'first', lastName: 'last' } };
  // Without the HIP plugin a HIP connection cannot be saved.
  assert.match(validateSettings({ ehrbaseConnections: [hip] }, current), /HIP-Integration/);
  const plugins = require('../dist/plugins/pluginRegistry');
  await plugins.loadPluginPackage('formbuilder-plugin-hip');
  t.after(() => plugins.unloadPluginPackage('formbuilder-plugin-hip'));
  assert.match(validateSettings({ ehrbaseConnections: [{ ...hip, keycloakRealm: '' }] }, current), /Realm/);
  const runtime = { ...current, ehrbaseConnections: [hip, { ...c, id: 'test-ehrbase' }] };
  assert.equal(validateSettings({ userAuthMode: 'hip' }, runtime), undefined);
  const forced = { ...runtime, activeEhrbaseConnectionId: 'test-ehrbase' };
  assert.equal(validateSettings({ ehrbaseConnections: [hip,{ ...c, id: 'two' }] }, forced), undefined);
  assert.ok(validateSettings({ activeEhrbaseConnectionId: 'one' }, forced));
  assert.ok(validateSettings({ ehrbaseConnections: [{ ...hip, fhirPatientMapping: { firstName: 123 } }] }, current));

  // The token goes to the mapping service too, so a new address there needs the password again.
  const stored = { ...current, ehrbaseConnections: [{ ...hip, password: '***' }] };
  assert.equal(validateSettings({ ehrbaseConnections: [{ ...hip, password: '***', mappingBaseUrl: '' }] }, stored), undefined, 'an address left empty is no new target');
  assert.match(validateSettings({ ehrbaseConnections: [{ ...hip, password: '***', mappingBaseUrl: 'https://mapping.invalid' }] }, stored), /Passwort neu eingeben/);
  assert.equal(validateSettings({ ehrbaseConnections: [{ ...hip, password: 'new', mappingBaseUrl: 'https://mapping.invalid' }] }, stored), undefined);
  assert.match(validateSettings({ ehrbaseConnections: [{ ...hip, mappingBaseUrl: 'file:///x' }] }, current), /Mapping-Service-URL/);
});

test('a system is a test system, in production or not specified, nothing else', () => {
  for (const systemPurpose of ['', undefined, 'test', 'production']) assert.equal(validateSettings({ ehrbaseConnections: [{ ...c, systemPurpose }] }, current), undefined);
  assert.match(validateSettings({ ehrbaseConnections: [{ ...c, systemPurpose: 'sandbox' }] }, current), /Art des Systems/);
});

test('hub sources support local paths, HTTPS and explicit reset, reject unsafe or duplicate entries', () => {
  const check = (...urls) => validateSettings({ hub: { sources: urls.map(url => ({ name: 'Team', url })), submissionRepository: 'team/forms' } }, current);
  assert.equal(check('/test.json','https://example.org/hub.json'), undefined);
  assert.equal(validateSettings({ hub: null }, current), undefined);
  assert.ok(check('/a','/a'));
  for (const url of ['//example.org/a','/\\evil','http://example.org','https://user@example.org','data:text/plain,x']) assert.ok(check(url));
  assert.ok(validateSettings({ hub: { sources: [], submissionRepository: '../x' } }, current));
  assert.equal(validateSettings({ pluginHub: { sources: [], submissionRepository: 'team/plugins' } }, current), undefined);
  assert.ok(validateSettings({ pluginHub: { sources: [], submissionRepository: '../x' } }, current));
  assert.ok(validateSettings({ pluginHub: null }, current));
});

test('connection tests inspect saved endpoints with bounded reads and no raw failure details', async t => {
  t.mock.method(config, 'getConfig', () => ({ scriptAiBaseUrl: 'https://ai.invalid', scriptAiModel: 'test' }));
  t.mock.method(config, 'getActiveEhrbaseConnection', () => ({ ...c, fhirBaseUrl: 'https://fhir.invalid' }));
  t.mock.method(patients, 'getPatientCreationConfiguration', () => ({ mode: 'fhir', configured: true }));
  t.mock.method(connections, 'getEhrbaseRequestConfig', async () => ({ ehrbaseUrl: c.url, headers: {} }));
  t.mock.method(providers, 'get', () => ({ manage: { listTerminologies: async () => [] } }));
  const paths = [];
  t.mock.method(axios, 'get', async (url, opts) => {
    paths.push(url);
    assert.equal(opts.maxRedirects, 0);
    assert.ok(opts.timeout > 0);
    if (url.endsWith('metadata')) return { data: { resourceType: 'CapabilityStatement' } };
    if (url.endsWith('models')) return { data: { data: [{ id: 'test' }] } };
    return { data: [] };
  });
  for (const service of ['ehrbase','fhir','ai']) assert.equal((await checkSetting(service)).state,'ok');
  assert.deepEqual(paths,['https://test.invalid/definition/template/adl1.4','https://fhir.invalid/fhir/R4/metadata','https://ai.invalid/models']);
  assert.equal((await checkSetting('terminology')).state,'warning');
  providers.get.mock.mockImplementation(() => ({ manage: { listTerminologies: async () => [{}] } }));
  assert.match((await checkSetting('terminology')).message, /1 eigener Katalog$/);
  assert.equal(await checkSetting('other'), undefined);
  axios.get.mock.mockImplementation(async () => { throw Error('private upstream details'); });
  const result = await checkSetting('ai');
  assert.equal(result.state,'error');
  assert.doesNotMatch(result.message,/private/);
});

test('failed file writes do not activate unpersisted settings', t => {
  const fs = require('node:fs');
  t.mock.method(fs, 'mkdirSync', () => undefined);
  t.mock.method(fs, 'writeFileSync', () => { throw Error('disk full'); });
  assert.throws(() => config.saveConfig({ patientSyncIntervalSeconds: 500 }), /disk full/);
  assert.equal(config.getSafeConfig().patientSyncIntervalSeconds, 60);
  assert.throws(() => config.savePluginSettings('dummy', { enabled: true }), /disk full/);
  assert.deepEqual(config.getPluginSettings('dummy'), {});
});
