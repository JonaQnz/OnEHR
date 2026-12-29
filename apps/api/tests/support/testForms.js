const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Forms with scripts and terminologies, shared with the web tests: there the
// real script runtime fills them in, here the values it submits are stored.
const directory = join(__dirname, '../../../../tests/fixtures/test-forms');
const read = (name) => readFileSync(join(directory, name), 'utf8');

const testForm = (name) => ({
  version: '0.1.0-draft', schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: {}, extensions: {},
  ...JSON.parse(read(`${name}.form.json`)),
  formScript: { language: 'typescript', source: read(`${name}.script.ts`), compiled: '', generatedTypes: '', diagnostics: [] },
});
const testValues = (name) => JSON.parse(read('values.json'))[name];

module.exports = { testForm, testValues };
