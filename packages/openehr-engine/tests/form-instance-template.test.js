const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { model, file } = require('../templates/form-instance');
const { buildOpt } = require('../../../examples/bundles/quellen/templates');

test('the shipped template of the form instance is the one its model describes', () => {
  assert.equal(readFileSync(file, 'utf8'), buildOpt(model));
});

test('its archetypes are neutral drafts and every field has a node of its own', () => {
  const [entry] = model.entries;
  const components = entry.items.find((item) => item.cluster);
  for (const id of [model.composition, entry.archetype, components.cluster]) assert.match(id, /^openEHR-EHR-[A-Z_]+\.form_[a-z_]+\.v0$/);
  for (const items of [entry.items.filter((item) => !item.cluster), components.items]) assert.equal(new Set(items.map((item) => item.at)).size, items.length);
});
