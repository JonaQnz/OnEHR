const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'formbuilder-data-provider-test-'));
process.env.DATA_DIR = dataDir;

const { installSamplePlugin, SAMPLE_PLUGIN } = require('./support/samplePlugin');
const removeSamplePlugin = installSamplePlugin();
const { loadPluginPackage, unloadPluginPackage } = require('../dist/plugins/pluginRegistry');
const { dataProviderRegistry, getDataProvider } = require('../dist/services/dataProviderRegistry');

test.after(() => {
  removeSamplePlugin();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// A provider a plugin registers exists only while that plugin is loaded,
// like any other plugin capability.
test('a data provider registered by a plugin is not reachable before the plugin loads, and is reachable (and gone again) around its lifecycle', async () => {
  assert.throws(() => getDataProvider('sample-workflow'), /Unknown data provider: sample-workflow/);
  assert.equal(dataProviderRegistry.list().some((provider) => provider.id === 'sample-workflow'), false);

  await loadPluginPackage(SAMPLE_PLUGIN);
  try {
    const provider = getDataProvider('sample-workflow');
    assert.equal(provider.id, 'sample-workflow');
    assert.deepEqual(dataProviderRegistry.list().find((entry) => entry.id === 'sample-workflow'), { id: 'sample-workflow', displayName: 'Sample Workflow', capabilities: ['submit'] });
    // The always-on built-in provider is unaffected either way.
    assert.equal(getDataProvider('ehrbase').id, 'ehrbase');
  } finally {
    unloadPluginPackage(SAMPLE_PLUGIN);
  }

  assert.throws(() => getDataProvider('sample-workflow'), /Unknown data provider: sample-workflow/);
});
