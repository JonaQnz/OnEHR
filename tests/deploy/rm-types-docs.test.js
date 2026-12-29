'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { TYPES } = require('../fixtures/rm-types');

// tests/integration/rm-types.test.js proves the list against an EHRbase, this keeps the page true to the list.
test('docs/rm-data-types.md says what was measured', () => {
  const page = readFileSync(resolve(__dirname, '../../docs/rm-data-types.md'), 'utf8');
  const rows = [...page.matchAll(/^\| `(DV_[^`]+)` \| [^|]+ \| \S+ (Full|Partial|None)/gm)].map(([, name, support]) => [name, support.toLowerCase()]);
  assert.deepEqual(rows, TYPES.map(({ name, support }) => [name, support]));
});
