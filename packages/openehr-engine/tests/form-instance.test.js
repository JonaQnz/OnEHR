const assert = require('node:assert/strict');
const test = require('node:test');
const { buildFormInstance, readFormInstance, FormInstanceError, FORM_INSTANCE_TEMPLATE } = require('..');
const { model } = require('../templates/form-instance');

const copyOf = (value) => JSON.parse(JSON.stringify(value));
const document = (uid) => ({ ehrId: 'a4c1', versionUid: `${uid}::local.ehrbase.org::1` });
/** One part twice, one only shown, one left out: every outcome once. */
const instance = () => ({
  formId: 'notaufnahme', formVersion: '2.0.0', formName: 'Notaufnahme – ärztlich', checksum: `v1:sha256:${'a'.repeat(64)}`, createdWith: 'onEHR 1.0.0',
  savedAt: '2026-12-31T10:00:00+01:00', author: { name: 'Dr. Test Person', id: 'test.person', issuer: 'https://login.example' },
  parts: [
    { blockId: 'anamnese', sequence: 1, formId: 'form-anamnese', formVersion: '1.0.0', document: document('doc-1'), outcome: 'created' },
    { blockId: 'vitals', sequence: 1, formId: 'form-vitals', formVersion: '1.2.0', document: document('doc-2'), outcome: 'changed' },
    { blockId: 'vitals', sequence: 2, formId: 'form-vitals', formVersion: '1.2.0', document: document('doc-3'), outcome: 'unchanged' },
    { blockId: 'labor', sequence: 1, formId: 'form-labor', formVersion: '3.0.0', document: document('doc-4'), outcome: 'displayed' },
    { blockId: 'medikation', sequence: 1, formId: 'form-medikation', formVersion: '1.0.0', outcome: 'left-out' },
  ],
});
const items = (written) => written.content[0].data.items;

test('writing and reading a filled-in form gives the same form', () => {
  assert.deepEqual(readFormInstance(copyOf(buildFormInstance(instance()))), instance());
  // Without anything optional.
  const { createdWith: _createdWith, ...plain } = { ...instance(), author: { name: 'Test' }, parts: [] };
  assert.deepEqual(readFormInstance(buildFormInstance(plain, { language: 'de', territory: 'CH' })), plain);
  assert.equal(readFormInstance({ ...buildFormInstance(plain), uid: { value: 'i-1::local.ehrbase.org::2' } }).versionUid, 'i-1::local.ehrbase.org::2');
});

test('the document has exactly the nodes and terms of the template', () => {
  const written = buildFormInstance(instance());
  const [entry] = model.entries;
  const component = entry.items.find((item) => item.cluster);
  const nodes = (list) => list.map((node) => [node.archetype_node_id, node.name.value, node.value?._type]);
  const types = { text: 'DV_TEXT', count: 'DV_COUNT', coded: 'DV_CODED_TEXT', rm: 'DV_EHR_URI' };
  const expected = (list) => list.map((item) => [item.at ?? item.cluster, item.label, types[item.type]]);

  assert.equal(FORM_INSTANCE_TEMPLATE, model.template);
  assert.equal(written.archetype_details.template_id.value, model.template);
  assert.deepEqual([written.archetype_node_id, written.name.value], [model.composition, model.title]);
  assert.deepEqual([written.content[0].archetype_node_id, written.content[0].name.value, written.content[0]._type], [entry.archetype, entry.label, entry.rm]);
  assert.deepEqual([written.content[0].data.archetype_node_id, written.content[0].data.name.value], [entry.tree, entry.treeLabel]);
  assert.deepEqual(nodes(items(written)).slice(0, 6), expected(entry.items));
  const parts = items(written).filter((node) => node._type === 'CLUSTER');
  assert.deepEqual(nodes(parts[0].items), expected(component.items));
  const outcomes = component.items.find((item) => item.id === 'outcome');
  assert.deepEqual(Object.fromEntries(parts.map((part) => part.items.at(-1).value).map((value) => [value.defining_code.code_string, value.value])), outcomes.options);
});

test('unknown fields and another order do not matter', () => {
  const written = copyOf(buildFormInstance(instance()));
  Object.assign(written, { links: [], feeder_audit: {}, uid: null });
  for (const list of [items(written), ...items(written).flatMap((node) => (node.items ? [node.items] : []))]) {
    list.push({ _type: 'ELEMENT', name: { value: 'Later field' }, archetype_node_id: 'at0099', value: { value: 'x' } }, null);
  }
  items(written).reverse();
  written.content.unshift({ _type: 'EVALUATION', archetype_node_id: 'openEHR-EHR-EVALUATION.other.v1' });
  const read = readFormInstance(written);
  assert.deepEqual({ ...read, parts: [...read.parts].reverse() }, instance());
});

test('another document is not a filled-in form, a damaged one is never read halfway', () => {
  for (const other of [undefined, null, 'text', [], {}, { archetype_node_id: 'openEHR-EHR-COMPOSITION.report.v1' }]) assert.equal(readFormInstance(other), undefined);
  const damaged = (change) => { const written = copyOf(buildFormInstance(instance())); change(written, items(written)); return () => readFormInstance(written); };
  const without = (list, at) => { list.splice(list.findIndex((node) => node.archetype_node_id === at), 1); };
  for (const [name, change] of Object.entries({
    'no content': (written) => { written.content = []; },
    'no author': (written) => { delete written.composer.name; },
    'no time': (written) => { delete written.context; },
    'no checksum': (_written, list) => without(list, 'at0005'),
    'part without block': (_written, list) => without(list[5].items, 'at0001'),
    'part without number': (_written, list) => without(list[5].items, 'at0002'),
    'unknown outcome': (_written, list) => { list[5].items.at(-1).value.defining_code.code_string = 'at0098'; },
    'address of something else': (_written, list) => { list[5].items[4].value.value = 'https://example.org/1'; },
  })) assert.throws(damaged(change), FormInstanceError, name);
});

test('a part that was not left out must name its document', () => {
  const form = instance();
  delete form.parts[1].document;
  assert.throws(() => buildFormInstance(form), /vitals names no document/);
});
