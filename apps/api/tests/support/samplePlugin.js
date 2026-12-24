'use strict';
// Installs the sample plugin from tests/fixtures/plugins next to the real
// plugins, so the loader finds it like any installed package.
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'formbuilder-test-sample-plugin';
const target = path.resolve(__dirname, '../../../../node_modules', NAME);

function installSamplePlugin() {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(__dirname, '../fixtures/plugins', NAME), target, { recursive: true });
  return () => fs.rmSync(target, { recursive: true, force: true });
}

module.exports = { SAMPLE_PLUGIN: NAME, installSamplePlugin };
