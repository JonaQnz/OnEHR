const assert = require('node:assert/strict');
const test = require('node:test');
const { applyWidgetTake, normalizeWidgetTake, widgetTakeProblems } = require('../dist');

const form = (...children) => ({ layout: { type: 'form', children }, locales: {} });
const field = (id, type = 'input-text', extra = {}) => ({ type, id, name: id, label: id, ...extra });
const options = (...values) => ({ options: values.map((value) => ({ value, text: value })) });
const problems = (source, target, ...fields) => widgetTakeProblems(source, target, { fields });

test('a mapping is normalized to one source per field', () => {
  assert.equal(normalizeWidgetTake(undefined), undefined);
  assert.throws(() => normalizeWidgetTake({ fields: [] }), /target form/);
  assert.throws(() => normalizeWidgetTake({ formId: 'f', fields: [{ to: 'a', from: 'x' }, { to: 'a', value: 'y' }] }), /once/);
  assert.deepEqual(normalizeWidgetTake({ formId: 'f', junk: 1, fields: [{ to: 'a', from: 'x', value: 'y' }, { to: 'b', value: '' }, { to: 'c', value: false }, { to: 'd', fromCase: true }, {}] }),
    { formId: 'f', fields: [{ to: 'a', from: 'x' }, { to: 'c', value: false }, { to: 'd', fromCase: true }] });
});

test('required fields have to be mapped unless the form fills them itself', () => {
  const source = form(field('name'));
  const required = { required: true };
  assert.deepEqual(problems(source, form(field('a', 'input-text', required)), { to: 'a', from: 'name' }), []);
  assert.match(problems(source, form(field('a'), field('b', 'input-text', required)), { to: 'a', from: 'name' })[0], /Pflichtfeld „b“/);
  assert.deepEqual(problems(source, form(field('a'), field('b', 'input-text', { ...required, readOnly: true }), field('c', 'input-text', { ...required, defaultValue: 'x' }),
    { type: 'container', id: 'rows', name: 'rows', repeatable: true, children: [field('d', 'input-text', required)] }), { to: 'a', from: 'name' }), []);
  assert.match(problems(source, form(field('a')))[0], /kein Feld/);
});

test('a mapping that starts an optional part has to fill its mandatory fields', () => {
  const source = form(field('name'));
  const at = (path, requiredWithin) => ({ binding: { path }, ...(requiredWithin ? { requiredWithin } : {}) });
  const target = form(field('severity', 'input-text', at('/diagnosis/severity')), field('title', 'input-text', at('/diagnosis/title', '/diagnosis')), field('note', 'input-text', at('/note')));
  assert.deepEqual(problems(source, target, { to: 'note', from: 'name' }), []);
  assert.match(problems(source, target, { to: 'severity', from: 'name' })[0], /Pflichtfeld „title“/);
  assert.deepEqual(problems(source, target, { to: 'severity', from: 'name' }, { to: 'title', value: 'x' }), []);
});

test('only values that fit without conversion can be mapped', () => {
  const one = (from, to, entry = { from: 'x' }) => problems(form({ ...from, id: 'x', name: 'x' }), form(field('any'), { ...to, id: 'y', name: 'y' }), { to: 'y', ...entry });
  assert.deepEqual(one(field(''), field('', 'textarea')), []);
  assert.equal(one(field('', 'input-number'), field('')).length, 1);
  assert.equal(one(field('', 'input-text', { repeatable: true }), field('')).length, 1);
  assert.deepEqual(one(field('', 'input-select', options('a')), field('', 'input-select', options('a', 'b'))), []);
  assert.equal(one(field('', 'input-select', options('a', 'c')), field('', 'input-select', options('a', 'b'))).length, 1);
  assert.equal(one(field('', 'input-quantity', { unitOptions: ['kg', 'g'] }), field('', 'input-quantity', { unitOptions: ['kg'] })).length, 1);
  assert.match(one(field(''), field(''), { from: 'gone' })[0], /gibt es nicht mehr/);
  const fixed = (to, value) => one(field(''), to, { value }).filter((item) => /feste Wert/.test(item)).length;
  assert.equal(fixed(field('', 'input-select', options('admission')), 'admission'), 0);
  assert.equal(fixed(field('', 'input-select', options('admission')), 'other'), 1);
  assert.equal(fixed(field('', 'input-number'), 'text'), 1);
});

test('values are copied, empty ones stay empty and the source is untouched', () => {
  const source = { name: 'Hypertonie', since: '', codes: ['a'] };
  const values = applyWidgetTake({ fields: [{ to: 'a', from: 'name' }, { to: 'b', from: 'since' }, { to: 'c', from: 'codes' }, { to: 'd', value: 'admission' }, { to: 'e', fromCase: true }] }, source, 'F-1');
  assert.deepEqual(values, { a: 'Hypertonie', c: ['a'], d: 'admission', e: 'F-1' });
  values.c.push('b');
  assert.deepEqual(source.codes, ['a']);
});
