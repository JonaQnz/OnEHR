'use strict';

/** The clinical example: made of the single packages, with a case that can be entered as it stands. */
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { openScript, fieldsOf } = require('./basis-script-runner');
const { build, card, serialize, sources } = require('../../examples/bundles/quellen/aufnahme');

const root = resolve(__dirname, '../../examples/bundles');
const raw = readFileSync(join(root, 'aufnahme/aufnahme.json'), 'utf8');
const bundle = JSON.parse(raw);
const example = JSON.parse(readFileSync(join(root, 'aufnahme/beispielfall.json'), 'utf8'));
const section = (name) => bundle.content.forms.find((form) => form.name === name).definition;

test('the package matches its source and its card', async () => {
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'aufnahme/card.json'), 'utf8')), card(bundle, raw));
  if (existsSync(resolve(__dirname, '../../apps/api/dist/services/formBundleService.js'))) assert.equal(serialize(await build()), raw);
});

test('every part is the one from the single package, so an import reuses it', () => {
  const single = new Map(sources.flatMap((slug) => require(join(root, slug, slug + '.json')).manifest.items).map((item) => [item.key, item.checksum]));
  for (const item of bundle.manifest.items.filter((entry) => entry.key !== bundle.manifest.root)) assert.equal(single.get(item.key), item.checksum, item.name);
  assert.deepEqual(bundle.manifest.requirements.scriptConnectors, []);
  assert.deepEqual(bundle.manifest.requirements.externalTerminologies, []);
});

test('the example case fits the forms and gives the results it promises', () => {
  const results = {};
  for (const { formular, werte } of [...example.vorwerte.map((werte) => ({ formular: 'Vitalzeichen mit NEWS2', werte })), ...example.aufnahme]) {
    const definition = section(formular);
    const script = openScript(definition);
    script.enter(werte);
    assert.deepEqual(script.problems(), [], formular);
    for (const field of fieldsOf(definition)) {
      const value = werte[field.id];
      if (field.required && !field.alwaysHidden) assert.ok(value !== undefined, `${formular}: ${field.id} is mandatory`);
      if (field.options && value !== undefined) assert.ok(field.options.some((option) => option.value === value), `${formular}: ${field.id} has no option ${value}`);
    }
    Object.assign(results, script.values);
  }
  assert.deepEqual({ NEWS2: results.news2, BMI: results.bmi.magnitude, Packungsjahre: results.packungsjahre.magnitude, 'Barthel-Index': results.summe }, example.berechnet);
});
