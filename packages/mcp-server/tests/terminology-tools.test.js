import assert from 'node:assert/strict';
import test from 'node:test';
import { registerTerminologyTools } from '../dist/tools/terminologyTools.js';
import { AUTHOR_TOOLS } from '../dist/tools/authorTools.js';

const icd = { bindingId: 'urn:vs:icd', label: 'ICD-10-GM', namespace: 'urn:cs:icd', bindingVersion: '2' };
const field = (id, label, extra = {}) => ({ id, name: `t_${id}`, label, type: 'input-text', binding: { rmType: 'DV_TEXT' }, ...extra });

function setup({ status = 'draft', bindings = [{ ...icd, bindingVersion: '1' }, icd, { ...icd, bindingVersion: '3' }], manage = [{ ...icd, bindingVersion: '3', status: 'draft' }], providers = [{ id: 'hapi', displayName: 'HAPI', capabilities: ['search', 'discover', 'manage'] }] } = {}) {
  const form = { id: 'f1', name: 'Diagnose', status, canonical_json: { layout: { type: 'form', children: [{ type: 'container', children: [
    field('diagnosis', 'Diagnose'), field('cause', 'Ursache'), field('cause_2', 'Ursache'),
    field('severity', 'Schweregrad', { type: 'input-select', binding: { rmType: 'DV_CODED_TEXT' }, options: [{ value: 'at1' }] }),
  ] }] } } };
  const puts = []; const paths = [];
  const api = {
    get: async (path) => {
      paths.push(path);
      const url = new URL(path, 'http://x');
      if (url.pathname === '/api/terminology/providers') return providers;
      if (url.pathname === '/api/terminology/manage/terminologies') return manage;
      if (url.pathname === '/api/terminology/bindings') { if (url.searchParams.get('query') === 'ICD-10') throw new Error('Fulltext searching is not enabled'); return url.searchParams.get('query') ? [] : bindings; }
      if (url.pathname.startsWith('/api/terminology/bindings/')) return bindings.find((entry) => entry.bindingId === decodeURIComponent(url.pathname.split('/').pop()) && (!url.searchParams.get('bindingVersion') || entry.bindingVersion === url.searchParams.get('bindingVersion'))) || null;
      if (url.pathname === '/api/terminology/search') return [{ namespace: 'urn:cs:icd', code: 'I10', display: 'Hypertonie' }];
      if (url.pathname === '/api/forms/f1') return structuredClone(form);
      throw new Error(`unexpected ${path}`);
    },
    put: async (_path, body) => { puts.push(body); return { ...form, canonical_json: body }; },
  };
  const handlers = {};
  registerTerminologyTools({ registerTool: (name, _config, handler) => { handlers[name] = handler; } }, api);
  return { handlers, puts, paths };
}
const json = (result) => { assert.ok(!result.isError, result.content[0].text); return JSON.parse(result.content[0].text); };
const failure = (result) => { assert.equal(result.isError, true); return result.content[0].text; };
const nodeOf = (canonical, id) => canonical.layout.children[0].children.find((node) => node.id === id);

test('list_terminologies hides drafts, names them separately and falls back to partial matches', async () => {
  const result = json(await setup().handlers.list_terminologies({ query: 'icd' }));
  assert.deepEqual(result.terminologies.map((entry) => entry.bindingVersion), ['1', '2']);
  assert.equal(json(await setup().handlers.list_terminologies({ query: 'ICD-10' })).terminologies.length, 2);
  assert.deepEqual(result.notPublished, [{ label: 'ICD-10-GM', bindingVersion: '3' }]);
});

test('search_terminology needs a terminology and passes it on', async () => {
  const { handlers, paths } = setup();
  assert.match(failure(await handlers.search_terminology({ query: 'x' })), /bindingId/);
  assert.equal(json(await handlers.search_terminology({ query: 'Hyper', bindingId: 'urn:vs:icd' }))[0].code, 'I10');
  assert.match(paths.at(-1), /bindingId=urn%3Avs%3Aicd&limit=10/);
});

test('bind_terminology_to_field writes the Form Builder structure with the newest published version', async () => {
  const { handlers, puts } = setup();
  const result = json(await handlers.bind_terminology_to_field({ formId: 'f1', field: 'Diagnose', bindingId: 'urn:vs:icd', requireCode: true }));
  assert.equal(result.field.fieldId, 'diagnosis');
  assert.deepEqual(nodeOf(puts[0], 'diagnosis').codeMappings, {
    allowMultiple: true, enabled: true, requireMapping: true,
    terminologies: [{ id: 'urn:cs:icd', label: 'ICD-10-GM', providerId: 'hapi', bindingId: 'urn:vs:icd', bindingVersion: '2', namespace: 'urn:cs:icd', validationPolicy: 'required' }],
  });
  assert.equal(nodeOf(puts[0], 'cause').codeMappings, undefined);
});

test('bind_terminology_to_field saves nothing on a wrong target or terminology', async () => {
  const { handlers, puts } = setup();
  const bind = (input) => handlers.bind_terminology_to_field({ formId: 'f1', field: 'diagnosis', bindingId: 'urn:vs:icd', ...input });
  assert.match(failure(await bind({ field: 'Ursache' })), /cause .*cause_2/);
  assert.match(failure(await bind({ field: 'severity' })), /fixed option list/);
  assert.match(failure(await bind({ field: 'nope' })), /Bindable fields: diagnosis/);
  assert.match(failure(await bind({ bindingId: 'urn:nope' })), /does not exist/);
  assert.match(failure(await bind({ bindingVersion: '3' })), /no published version/);
  assert.equal(puts.length, 0);
  const published = setup({ status: 'published' });
  assert.match(failure(await published.handlers.bind_terminology_to_field({ formId: 'f1', field: 'diagnosis', bindingId: 'urn:vs:icd' })), /create_form_draft/);
  assert.equal(published.puts.length, 0);
});

test('a missing terminology plugin is reported clearly', async () => {
  assert.match(failure(await setup({ providers: [] }).handlers.list_terminologies({})), /No terminology server/);
});

test('the author profile contains the terminology tools', () => {
  for (const name of ['list_terminologies', 'search_terminology', 'bind_terminology_to_field']) assert.ok(AUTHOR_TOOLS.has(name));
});
