'use strict';
// Installs a plugin from tests/fixtures/plugins next to the real plugins, so
// the loader finds it like any installed package.
const fs = require('node:fs');
const path = require('node:path');

const SAMPLE_PLUGIN = 'formbuilder-test-sample-plugin';
/** Brings a sign-in method for system connections along, as the plugin of a platform does. */
const PLATFORM_PLUGIN = 'formbuilder-test-platform-plugin';

function installSamplePlugin(name = SAMPLE_PLUGIN) {
  const target = path.resolve(__dirname, '../../../../node_modules', name);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(__dirname, '../fixtures/plugins', name), target, { recursive: true });
  return () => fs.rmSync(target, { recursive: true, force: true });
}

/** Installs and switches on the plugin of a platform until the end of the test. */
async function withPlatformPlugin(t) {
  const { loadPluginPackage, unloadPluginPackage } = require('../../dist/plugins/pluginRegistry');
  const remove = installSamplePlugin(PLATFORM_PLUGIN);
  t.after(() => { unloadPluginPackage(PLATFORM_PLUGIN); remove(); });
  await loadPluginPackage(PLATFORM_PLUGIN);
}

module.exports = { SAMPLE_PLUGIN, PLATFORM_PLUGIN, installSamplePlugin, withPlatformPlugin };
