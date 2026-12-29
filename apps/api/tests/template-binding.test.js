const assert = require('node:assert/strict');
const test = require('node:test');
const remote = require('../dist/services/ehrbaseService');
const { checkedTree, clinicalTemplateVersion, documentTree, pinPublishedDefinition } = require('../dist/services/templateBindingService');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');
const { generateCanonicalForm } = require('../dist/services/formGenerator');

for (const name of ['test_Diagnosis', 'test_ServiceRequest']) {
  test(name + ' pins a generated definition and detects replacement under the same template ID', async t => {
    const wt = require('../../../packages/openehr-engine/tests/fixtures/' + name + '.v1.1.1.webtemplate.json');
    const form = generateCanonicalForm({ ...parseWebTemplate(wt), id: 'section', name, templateVersion: clinicalTemplateVersion(wt) });
    t.mock.method(remote, 'getRemoteWebTemplate', async () => wt);
    await pinPublishedDefinition(form);
    assert.match(form.sourceTemplates[0].treeFingerprint, /^[a-f0-9]{64}$/);
    const reordered = Object.fromEntries(Object.entries(wt.tree).reverse());
    assert.equal(checkedTree(form, { ...wt, tree: reordered }), reordered);
    for (const changed of [{ ...wt, semVer: '9.0.0' }, { ...wt, tree: { ...wt.tree, children: [] } }]) {
      assert.throws(() => checkedTree(form, changed), error => error.details.code === 'TEMPLATE_DRIFT');
    }
  });
}

test('releasing a bound field requires a single matching template and a valid target', async t => {
  const form = { bindings: {}, sourceTemplates: [], layout: { type: 'form', children: [{ id: 'field', binding: { path: '/missing' } }] } };
  const template = { templateId: 'demo', tree: { id: 'demo', rmType: 'COMPOSITION' } };
  t.mock.method(remote, 'getRemoteWebTemplate', async () => template);
  await assert.rejects(pinPublishedDefinition(form), { status: 422 });
  form.sourceTemplates.push({ id: 'demo', version: '1.0.0' });
  await assert.rejects(pinPublishedDefinition(form), error => error.details.messages[0].code === 'unresolved-path');
  form.sourceTemplates.push({ id: 'another', version: '1.0.0' });
  await assert.rejects(pinPublishedDefinition(form), { status: 422 });
});

test('the codes of names come from the example document, and only for a template that has such names', async t => {
  const element = "/content[openEHR-EHR-OBSERVATION.pulse.v2]/data[at0002]/events[at0003]/data[at0001]/items[at1023 and name/value='Rhythmus']/value";
  const template = aqlPath => ({ templateId: 'puls', tree: { id: 'puls', rmType: 'COMPOSITION', children: [{ id: 'rhythmus', name: 'Rhythmus', rmType: 'DV_TEXT', aqlPath }] } });
  const form = { sourceTemplates: [{ id: 'puls', version: '1.0.0' }] };
  const example = { content: [{ archetype_node_id: 'openEHR-EHR-OBSERVATION.pulse.v2', data: { items: [{ archetype_node_id: 'at1023', name: { value: 'Rhythmus', defining_code: { code_string: 'at1058' } } }] } }] };
  const { mock } = t.mock.method(remote, 'getRemoteTemplateExample', async () => example);
  assert.equal((await documentTree(form, template(element))).children[0].nameCode, 'at1058');
  assert.deepEqual(mock.calls[0].arguments, ['puls']);
  const plain = template(element.replace(" and name/value='Rhythmus'", ''));
  assert.equal(await documentTree(form, plain), plain.tree);
  assert.equal(mock.callCount(), 1);
  // Saving goes on without it: the CDR says itself what it misses.
  mock.mockImplementation(async () => { throw new Error('not available'); });
  assert.deepEqual(await documentTree(form, template(element)), template(element).tree);
  form.sourceTemplates[0].treeFingerprint = 'another';
  await assert.rejects(documentTree(form, template(element)), error => error.details.code === 'TEMPLATE_DRIFT');
});

test('a provider with a previously loaded template refuses a changed tree before sending clinical data', async t => {
  const { EhrbaseDataProvider } = require('../dist/services/ehrbaseDataProvider');
  const template = { templateId: 'demo.v1.2.3', semVer: null, tree: {
    id: 'demo', rmType: 'COMPOSITION', children: [{ id: 'text', rmType: 'DV_TEXT', aqlPath: '/text' }],
  } };
  const definition = {
    sourceTemplates: [{ id: template.templateId, version: '1.2.3' }], bindings: {},
    layout: { type: 'form', children: [{ id: 'text', binding: { path: '/text', flatPath: 'demo/text', rmType: 'DV_TEXT' } }] },
  };
  t.mock.method(remote, 'getRemoteWebTemplate', async () => template);
  await pinPublishedDefinition(definition);
  const http = { get: t.mock.fn(async (_url, options) => ({
    data: options?.params?.format === 'FLAT' ? { 'demo/text': 'initial' } : { archetype_details: { template_id: { value: template.templateId } } },
  })), post: t.mock.fn(), put: t.mock.fn() };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://mock/rest/openehr/v1', authMode: 'none' } });
  const input = {
    context: { ehrId: 'ehr-1', userId: 'user', mode: 'edit' },
    form: { id: 'form', version: '1', definition }, reference: '11111111-1111-1111-1111-111111111111::sys::1',
  };
  assert.equal((await provider.load(input)).values.text, 'initial');
  template.tree.children[0].id = 'renamed';
  await assert.rejects(provider.submit({ ...input, values: { text: 'edit' } }), { code: 'TEMPLATE_DRIFT' });
  assert.equal(http.post.mock.callCount() + http.put.mock.callCount(), 0);
});
