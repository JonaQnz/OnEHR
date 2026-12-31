'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// A new text in the code needs its English translation: `node scripts/locales.mjs` says which are missing.
test('every text of the app and its plugins is translated, with the same placeholders', async () => {
  const { catalogs, problems } = await import('../../../scripts/locales.mjs');
  const all = catalogs();
  assert.ok(all.length > 1);
  for (const catalog of all) {
    const { missing, unused, placeholders } = problems(catalog, 'en');
    assert.deepEqual({ missing, unused, placeholders }, { missing: [], unused: [], placeholders: [] }, catalog.folder);
  }
});
