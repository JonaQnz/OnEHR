const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCanonicalComposition, fromOpenEhrFlatComposition, toOpenEhrFlatComposition } = require('../dist');

// "No" from a list is the text 'false', which used to be stored as yes.
const ENTRY = '/content[openEHR-EHR-ADMIN_ENTRY.a.v1]';
const PATH = `${ENTRY}/data[at0001]/items[at0002]`;
const tree = {
  id: 'a', name: 'A', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.encounter.v1',
  children: [
    { id: 'category', name: 'category', rmType: 'DV_CODED_TEXT', min: 1, max: 1, aqlPath: '/category', inputs: [{ suffix: 'code', type: 'CODED_TEXT', list: [{ value: '433', label: 'event' }] }] },
    { id: 'entry', name: 'Entry', rmType: 'ADMIN_ENTRY', min: 0, max: 1, nodeId: 'openEHR-EHR-ADMIN_ENTRY.a.v1', aqlPath: ENTRY, children: [
      { id: 'allergy', name: 'Allergy', rmType: 'DV_BOOLEAN', min: 0, max: 1, nodeId: 'at0002', aqlPath: PATH },
    ] },
  ],
};
const definition = (field) => ({
  sourceTemplates: [{ alias: 'a', id: 'a.v1', version: '1.0.0', type: 'openEhrWebTemplate' }], bindings: {},
  layout: { type: 'form', children: [{ id: 'allergy', label: 'Allergie', binding: { path: PATH, flatPath: 'a/entry/allergy', rmType: 'DV_BOOLEAN' }, ...field }] },
});
const list = definition({ type: 'input-select', options: [{ value: 'true', text: 'Ja' }, { value: 'false', text: 'Nein' }] });
const box = definition({ type: 'input-boolean' });
const canonical = (form, allergy) => buildCanonicalComposition(form, { allergy }, tree).content[0].data.items[0].value;

test('no is stored as no, whichever way the field is shown', () => {
  for (const [form, value, expected] of [[list, 'false', false], [list, 'true', true], [box, false, false], [box, true, true]]) {
    assert.deepEqual(canonical(form, value), { _type: 'DV_BOOLEAN', value: expected });
    assert.strictEqual(toOpenEhrFlatComposition(form, { allergy: value })['a/entry/allergy'], expected);
  }
});

test('what is neither yes nor no is refused instead of being stored as yes', () => {
  assert.throws(() => canonical(list, 'vielleicht'), /Allergie: Bitte Ja oder Nein auswählen/);
  assert.throws(() => toOpenEhrFlatComposition(list, { allergy: 'vielleicht' }), /Bitte Ja oder Nein auswählen/);
});

test('a stored answer comes back the way the field holds it', () => {
  for (const stored of [true, false]) {
    assert.strictEqual(fromOpenEhrFlatComposition(list, { 'a/entry/allergy': stored }).allergy, String(stored));
    assert.strictEqual(fromOpenEhrFlatComposition(box, { 'a/entry/allergy': stored }).allergy, stored);
  }
});

test('a field for one value gets one value, also where the template allows several', () => {
  const text = (repeatable) => definition({ type: 'input-text', repeatable, binding: { path: PATH, flatPath: 'a/entry/note', rmType: 'DV_TEXT' } });
  const one = { 'a/entry/note:0': 'erster' };
  assert.equal(fromOpenEhrFlatComposition(text(false), one).allergy, 'erster');
  assert.deepEqual(fromOpenEhrFlatComposition(text(true), one).allergy, ['erster']);
  // More than the field can show is not shortened silently.
  assert.deepEqual(fromOpenEhrFlatComposition(text(false), { ...one, 'a/entry/note:1': 'zweiter' }).allergy, ['erster', 'zweiter']);
});
