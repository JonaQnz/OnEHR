const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'formbuilder-plugin-test-'));
process.env.DATA_DIR = dataDir;
process.env.FORM_BUILDER_PLUGINS = 'formbuilder-test-sample-plugin,formbuilder-missing-plugin';
const { installSamplePlugin } = require('./support/samplePlugin');
const removeSamplePlugin = installSamplePlugin();

const {
  pluginRegistry,
  loadPluginPackage,
  unloadPluginPackage,
  getPluginPackageStatuses,
} = require('../dist/plugins/pluginRegistry');

test.after(() => {
  removeSamplePlugin();
  delete process.env.FORM_BUILDER_PLUGINS;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('loads an npm plugin and unloads its contributions', async () => {
  const manifest = await loadPluginPackage('formbuilder-test-sample-plugin');
  assert.equal(manifest.id, 'org.test.sample');
  assert.equal(pluginRegistry.snapshot().contributions.length, 7);
  assert.deepEqual(pluginRegistry.snapshot().contributions.filter((item) => ['designer', 'runtime', 'dataProvider'].includes(item.extensionPoint)).map((item) => item.extensionPoint).sort(), ['dataProvider', 'designer', 'runtime']);
  assert.equal(getPluginPackageStatuses()[0].enabled, true);
  const widgetPackage = pluginRegistry.snapshot().contributions.find((item) => item.extensionPoint === 'widget');
  assert.equal(widgetPackage.packageId, 'clinical');
  assert.equal(widgetPackage.widgets[0].aqlFunction.packageName, 'laboratory');

  const result = await pluginRegistry.runHook('beforeFormSave', { form: {}, data: {} });
  assert.equal(result.data.extensions['org.test.sample'].checked, true);

  assert.equal(unloadPluginPackage('formbuilder-test-sample-plugin'), true);
  assert.equal(pluginRegistry.snapshot().contributions.length, 0);
  assert.equal(getPluginPackageStatuses()[0].enabled, false);
});

test('unloading a plugin package clears it from require.cache so a reload re-requires it, not the stale cached module', async () => {
  await loadPluginPackage('formbuilder-test-sample-plugin');
  // package.json itself is never require.cache'd (Node reads it directly off
  // disk while resolving, not through the module-cache path) - the entry
  // file require(normalizedName) actually loaded is what to check.
  const entryPath = require.resolve('formbuilder-test-sample-plugin');
  assert.ok(require.cache[entryPath], 'expected the package entry module to be require-cached after loading');

  assert.equal(unloadPluginPackage('formbuilder-test-sample-plugin'), true);
  assert.equal(require.cache[entryPath], undefined, 'expected unload to clear the package entry module from require.cache');

  // A reload after unload must still work end-to-end, not just leave the
  // cache empty - this is the actual point of clearing it.
  const manifest = await loadPluginPackage('formbuilder-test-sample-plugin');
  assert.equal(manifest.id, 'org.test.sample');
  assert.equal(pluginRegistry.snapshot().contributions.length, 7);
  assert.equal(unloadPluginPackage('formbuilder-test-sample-plugin'), true);
});

test('keeps a missing configured package visible as an error', async () => {
  await assert.rejects(loadPluginPackage('formbuilder-missing-plugin'), /Unable to load plugin/);
  const status = getPluginPackageStatuses().find((item) => item.packageName === 'formbuilder-missing-plugin');
  assert.equal(status.enabled, false);
  assert.match(status.error, /Unable to load plugin/);
});

test('lists installed plugins that are switched off, so they can be switched on', async () => {
  const entry = () => getPluginPackageStatuses().find((item) => item.packageName === 'formbuilder-plugin-icd10gm');
  assert.deepEqual([entry().enabled, entry().label, entry().version], [false, 'ICD-10-GM-Import (BfArM)', '1.0.0']);
  const names = getPluginPackageStatuses().map((item) => item.packageName);
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.includes('formbuilder-mcp-server'));

  await loadPluginPackage('formbuilder-plugin-icd10gm');
  assert.equal(entry().enabled, true);
  assert.equal(pluginRegistry.listTerminologySources().length, 1);
  assert.equal(unloadPluginPackage('formbuilder-plugin-icd10gm'), true);
  assert.equal(entry().enabled, false);
  assert.equal(pluginRegistry.listTerminologySources().length, 0);
});

test('refuses a plugin that wants more than its package.json announces', async (t) => {
  const root = path.resolve(__dirname, '../../../node_modules/formbuilder-test-greedy');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'formbuilder-test-greedy', version: '1.0.0', main: 'index.js', dependencies: { 'plugin-api': '*' }, onehr: { permissions: ['form:read'] } }));
  fs.writeFileSync(path.join(root, 'index.js'), `module.exports = { manifest: { id: 'greedy', version: '1.0.0', apiVersion: '1.0', name: 'Greedy', extensionPoints: ['field'], permissions: ['form:read', 'ehrbase:write'] }, activate() {} };`);
  await assert.rejects(loadPluginPackage('formbuilder-test-greedy'), /ehrbase:write/);
  assert.equal(getPluginPackageStatuses().find((item) => item.packageName === 'formbuilder-test-greedy').enabled, false);
});

test('marks plugins that the environment switches on again', () => {
  const status = (name) => getPluginPackageStatuses().find((item) => item.packageName === name);
  assert.equal(status('formbuilder-test-sample-plugin').fromEnvironment, true);
  assert.equal(status('formbuilder-plugin-icd10gm').fromEnvironment, false);
});
