import assert from 'node:assert/strict';
import test from 'node:test';
import { registerFormTools } from '../dist/tools/formTools.js';
import { AUTHOR_TOOLS } from '../dist/tools/authorTools.js';

const templates = [
  { id: 'row-1', template_id: 'test_Diagnosis.v1.2.0', version: '1.2.0', type: 'openEhrWebTemplate', alias: 'test_diagnosis', createdAt: '2026-12-21T10:00:00.000Z', parsed_registry_json: { fields: [{ path: '/a' }, { path: '/b' }], layout: { type: 'form' } } },
  { id: 'row-2', template_id: 'legacy.v1', version: '1.0.0', type: 'openEhrWebTemplate', alias: 'legacy', parsed_registry_json: [{ path: '/c' }] },
];

function tools() {
  const handlers = {};
  registerFormTools({ registerTool: (name, _config, handler) => { handlers[name] = handler; } }, { get: async (path) => { assert.equal(path, '/api/templates'); return templates; }, post: async (path, body) => ({ path, body }) });
  return handlers;
}
const json = (result) => JSON.parse(result.content[0].text);

test('list_templates returns metadata only', async () => {
  const rows = json(await tools().list_templates({}));
  assert.deepEqual(rows[0], { id: 'row-1', template_id: 'test_Diagnosis.v1.2.0', version: '1.2.0', alias: 'test_diagnosis', type: 'openEhrWebTemplate', createdAt: '2026-12-21T10:00:00.000Z', fieldCount: 2 });
  assert.equal(rows[1].fieldCount, 1);
  assert.ok(rows.every((row) => !('parsed_registry_json' in row)));
});

test('get_template returns one complete template by id or template_id', async () => {
  assert.deepEqual(json(await tools().get_template({ id: 'row-1' })), templates[0]);
  assert.deepEqual(json(await tools().get_template({ id: 'legacy.v1' })), templates[1]);
});

test('get_template reports an unknown template as a tool error', async () => {
  const result = await tools().get_template({ id: 'nope' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /"nope" is not imported/);
});

test('form tools accept the openEHR template_id and send the row id to the API', async () => {
  assert.deepEqual(json(await tools().generate_form_from_template({ templateId: 'test_Diagnosis.v1.2.0', formName: 'X' })).body, { templateId: 'row-1', formName: 'X' });
  assert.deepEqual(json(await tools().apply_template_to_form({ id: 'f', templateId: 'row-2' })), { path: '/api/forms/f/apply-template', body: { templateId: 'row-2' } });
  assert.equal((await tools().generate_form_from_template({ templateId: 'nope' })).isError, true);
});

test('get_template is part of the author profile', () => {
  assert.ok(AUTHOR_TOOLS.has('get_template'));
});
