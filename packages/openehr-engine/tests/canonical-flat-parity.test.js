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

test('a document is stored in the language of its form', () => {
  const [, template] = [...templates()][0];
  const form = formFor(template, 0);
  const values = valuesFor(form, 1);
  const languages = (definition, context) => {
    const composition = buildCanonicalComposition(definition, values, template.tree, context);
    const found = new Set();
    JSON.stringify(composition, (key, value) => { if (key === 'language') found.add(value.code_string); return value; });
    return [...found, toOpenEhrFlatComposition(definition, values, context, template.tree)['ctx/language']];
  };
  const english = { ...form, settings: { ...form.settings, defaultLocale: 'en-GB' } };
  assert.deepEqual(languages(english), ['en', 'en']);
  assert.deepEqual(languages({ ...form, settings: { ...form.settings, defaultLocale: 'de-DE' } }), ['de', 'de']);
  assert.deepEqual(languages(english, { language: 'fr' }), ['fr', 'fr']);
  // Forms that do not name their language keep what they were stored with.
  assert.deepEqual(languages({ ...form, settings: {} }), ['de', 'en']);
});
