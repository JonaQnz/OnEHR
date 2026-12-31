const assert = require('node:assert/strict');
const test = require('node:test');
const { carriedChecksum, formChecksum, isFormChecksum, localReferences } = require('../dist/services/formChecksum');

const copyOf = (value) => JSON.parse(JSON.stringify(value));

function definition() {
  return {
    id: 'here', name: 'Aufnahme', version: '1.0.0', status: 'published', revision: 4, schemaVersion: '1.0',
    sourceTemplates: [{ id: 'vitals.v1', version: '1.0.0', alias: 'vitals', type: 'openEhrWebTemplate', treeFingerprint: 'abc' }],
    layout: { type: 'form', children: [
      { type: 'input-number', id: 'weight', label: 'Gewicht', binding: { path: '/content[0]/weight', rmType: 'DV_COUNT' } },
      { type: 'input-text', id: 'reason', codeMappings: { enabled: true, terminologies: [{ id: 'typ', label: 'Typ', providerId: 'hapi', bindingId: 'urn:here:valueset:typ', bindingVersion: '2', namespace: 'urn:here:codesystem:typ' }] } },
    ] },
    bindings: {}, locales: { de: {} }, settings: { description: 'Text' },
    formScript: { language: 'typescript', source: 'form.on("load", () => {});', compiled: 'x', generatedTypes: 'y', diagnostics: [], compiledAt: '2026-12-31T00:00:00.000Z' },
    extensions: {
      'formbuilder.scripting': { allowedOperations: ['lab.order'], operations: [{ id: 'lab.order', label: 'Labor' }] },
      'formbuilder.function-imports': { codePackages: ['scores'], aqlFunctionIds: ['aql-1', 'aql-2'] },
      'watehr.pinnedSections': true,
      'watehr.composition-scripting': { source: 'composition.on("open", () => {});', compiled: 'z' },
      'watehr.composition': { schemaVersion: '1.0', pages: [{ id: 'p1', title: 'Seite 1', blocks: [
        { id: 'a', type: 'form', formId: 'part-here' }, { id: 'b', type: 'data', title: 'Verlauf', widgetId: 'widget-here' },
      ] }] },
    },
  };
}
const names = {
  forms: new Map([['part-here', 'v1:sha256:part'], ['part-there', 'v1:sha256:part'], ['other-part', 'v1:sha256:other']]),
  widgets: new Map([['widget-here', 'Gewichtsverlauf'], ['widget-there', 'Gewichtsverlauf']]),
  queries: new Map([['aql-1', 'org::a'], ['aql-2', 'org::b'], ['t-1', 'org::b'], ['t-2', 'org::a']]),
};
const blocks = (form) => form.extensions['watehr.composition'].pages[0].blocks;
const reversed = (value) => (Array.isArray(value) ? value.map(reversed)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reversed(value[key])])) : value);

test('the same content has the same checksum on another installation', () => {
  const there = reversed(definition());
  Object.assign(there, { id: 'there', name: 'Umbenannt', version: '3.2.0-draft', status: 'archived', revision: 0 });
  delete there.sourceTemplates[0].treeFingerprint;
  Object.assign(there.formScript, { compiled: 'other compiler', generatedTypes: '', diagnostics: [{ code: 1 }], compiledAt: '2030-01-01T00:00:00.000Z' });
  Object.assign(there.layout.children[1].codeMappings.terminologies[0], { bindingId: 'https://there.example/fhir/ValueSet/typ', bindingVersion: '1', namespace: 'https://there.example/fhir/CodeSystem/typ' });
  Object.assign(there.extensions, {
    'onehr.bundleOrigin': { sourceFormId: 'here' },
    'formbuilder.scripting': { allowedOperations: ['lab.order'], operations: [{ id: 'lab.order', label: 'Lab order, newer plugin' }] },
    'formbuilder.function-imports': { codePackages: ['scores'], aqlFunctionIds: ['t-1', 't-2'] },
    'watehr.composition-scripting': { source: 'composition.on("open", () => {});', compiled: '' },
  });
  delete there.extensions['watehr.pinnedSections'];
  blocks(there)[0].formId = 'part-there';
  blocks(there)[1].widgetId = 'widget-there';

  const before = copyOf(there);
  assert.equal(formChecksum(there, names), formChecksum(definition(), names));
  assert.ok(isFormChecksum(formChecksum(there, names)));
  assert.deepEqual(there, before, 'the definition itself is not touched');
});

test('any change to the content changes the checksum', () => {
  const changes = {
    label: (form) => { form.layout.children[0].label = 'Körpergewicht'; },
    'required field': (form) => { form.layout.children[0].required = true; },
    'field order': (form) => { form.layout.children.reverse(); },
    binding: (form) => { form.layout.children[0].binding.path = '/content[1]/weight'; },
    'template version': (form) => { form.sourceTemplates[0].version = '1.1.0'; },
    script: (form) => { form.formScript.source += ' '; },
    'script of the composed form': (form) => { form.extensions['watehr.composition-scripting'].source += ' '; },
    terminology: (form) => { form.layout.children[1].codeMappings.terminologies[0].bindingId = 'urn:here:valueset:other'; },
    'allowed operation': (form) => { form.extensions['formbuilder.scripting'].allowedOperations = []; },
    query: (form) => { form.extensions['formbuilder.function-imports'].aqlFunctionIds.pop(); },
    'embedded form': (form) => { blocks(form)[0].formId = 'other-part'; },
    'section heading': (form) => { blocks(form)[1].title = 'Kurve'; },
    setting: (form) => { form.settings.description = 'Anders'; },
    'extension nobody knows yet': (form) => { form.extensions['vendor.extra'] = true; },
  };
  const seen = new Map([[formChecksum(definition(), names), 'nothing']]);
  for (const [name, change] of Object.entries(changes)) {
    const form = definition();
    change(form);
    const checksum = formChecksum(form, names);
    assert.equal(seen.get(checksum), undefined, `${name} must not look like ${seen.get(checksum)}`);
    seen.set(checksum, name);
  }
});

test('an unchanged import keeps the checksum of its source, a changed one does not', () => {
  const form = definition();
  const sourceChecksum = `v1:sha256:${'a'.repeat(64)}`;
  form.extensions['onehr.bundleOrigin'] = { sourceChecksum, importedChecksum: formChecksum(form, names) };
  assert.equal(carriedChecksum(form, names), sourceChecksum);
  form.revision = 7;
  assert.equal(carriedChecksum(form, names), sourceChecksum);
  form.layout.children[0].label = 'Anders';
  assert.equal(carriedChecksum(form, names), formChecksum(form, names));
  form.layout.children[0].label = 'Gewicht';
  form.extensions['onehr.bundleOrigin'].sourceChecksum = 'made up';
  assert.equal(carriedChecksum(form, names), formChecksum(form, names));
});

test('local references are found once each', () => {
  const form = definition();
  blocks(form).push({ id: 'c', type: 'form', formId: 'part-here' }, { id: 'd', type: 'data', aqlFunctionId: 'aql-1' }, { id: 'e', type: 'form', formId: '' });
  assert.deepEqual(localReferences(form), { forms: ['part-here'], widgets: ['widget-here'], queries: ['aql-1', 'aql-2'] });
  assert.deepEqual(localReferences({}), { forms: [], widgets: [], queries: [] });
});
