const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'formbuilder-connection-plugin-test-'));
const configService = require('../dist/services/configService');
const patientService = require('../dist/services/patientService');
const plugins = require('../dist/plugins/pluginRegistry');
const { getEhrbaseRequestConfig, ConnectionAuthUnavailableError } = require('../dist/services/ehrbaseConnectionPlugins');
const { PLATFORM_PLUGIN, installSamplePlugin, withPlatformPlugin } = require('./support/samplePlugin');

test.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const platform = { id: 'platform', name: 'Klinik', url: 'https://ehr.invalid', authPlugin: 'platform-keycloak' };
/** What is stored: the connections, and which plugins somebody switched on. */
function stored(t, connection) {
  t.mock.method(configService, 'getConfig', () => ({ ehrbaseConnections: [connection], pluginPackages: [] }));
  t.mock.method(configService, 'getActiveEhrbaseConnection', () => connection);
}
const errors = (t) => { const seen = []; t.mock.method(console, 'error', (...parts) => { seen.push(parts.join(' ')); }); return seen; };

test('onEHR runs on a plain EHRbase without any connection plugin', async (t) => {
  const basic = { id: 'basic', name: 'EHRbase', url: 'https://ehr.example', authPlugin: 'basic', username: 'u', password: 'p' };
  stored(t, basic);
  const seen = errors(t);
  assert.deepEqual((await getEhrbaseRequestConfig(basic)).auth, { username: 'u', password: 'p' });
  assert.deepEqual(patientService.getPatientCreationConfiguration(), { mode: 'ehrbase', configured: true });
  assert.deepEqual([...plugins.pluginsRequiredBySettings()], []);
  await plugins.loadConfiguredPlugins();
  assert.deepEqual(seen, []);
});

test('a connection whose plugin is not installed fails with a clear message, and the start says so', async (t) => {
  stored(t, platform);
  const seen = errors(t);
  await assert.rejects(() => getEhrbaseRequestConfig(platform), (error) => error instanceof ConnectionAuthUnavailableError && /„Klinik“.*„platform-keycloak“.*installiert und eingeschaltet/.test(error.message));
  await plugins.loadConfiguredPlugins();
  assert.equal(seen.length, 1);
  assert.match(seen[0], /sign-in method that no running plugin offers.*"method":"platform-keycloak","plugin":"not installed"/);
});

test('a plugin announces its sign-in method itself: it starts with the connection and stays on', async (t) => {
  stored(t, platform);
  const remove = installSamplePlugin(PLATFORM_PLUGIN);
  t.after(() => { plugins.unloadPluginPackage(PLATFORM_PLUGIN); remove(); });
  await assert.rejects(() => getEhrbaseRequestConfig(platform), /das Plugin „Test-Plattform“ eingeschaltet/);
  assert.deepEqual([...plugins.pluginsRequiredBySettings()], [[PLATFORM_PLUGIN, 'Klinik']]);

  const seen = errors(t);
  await plugins.loadConfiguredPlugins();
  assert.deepEqual(seen, []);
  assert.equal((await getEhrbaseRequestConfig(platform)).headers.Authorization, 'Bearer test');
  const status = plugins.getPluginPackageStatuses().find(({ packageName }) => packageName === PLATFORM_PLUGIN);
  assert.deepEqual([status.enabled, status.requiredByConnection], [true, 'Klinik']);

  // Only the method in use counts, not everything a plugin could do.
  stored(t, { ...platform, authPlugin: 'another-platform' });
  assert.deepEqual([...plugins.pluginsRequiredBySettings()], []);
});

test('an installed plugin that does not start is named in the log', async (t) => {
  stored(t, platform);
  const remove = installSamplePlugin(PLATFORM_PLUGIN);
  t.after(remove);
  fs.writeFileSync(path.resolve(__dirname, '../../../node_modules', PLATFORM_PLUGIN, 'index.js'), 'throw new Error("broken");');
  const seen = errors(t);
  await plugins.loadConfiguredPlugins();
  assert.match(seen.at(-1), new RegExp(`no running plugin offers.*"plugin":"${PLATFORM_PLUGIN}"`));
});

test('where the plugin creates patients, this goes through FHIR and fails closed for incomplete settings', async (t) => {
  await withPlatformPlugin(t);
  stored(t, platform);
  const incomplete = patientService.getPatientCreationConfiguration();
  assert.equal(incomplete.mode, 'fhir');
  assert.equal(incomplete.configured, false);
  assert.match(incomplete.error, /FHIR API.*Person-Formular.*Mapping Vorname/);

  stored(t, { ...platform, fhirBaseUrl: 'https://fhir.invalid', fhirPatientFormId: 'person-form-parent', fhirPatientMapping: { firstName: 'first', lastName: 'last' } });
  assert.deepEqual(patientService.getPatientCreationConfiguration(), { mode: 'fhir', configured: true, formId: 'person-form-parent' });
});
