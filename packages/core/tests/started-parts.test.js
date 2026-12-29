const assert = require('node:assert/strict');
const test = require('node:test');
const { createInitialRuntimeValues, requiredInStartedParts, validateRuntimeValues } = require('../dist');

// A template says of every node how often it occurs in the one above it. What is
// mandatory in a 24 hour mean is needed as soon as there is one, and not before.
const field = (path, extra = {}) => ({ type: 'input-text', id: path.split('/').pop(), label: path.split('/').pop(), binding: { path }, ...extra });
const group = (id, children, extra = {}) => ({ type: 'container', id, label: id, repeatable: true, children, ...extra });
const form = (...children) => ({ layout: { type: 'form', children } });
const messages = (definition, values, options) => validateRuntimeValues(definition, values, options).issues.map(({ path, message }) => `${path}: ${message}`);
const mandatory = (path, name = path) => `${path}: ${name.split('.').pop()} ist ein Pflichtfeld.`;

const mean = form(
  field('/pressure/position'),
  field('/pressure/mean/method', { requiredWithin: '/pressure/mean' }),
  field('/pressure/mean/width', { requiredWithin: '/pressure/mean' }),
  field('/pressure/mean/systolic', { type: 'input-quantity', unitOptions: [{ unit: 'mm[Hg]' }] }),
);

test('a part nobody has started asks for nothing', () => {
  assert.deepEqual(messages(mean, {}), []);
  assert.deepEqual(messages(mean, { position: 'sitting' }), []);
  // What a widget brings along is no answer.
  assert.deepEqual(messages(mean, { method: '', systolic: { magnitude: null, unit: 'mm[Hg]' } }), []);
});

test('a started part names every field it cannot do without', () => {
  assert.deepEqual(messages(mean, { systolic: { magnitude: 0, unit: 'mm[Hg]' } }), [mandatory('method'), mandatory('width')]);
  assert.deepEqual(messages(mean, { method: 'mean' }), [mandatory('width')]);
  assert.deepEqual(messages(mean, { method: 'mean', width: 'PT24H' }), []);
});

test('a field of a started part stays mandatory once it is answered', () => {
  const required = (values) => [...requiredInStartedParts(mean, values)];
  assert.deepEqual(required({ position: 'sitting' }), []);
  assert.deepEqual(required({ method: 'mean' }), ['method', 'width']);
  assert.deepEqual(required({ method: 'mean', width: 'PT24H' }), ['method', 'width']);
});

test('a draft may have gaps in a started part', () => {
  assert.deepEqual(messages(mean, { method: 'mean' }, { mode: 'draft' }), []);
});

test('what every document needs, and what an author insists on, is asked for from the start', () => {
  const definition = form(field('/name', { required: true }), field('/pressure/mean/method', { required: true, requiredWithin: '/pressure/mean' }));
  assert.deepEqual(messages(definition, {}), [mandatory('name'), mandatory('method')]);
});

test('a part with a similar path is another part', () => {
  const definition = form(field('/pressure/mean/method', { requiredWithin: '/pressure/mean' }), field('/pressure/mean2/systolic'));
  assert.deepEqual(messages(definition, { systolic: '120' }), []);
});

test('of several types one element can have, one is enough', () => {
  const definition = form(
    field('/result/value', { id: 'number', label: 'number', requiredWithin: '/result' }),
    field('/result/value', { id: 'text', label: 'text', requiredWithin: '/result' }),
    field('/result/comment'),
  );
  assert.deepEqual(messages(definition, { comment: 'late' }), [mandatory('number'), mandatory('text')]);
  assert.deepEqual(messages(definition, { text: 'negative' }), []);
});

test('a list inside a part needs its entries only with that part', () => {
  const definition = form(field('/order/codes', { repeatable: true, repeatMin: 1, requiredWithin: '/order' }), field('/order/note'));
  assert.deepEqual(messages(definition, { codes: [] }), []);
  assert.deepEqual(messages(definition, { note: 'urgent', codes: [] }), ['codes: codes: Mindestens ein Eintrag nötig.']);
  assert.deepEqual(messages(definition, { note: 'urgent', codes: [''] }), [mandatory('codes[0]', 'codes')]);
  assert.deepEqual(messages(definition, { note: 'urgent', codes: ['A1'] }), []);
});

// A finding can be left out and repeated, a result inside it as well.
const report = (extra) => form(group('findings', [
  field('/report/finding/test', { requiredWithin: '/report/finding' }),
  field('/report/finding/comment'),
  group('results', [
    field('/report/finding/result/name', { requiredWithin: '/report/finding/result' }),
    field('/report/finding/result/value'),
  ]),
], extra));

test('every row is a part of its own, and a blank one is none', () => {
  const definition = report();
  assert.deepEqual(messages(definition, { findings: [{}, { comment: '' }] }), []);
  assert.deepEqual(messages(definition, { findings: [{ comment: 'a' }, {}, { test: 'b' }] }), [mandatory('findings[0].test')]);
});

test('a row inside a row starts both of them', () => {
  const definition = report();
  assert.deepEqual(messages(definition, { findings: [{ results: [{}, { value: '4' }] }] }), [
    mandatory('findings[0].test'), mandatory('findings[0].results[1].name'),
  ]);
  assert.deepEqual(messages(definition, { findings: [{ test: 'blood', results: [{}] }] }), []);
});

test('a row an author insists on has to be filled in', () => {
  const definition = report({ repeatMin: 1 });
  assert.deepEqual(messages(definition, createInitialRuntimeValues(definition)), [mandatory('findings[0].test')]);
  assert.deepEqual(messages(definition, { findings: [{ test: 'blood' }, {}] }), []);
});

// An order needs at least one activity, but nobody needs to order anything.
const order = (...children) => form(
  field('/order/number'),
  group('activities', children, { repeatMin: 1, requiredWithin: '/order' }),
);
const drug = field('/order/activity/drug', { requiredWithin: '/order' });
const note = field('/order/activity/note');

test('the first row of a group that is waiting for its part can stay blank', () => {
  const definition = order(drug, note);
  assert.deepEqual(messages(definition, createInitialRuntimeValues(definition)), []);
  assert.deepEqual(messages(definition, {}), []);
});

test('once the part is started, the blank row names what it needs', () => {
  const definition = order(drug, note);
  assert.deepEqual(messages(definition, { activities: [{ note: 'at night' }] }), [mandatory('activities[0].drug')]);
  assert.deepEqual(messages(definition, { number: '17', activities: [{}] }), [mandatory('activities[0].drug')]);
  assert.deepEqual(messages(definition, { number: '17', activities: [{}, { drug: 'Ramipril' }] }), []);
});

test('the group itself is named where no field of it can be', () => {
  const missing = 'activities: activities: Mindestens ein Eintrag nötig.';
  assert.deepEqual(messages(order(drug, note), { number: '17', activities: [] }), [missing]);
  assert.deepEqual(messages(order(note), { number: '17', activities: [{}] }), [missing]);
  assert.deepEqual(messages(order(note), { number: '17', activities: [{ note: 'at night' }] }), []);
});

test('a form without any of this is checked the way it always was', () => {
  const definition = form(field('/order/number'), group('activities', [field('/order/activity/drug', { required: true })], { repeatMin: 1 }));
  assert.deepEqual(messages(definition, { activities: [{}] }), [mandatory('activities[0].drug')]);
  assert.deepEqual(messages(definition, { activities: [] }), ['activities: activities: Mindestens ein Eintrag nötig.']);
  assert.equal(requiredInStartedParts(definition, { number: '17', activities: [] }).size, 0);
});
