const assert = require('node:assert/strict');
const test = require('node:test');
const { applyFormChanges, buildCanonicalComposition, toOpenEhrFlatComposition } = require('../dist');

const ENTRY = '/content[openEHR-EHR-ADMIN_ENTRY.x.v1]';
const leaf = (id, nodeId, extra = {}) => ({ id, name: id, rmType: 'DV_TEXT', min: 0, max: 1, nodeId, aqlPath: `${ENTRY}/data[at0001]/items[${nodeId}]/value`, ...extra });
const tree = {
  id: 'doc', name: 'Doc', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.report.v1', min: 1, max: 1,
  children: [
    { id: 'category', rmType: 'DV_CODED_TEXT', min: 1, max: 1, aqlPath: '/category', inputs: [{ suffix: 'code', type: 'CODED_TEXT', list: [{ value: '433', label: 'event' }] }] },
    {
      id: 'context', name: 'context', rmType: 'EVENT_CONTEXT', min: 1, max: 1, aqlPath: '/context',
      children: [
        // EHRbase lists the items of other_context directly under the context.
        {
          id: 'case_identification', name: 'Case', rmType: 'CLUSTER', min: 0, max: 1, nodeId: 'openEHR-EHR-CLUSTER.case.v0',
          aqlPath: '/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case.v0]',
          children: [{ id: 'case_identifier', name: 'Case identifier', rmType: 'DV_TEXT', min: 0, max: 1, nodeId: 'at0001', aqlPath: '/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case.v0]/items[at0001]/value' }],
        },
        { id: 'start_time', rmType: 'DV_DATE_TIME', min: 1, max: 1, aqlPath: '/context/start_time' },
        { id: 'setting', rmType: 'DV_CODED_TEXT', min: 1, max: 1, aqlPath: '/context/setting' },
      ],
    },
    {
      id: 'entry', name: 'Entry', rmType: 'ADMIN_ENTRY', min: 0, max: 1, nodeId: 'openEHR-EHR-ADMIN_ENTRY.x.v1', aqlPath: ENTRY,
      children: [
        leaf('name', 'at0002'),
        leaf('comment', 'at0003'),
        leaf('clock', 'at0007', { rmType: 'DV_TIME' }),
        leaf('seen', 'at0008', { rmType: 'DV_DATE_TIME' }),
        {
          id: 'drug', name: 'drug', rmType: 'CLUSTER', min: 0, max: -1, nodeId: 'at0004', aqlPath: `${ENTRY}/data[at0001]/items[at0004]`,
          children: ['substance', 'reason'].map((id, index) => ({ id, name: id, rmType: 'DV_TEXT', min: 0, max: 1, nodeId: `at000${index + 5}`, aqlPath: `${ENTRY}/data[at0001]/items[at0004]/items[at000${index + 5}]/value` })),
        },
      ],
    },
  ],
};
const text = (id, path, flatPath) => ({ id, type: 'input-text', label: id, binding: { path, flatPath, rmType: 'DV_TEXT' } });
const fields = {
  name: text('name', `${ENTRY}/data[at0001]/items[at0002]/value`, 'doc/entry/name'),
  comment: text('comment', `${ENTRY}/data[at0001]/items[at0003]/value`, 'doc/entry/comment'),
  case: text('case', '/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case.v0]/items[at0001]/value', 'doc/context/case_identification/case_identifier'),
  clock: { id: 'clock', type: 'input-time', label: 'clock', binding: { path: `${ENTRY}/data[at0001]/items[at0007]/value`, flatPath: 'doc/entry/clock', rmType: 'DV_TIME' } },
  seen: { id: 'seen', type: 'input-date-time', label: 'seen', binding: { path: `${ENTRY}/data[at0001]/items[at0008]/value`, flatPath: 'doc/entry/seen', rmType: 'DV_DATE_TIME' } },
  drugs: {
    id: 'drugs', type: 'container', repeatable: true, repeatMin: 0, repeatMax: -1, binding: { path: `${ENTRY}/data[at0001]/items[at0004]`, rmType: 'CLUSTER' },
    children: [
      text('substance', `${ENTRY}/data[at0001]/items[at0004]/items[at0005]/value`, 'doc/entry/drug/substance'),
      text('reason', `${ENTRY}/data[at0001]/items[at0004]/items[at0006]/value`, 'doc/entry/drug/reason'),
    ],
  },
};
const form = (names, extra = {}) => ({
  id: 'form', name: 'Form', version: '1.0.0', locales: {}, bindings: {},
  sourceTemplates: [{ alias: 'doc', id: 'doc.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children: names.map((name) => fields[name]) }, ...extra,
});
const everything = form(Object.keys(fields));
const TIME = '2024-03-01T10:00:00+01:00';
const clone = (value) => JSON.parse(JSON.stringify(value));

/** A stored document, in both formats the CDR returns. */
function stored(values) {
  const context = { composerName: 'Andere', time: TIME };
  const original = buildCanonicalComposition(everything, values, tree, context);
  original.uid = { _type: 'OBJECT_VERSION_ID', value: 'doc::sys::1' };
  return { original, flat: toOpenEhrFlatComposition(everything, values, context, tree) };
}
const edit = (names, { original, flat }, values) => applyFormChanges(form(names), original, flat, values, tree, { composerName: 'Ich' });
const items = (composition) => composition.content[0].data.items;
const values = { name: 'Asthma', comment: 'fremd', case: 'FALL-1', drugs: [{ substance: 'A', reason: 'a' }, { substance: 'B', reason: 'b' }] };

test('only the changed field differs, everything else including the time stays', () => {
  const document = stored(values);
  const before = clone(document);
  const next = edit(['name'], document, { name: 'COPD' });
  const { uid, ...expected } = clone(document.original);
  items(expected).find((item) => item.archetype_node_id === 'at0002').value.value = 'COPD';
  assert.equal(next.composer.name, 'Ich');
  assert.deepEqual({ ...next, composer: null }, { ...expected, composer: null });
  assert.deepEqual(document, before);
});

test('a context field is written to other_context and changed in place', () => {
  const document = stored(values);
  const identifier = (composition) => composition.context.other_context.items[0].items[0].value.value;
  assert.equal(identifier(document.original), 'FALL-1');
  assert.equal(identifier(edit(['case'], document, { case: 'FALL-2' })), 'FALL-2');
  const without = stored({ name: 'Asthma' });
  assert.equal(without.original.context.other_context, undefined);
  assert.equal(identifier(edit(['case'], without, { case: 'FALL-3' })), 'FALL-3');
});

test('a field can be cleared and filled for the first time', () => {
  const document = stored({ name: 'Asthma', comment: 'fremd' });
  const cleared = edit(['comment'], document, {});
  assert.deepEqual(items(cleared).map((item) => item.archetype_node_id), ['at0002']);
  const filled = edit(['comment'], stored({ name: 'Asthma' }), { comment: 'neu' });
  assert.deepEqual(items(filled).map((item) => item.value.value), ['Asthma', 'neu']);
});

test('a change is refused where the original holds more than the form shows', () => {
  const document = stored(values);
  items(document.original)[0].value.mappings = [{ _type: 'TERM_MAPPING', match: '=', target: { _type: 'CODE_PHRASE', terminology_id: { value: 'x' }, code_string: '1' } }];
  assert.throws(() => edit(['name'], document, { name: 'COPD' }), { name: 'CompositionMergeError', problem: 'hidden' });
  // Another field is not affected, and an unchanged value keeps its mapping.
  assert.deepEqual(items(edit(['name', 'comment'], document, { name: 'Asthma', comment: 'x' }))[0], items(document.original)[0]);
});

test('entries can be added and edited; removing is refused once they hold unknown content', () => {
  const document = stored(values);
  const rows = (composition) => items(composition).filter((item) => item.archetype_node_id === 'at0004').map((row) => row.items.map((item) => item.value.value));
  const loaded = values.drugs;
  assert.deepEqual(rows(edit(['drugs'], document, { drugs: [loaded[0], { ...loaded[1], reason: 'c' }, { substance: 'C' }] })), [['A', 'a'], ['B', 'c'], ['C']]);
  assert.deepEqual(rows(edit(['drugs'], document, { drugs: [loaded[1]] })), [['B', 'b']]);

  items(document.original).find((item) => item.archetype_node_id === 'at0004').items.push({ _type: 'ELEMENT', name: { value: 'dose' }, archetype_node_id: 'at0099', value: { _type: 'DV_TEXT', value: '5 mg' } });
  assert.throws(() => edit(['drugs'], document, { drugs: [loaded[1]] }), { problem: 'hidden' });
  assert.deepEqual(rows(edit(['drugs'], document, { drugs: [{ ...loaded[0], reason: 'c' }, loaded[1]] })), [['A', 'c', '5 mg'], ['B', 'b']]);
});

test('a field bound only in the definition is changed as well, one without a place is refused', () => {
  const { original, flat } = stored(values);
  const bound = (binding) => form([], { bindings: { name: { openehr: binding } } });
  assert.equal(items(applyFormChanges(bound(fields.name.binding), original, flat, { name: 'COPD' }, tree))[0].value.value, 'COPD');
  const gone = text('name', `${ENTRY}/data[at0001]/items[at0099]/value`, 'doc/entry/gone').binding;
  assert.throws(() => applyFormChanges(bound(gone), original, flat, { name: 'COPD' }, tree), { problem: 'unsupported', message: /„name“/ });
});

test('a time the CDR returns with seconds is still the one that was entered', () => {
  // EHRbase 2.30.0 adds them, 2.38.0 does not.
  const document = stored({ name: '10:15', clock: '10:15:00', seen: '2026-03-01T10:15:00' });
  const { uid, ...unchanged } = clone(document.original);
  const same = edit(['name', 'clock', 'seen'], document, { name: '10:15', clock: '10:15', seen: '2026-03-01T10:15' });
  assert.deepEqual({ ...same, composer: null }, { ...unchanged, composer: null });
  const element = (composition, id) => items(composition).find((item) => item.archetype_node_id === id).value.value;
  const later = edit(['name', 'clock', 'seen'], document, { name: '10:15:00', clock: '10:15:30', seen: '2026-03-01T10:16' });
  // The first one is a text, there the seconds are a change.
  assert.deepEqual(['at0002', 'at0007', 'at0008'].map((id) => element(later, id)), ['10:15:00', '10:15:30', '2026-03-01T10:16']);
});
