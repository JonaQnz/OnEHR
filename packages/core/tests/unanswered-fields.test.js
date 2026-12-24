const assert = require('node:assert/strict');
const test = require('node:test');
const { createInitialRuntimeValues, summarizeRuntimeValues, validateRuntimeValues } = require('../dist');

const quantity = (extra = {}) => ({ type: 'input-quantity', id: 'awake', label: 'Wachzeit', unitOptions: [{ unit: 'min', min: 0 }], defaultValue: { unit: 'min', magnitude: null }, ...extra });
const proportion = (extra = {}) => ({ type: 'input-proportion', id: 'spo2', label: 'SpO2', proportionType: 'percent', ...extra });
const form = (...children) => ({ layout: { type: 'form', children } });
const codes = (definition, values) => validateRuntimeValues(definition, values).issues.map((issue) => issue.code);

test('an optional quantity may stay as the form opened it, unit preselected', () => {
  const definition = form(quantity());
  assert.deepEqual(codes(definition, createInitialRuntimeValues(definition)), []);
  for (const magnitude of [null, '', undefined]) assert.deepEqual(codes(definition, { awake: { unit: 'min', magnitude } }), []);
});

test('a required quantity without a number is reported as missing, not as wrong', () => {
  const definition = form(quantity({ required: true }));
  assert.deepEqual(codes(definition, { awake: { unit: 'min', magnitude: null } }), ['required']);
});

test('garbage in place of the number still is an error, and zero is an answer', () => {
  assert.deepEqual(codes(form(quantity()), { awake: { unit: 'min', magnitude: 'abc' } }), ['type']);
  assert.deepEqual(codes(form(quantity()), { awake: 'abc' }), ['type']);
  assert.deepEqual(codes(form(quantity({ required: true })), { awake: { unit: 'min', magnitude: 0 } }), []);
});

test('the same holds inside repeated groups', () => {
  const definition = form({ type: 'container', id: 'rows', label: 'Zeilen', repeatable: true, children: [quantity()] });
  assert.deepEqual(codes(definition, { rows: [{ awake: { unit: 'min', magnitude: null } }, { awake: { unit: 'min', magnitude: 5 } }] }), []);
});

test('a proportion counts as unanswered only while nothing but an implied denominator is there', () => {
  assert.deepEqual(codes(form(proportion()), { spo2: { numerator: '', denominator: 100 } }), []);
  assert.deepEqual(codes(form(proportion({ proportionType: 'ratio' })), { spo2: { numerator: '', denominator: '' } }), []);
  assert.deepEqual(codes(form(proportion({ proportionType: 'ratio' })), { spo2: { numerator: '', denominator: 128 } }), ['type']);
  assert.deepEqual(codes(form(proportion({ required: true })), { spo2: { numerator: null } }), ['required']);
});

test('the one-line summary shows dates and decimals as people write them', () => {
  const definition = form({ type: 'input-date-time', id: 'at', label: 'Zeit' }, { type: 'input-date', id: 'on', label: 'Tag' }, quantity(), { type: 'input-number', id: 'n', label: 'Zahl' });
  assert.equal(summarizeRuntimeValues(definition, { at: '2026-12-23T22:30:00', on: '1958-04-12', awake: { magnitude: 7.5, unit: 'min' }, n: 2.5 }),
    'Zeit: 23.12.2026, 22:30 · Tag: 12.04.1958 · Wachzeit: 7,5 min · Zahl: 2,5');
});

test('a code without its text is reported instead of being lost on saving', () => {
  const coded = (extra) => form({ type: 'input-text', id: 'group', label: 'Gruppe', codeMappings: { enabled: true, terminologies: [{ id: 't', label: 'T' }], ...extra } });
  assert.deepEqual(codes(coded(), { group: { value: '', mappings: [{ terminologyId: 't', code: 'MED' }] } }), ['required']);
  assert.deepEqual(codes(coded(), { group: { value: '', mappings: [{ terminologyId: 't', code: ' ' }] } }), []);
  assert.deepEqual(codes(coded(), { group: { value: 'Medikament', mappings: [{ terminologyId: 't', code: 'MED' }] } }), []);
  // An empty row is no code where one is mandatory.
  assert.deepEqual(codes(coded({ requireMapping: true }), { group: { value: 'Medikament', mappings: [{ terminologyId: 't', code: '' }] } }), ['mapping-required']);
});
