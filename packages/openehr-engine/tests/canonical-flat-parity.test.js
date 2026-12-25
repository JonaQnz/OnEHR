const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCanonicalComposition, toOpenEhrFlatComposition } = require('../dist');
const { collectRuntimeFields } = require('core');
const { flatten, formFor, templates, valuesFor } = require('./support/templateForm');

// A form with several parts is stored as canonical JSON, a single form as FLAT.
// What reaches the document must not depend on that.
const unindexed = (key) => key.replace(/:0(?=[/|]|$)/g, '');

for (const [name, template] of templates()) {
  test(`${name}: every value FLAT writes is in the canonical document`, () => {
    for (const alternative of [0, 1, 2, 3, 4]) {
      const form = formFor(template, alternative);
      for (const rows of [1, 2]) {
        const values = valuesFor(form, rows);
        const context = { time: '2026-01-01T00:00:00Z', composerName: 'Test' };
        const flat = Object.entries(toOpenEhrFlatComposition(form, values, context, template.tree)).filter(([key]) => !key.startsWith('ctx/'));
        for (const { id, binding } of collectRuntimeFields(form)) {
          assert.ok(flat.some(([key]) => key.replace(/:\d+/g, '').startsWith(binding.flatPath)), `${id} is written`);
        }
        const composition = buildCanonicalComposition(form, values, template.tree, context);
        const stored = Object.fromEntries(Object.entries(flatten(composition, template.tree)).map(([key, value]) => [unindexed(key), value]));
        for (const [key, value] of flat) assert.deepEqual(stored[unindexed(key)], value, key);
      }
    }
  });
}
