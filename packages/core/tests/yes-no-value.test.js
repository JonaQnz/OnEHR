const assert = require('node:assert/strict');
const test = require('node:test');
const { validateRuntimeValues, yesNoValue } = require('../dist');

const form = (field) => ({
  layout: { type: 'form', children: [{ id: 'allergy', label: 'Allergie', binding: { path: '/a', rmType: 'DV_BOOLEAN' }, ...field }] },
});
const both = [{ value: 'true', text: 'Ja' }, { value: 'false', text: 'Nein' }];
const codes = (definition, allergy) => validateRuntimeValues(definition, { allergy }).issues.map((issue) => issue.code);

test('yes and no as a boolean, as an option value and as one ticked box', () => {
  for (const yes of [true, 'true', ['true']]) assert.equal(yesNoValue(yes), true);
  for (const no of [false, 'false', ['false']]) assert.equal(yesNoValue(no), false);
  for (const neither of [undefined, null, '', 'nein', 0, 1, [], ['true', 'false']]) assert.equal(yesNoValue(neither), undefined);
});

test('a yes/no field shown as a list accepts yes and no in either form, and nothing else', () => {
  const list = form({ type: 'input-select', options: both });
  for (const value of ['true', 'false', true, false]) assert.deepEqual(codes(list, value), []);
  assert.deepEqual(codes(list, 'vielleicht'), ['type']);
});

test('an archetype that allows only one answer refuses the other', () => {
  const onlyYes = form({ type: 'input-select', options: [both[0]] });
  assert.deepEqual(codes(onlyYes, 'true'), []);
  assert.deepEqual(codes(onlyYes, 'false'), ['option']);
});
