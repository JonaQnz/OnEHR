'use strict';

// Test script contract tests.
//
// The n8n plugin suite must run as part of the root `npm test` without a
// redundant rebuild, and `npm test --workspace=formbuilder-example-n8n-plugin`
// must still build and test on its own. These tests read both package.json
// files straight from the repository root, so a change that silently drops or
// duplicates a step fails here first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

const rootPackage = readJson('package.json');
const n8nPackage = readJson('packages/example-n8n-plugin/package.json');

test('root test starts with build:packages, which builds the n8n plugin', () => {
  const rootTest = rootPackage.scripts.test;
  assert.ok(rootTest.startsWith('npm run build:packages'));
  assert.ok(rootPackage.scripts['build:packages'].includes('formbuilder-example-n8n-plugin'));
});

test('build:packages builds the vendored react-form-builder2 that apps/web imports', () => {
  // apps/web imports react-form-builder2 (main: lib/index.js) and
  // react-form-builder2/dist/app.css. Both are gitignored build output of
  // build:lib, so the root `npm test` must build them before the web suite.
  assert.ok(
    rootPackage.scripts['build:packages'].includes('npm run build:lib --workspace=react-form-builder2'),
  );
});

test('root test runs the n8n unit suite via test:unit', () => {
  assert.ok(
    rootPackage.scripts.test.includes(
      'npm run test:unit --workspace=formbuilder-example-n8n-plugin'
    )
  );
});

test('root test keeps the API and plugin-api suites', () => {
  assert.ok(rootPackage.scripts.test.includes('npm run test --workspace=api'));
  assert.ok(rootPackage.scripts.test.includes('npm run test --workspace=plugin-api'));
});

test('root test does not rebuild the n8n plugin through its test script', () => {
  assert.ok(
    !rootPackage.scripts.test.includes(
      'npm run test --workspace=formbuilder-example-n8n-plugin'
    )
  );
});

test('n8n test:unit runs the test files directly', () => {
  assert.equal(n8nPackage.scripts['test:unit'], 'node --test tests/*.test.js');
});

test('n8n test still builds and ends with the unit suite', () => {
  const n8nTest = n8nPackage.scripts.test;
  assert.ok(n8nTest.includes('npm run build --workspace=plugin-api'));
  assert.ok(n8nTest.endsWith('npm run test:unit'));
});

test('n8n test suite has exactly four test files', () => {
  const testsDir = path.join(ROOT, 'packages/example-n8n-plugin/tests');
  const files = fs.readdirSync(testsDir).filter((file) => file.endsWith('.test.js'));
  assert.equal(files.length, 4);
});
