const assert = require('node:assert/strict');
const test = require('node:test');
const { unboundFields } = require('../dist');

const names = (children, extra = {}) => unboundFields({ layout: { type: 'form', children }, locales: {}, bindings: {}, ...extra }).map((field) => field.id);
const binding = { path: '/content[at0001]/value', flatPath: 'a/b', rmType: 'DV_TEXT' };

test('names every field without an openEHR binding, also in rows of a group', () => {
  assert.deepEqual(names([
    { type: 'input-text', id: 'bound', binding },
    { type: 'input-text', id: 'free' },
    { type: 'input-text', id: 'empty', binding: { path: '', flatPath: '' } },
    { type: 'container', id: 'rows', repeatable: true, children: [{ type: 'input-text', id: 'inner' }] },
  ]), ['free', 'empty', 'inner']);
});

test('texts and buttons hold no answer, calculated fields come back by themselves', () => {
  assert.deepEqual(names([{ type: 'text', id: 'heading' }, { type: 'button', id: 'send' }, { type: 'input-number', id: 'sum' }, { type: 'input-number', id: 'other' }],
    { formScript: { source: 'form.computed("sum", {}); // form.computed("other", {})' } }), ['other']);
});

test('a binding kept in the field registry of an older definition counts', () => {
  assert.deepEqual(names([{ type: 'input-text', id: 'a', name: 'template/a' }], { bindings: { 'template/a': { openehr: binding } } }), []);
});
