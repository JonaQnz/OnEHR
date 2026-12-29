const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCanonicalComposition, findMissingAnswers, toOpenEhrFlatComposition } = require('../dist');
const { collectRuntimeFields } = require('core');
const { flatten, formFor, templates, valuesFor } = require('./support/templateForm');

const DOCUMENT_TIME = '2026-06-01T00:00:00Z';
const build = (form, values, tree) => buildCanonicalComposition(form, values, tree, { time: DOCUMENT_TIME, composerName: 'Test' });
const clone = (value) => JSON.parse(JSON.stringify(value));
/** A stored document without anything a field has written. */
const without = (document, { binding }) => Object.fromEntries(Object.entries(document)
  .filter(([key]) => !`${key.replace(/:\d+/g, '')}/`.replace('|', '/').startsWith(`${binding.flatPath}/`)));

for (const [name, { tree, ...template }] of templates()) {
  test(`${name}: a complete document lacks nothing, a field that is gone is named`, () => {
    for (const alternative of [0, 1, 2, 3, 4]) {
      const form = formFor({ ...template, tree }, alternative);
      const values = valuesFor(form, 2);
      const document = flatten(build(form, values, tree), tree);
      assert.deepEqual(findMissingAnswers(form, values, document, tree), []);
      if (alternative) continue;
      for (const field of collectRuntimeFields(form)) {
        const missing = findMissingAnswers(form, values, without(document, field), tree);
        assert.deepEqual(missing.map((item) => item.field), [field.label]);
        assert.equal(missing[0].missing, missing[0].answers);
      }
    }
  });
}

const { tree, templateId } = require('./fixtures/test_messreihe.v1.webtemplate.json');
const nodeAt = (place) => place.split('/').reduce((node, id) => node.children.find((child) => child.id === id), tree);
const field = (label, place, extra = {}) => ({ id: label, label, type: 'input-text', binding: { path: nodeAt(place).aqlPath, flatPath: `${tree.id}/${place}`, rmType: nodeAt(place).rmType }, ...extra });
const group = (id, place, ...children) => ({ ...field(id, place), type: 'container', repeatable: true, repeatMax: -1, children });
const form = (...children) => ({
  id: 'form', name: 'Form', version: '1.0.0', locales: {}, bindings: {},
  sourceTemplates: [{ alias: 'doc', id: templateId, version: '1.0.0', type: 'openEhrWebTemplate' }], layout: { type: 'form', children },
});
const messungen = group('messungen', 'blutdruck/messung', field('Zeit', 'blutdruck/messung/time'), field('Systolisch', 'blutdruck/messung/systolisch'), field('Beurteilung', 'blutdruck/messung/beurteilung'));
const verordnungen = group('verordnungen', 'medikationsverordnung/verordnung', field('Arzneimittel', 'medikationsverordnung/verordnung/arzneimittel'), field('Takt', 'medikationsverordnung/verordnung/timing'),
  group('dosierungen', 'medikationsverordnung/verordnung/dosierung', field('Menge', 'medikationsverordnung/verordnung/dosierung/menge')));
const mmHg = (magnitude) => ({ magnitude, unit: 'mm[Hg]' });

/** What is missing after `change` has taken something out of the stored document. */
function lacks(definition, values, change = () => {}) {
  const composition = clone(build(definition, values, tree));
  change(Object.fromEntries(composition.content.map((entry) => [entry._type, entry])), composition);
  return findMissingAnswers(definition, values, flatten(composition, tree), tree).map((item) => `${item.field} ${item.missing}/${item.answers}`);
}

test('rows that were not stored are counted, also inside other rows', () => {
  const definition = form(messungen, verordnungen);
  const values = {
    messungen: [{ Systolisch: mmHg(120) }, { Systolisch: mmHg(130), Beurteilung: 'ruhig' }, { Systolisch: mmHg(140) }],
    verordnungen: [{ Arzneimittel: 'A', dosierungen: [{ Menge: 1 }, { Menge: 2 }] }, { Arzneimittel: 'B', dosierungen: [{ Menge: 3 }] }],
  };
  assert.deepEqual(lacks(definition, values), []);
  assert.deepEqual(lacks(definition, values, ({ OBSERVATION, INSTRUCTION }) => {
    OBSERVATION.data.events.splice(1);
    INSTRUCTION.activities.splice(1);
  }), ['Systolisch 2/3', 'Beurteilung 1/1', 'Arzneimittel 1/2', 'Menge 1/3']);
  // As the documents of autumn 2026: the entries are not there at all.
  assert.deepEqual(lacks(definition, values, (_, composition) => { composition.content = []; }), ['Systolisch 3/3', 'Beurteilung 1/1', 'Arzneimittel 2/2', 'Menge 3/3']);
});

test('a blank row and a unit without a number are no answers', () => {
  assert.deepEqual(lacks(form(messungen), { messungen: [{ Systolisch: mmHg(120) }, {}, { Systolisch: { unit: 'mm[Hg]' } }, { Systolisch: mmHg(130) }] }), []);
});

test('what onEHR fills in itself does not stand for an answer; the fields come in the order of the form', () => {
  const definition = form(messungen, verordnungen, field('Anweisung', 'medikationsverordnung/narrative'), field('Beginn', 'context/start_time'), field('Ort', 'context/setting', { options: [{ value: '228', text: 'primary medical care', terminology: 'openehr' }] }));
  const values = {
    messungen: [{ Zeit: '2026-01-01T09:30', Systolisch: mmHg(120) }, { Systolisch: mmHg(130) }], verordnungen: [{ Arzneimittel: 'A', Takt: 'R2/PT12H' }],
    Ort: '228', Beginn: '2026-01-01T09:00:00Z', Anweisung: 'abends',
  };
  assert.deepEqual(lacks(definition, values), []);
  assert.deepEqual(lacks(definition, values, ({ OBSERVATION, INSTRUCTION }, { context }) => {
    for (const event of OBSERVATION.data.events) event.time.value = DOCUMENT_TIME;
    INSTRUCTION.activities[0].timing.value = 'R1';
    INSTRUCTION.narrative.value = 'Medikationsverordnung';
    context.start_time.value = DOCUMENT_TIME;
    context.setting.defining_code.code_string = '238';
  }), ['Zeit 1/1', 'Takt 1/1', 'Anweisung 1/1', 'Beginn 1/1', 'Ort 1/1']);
});

test('an answer is found whatever type it was stored with, and named once', () => {
  const place = 'laborbefund/befund/analyt/ergebnis';
  const definition = form(field('Ergebnis', `${place}/text_value`));
  assert.deepEqual(findMissingAnswers(definition, { Ergebnis: '14' }, { [`${tree.id}/${place}/quantity_value|magnitude`]: 14 }, tree), []);
  // Text and attached codes are several paths of one field.
  const coded = form(field('Messort', 'blutdruck/messort', { codeMappings: { enabled: true } }));
  const values = { Messort: { value: 'Oberarm', mappings: [{ terminologyId: 'urn:test', code: '1', match: '=' }, { terminologyId: 'urn:test', code: '2', match: '<' }] } };
  const flat = toOpenEhrFlatComposition(coded, values, {}, tree);
  assert.deepEqual(findMissingAnswers(coded, values, flat, tree), []);
  assert.deepEqual(findMissingAnswers(coded, values, {}, tree), [{ field: 'Messort', answers: 1, missing: 1 }]);
  const text = Object.fromEntries(Object.entries(flat).filter(([key]) => !key.includes('_mapping')));
  assert.deepEqual(findMissingAnswers(coded, values, text, tree), [{ field: 'Messort', answers: 2, missing: 2 }]);
});

test('an answer the template has no place for is missing as well', () => {
  const gone = field('Weg', 'blutdruck/messort');
  gone.binding = { path: gone.binding.path.replace('at0014', 'at9999'), flatPath: `${tree.id}/blutdruck/weg`, rmType: 'DV_TEXT' };
  assert.deepEqual(findMissingAnswers(form(gone), { Weg: 'x' }, { [`${tree.id}/blutdruck/messort`]: 'x' }, tree), [{ field: 'Weg', answers: 1, missing: 1 }]);
  // Older forms bind an id without a field in the layout.
  const older = { ...form(), bindings: { ort: { openehr: field('', 'blutdruck/messort').binding } } };
  assert.deepEqual(findMissingAnswers(older, { ort: 'x' }, {}, tree), [{ field: 'ort', answers: 1, missing: 1 }]);
});
