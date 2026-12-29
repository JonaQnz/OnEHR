import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTHOR_TOOLS, buildPages, onlyTools } from '../dist/tools/authorTools.js';

const forms = [
  { id: 'sec-1', name: 'Diagnose', version: '1.0.0', status: 'published' },
  { id: 'sec-2', name: 'Entwurf', version: '0.1.0-draft', status: 'draft' },
];
const packages = [{ id: 'db:custom', label: 'Konfigurierte Widgets', widgets: [
  { id: 'w-entry', widgetId: 'widget-1', title: 'Blutdruck', available: true, aqlFunctionId: 'aql-1', columns: { value: 'systolic', time: 'time' }, chart: { type: 'line' } },
] }];

test('buildPages turns the flat description into Composition Builder blocks and layout', () => {
  const [page] = buildPages([{ title: 'Aufnahme', blocks: [
    { type: 'form', formId: 'sec-1' },
    { type: 'widget', widgetId: 'widget-1', title: 'RR-Verlauf' },
    { type: 'text', content: 'Bitte vollständig ausfüllen.' },
  ] }], forms, packages);

  assert.equal(page.title, 'Aufnahme');
  assert.deepEqual(page.blocks.map((block) => block.type), ['form', 'data', 'text']);
  assert.equal(page.blocks[0].formId, 'sec-1');
  assert.equal(page.blocks[0].title, 'Diagnose');
  assert.equal(page.blocks[1].widgetId, 'widget-1');
  assert.equal(page.blocks[1].widgetPackageId, 'db:custom');
  assert.equal(page.blocks[1].display, 'trend');
  assert.equal(page.blocks[1].chartType, 'line');
  assert.equal(page.blocks[1].timeColumn, 'time');
  assert.equal(page.blocks[1].title, 'RR-Verlauf');
  assert.deepEqual(page.layout.map((item) => item.blockId), page.blocks.map((block) => block.id));
  assert.ok(page.layout.every((item) => item.element === 'block'));
});

test('buildPages saves nothing and names every bad id', () => {
  assert.throws(() => buildPages([{ title: 'X', blocks: [
    { type: 'form', formId: 'sec-2' },
    { type: 'form', formId: 'nope' },
    { type: 'widget', widgetId: 'missing' },
  ] }], forms, packages), (error) => /only published forms/.test(error.message) && /nope does not exist/.test(error.message) && /missing is not an enabled widget/.test(error.message));
});

test('onlyTools registers just the allow-listed tools', () => {
  const registered = [];
  const server = { registerTool: (name) => registered.push(name), other: 42 };
  const filtered = onlyTools(server, AUTHOR_TOOLS);
  filtered.registerTool('build_composition', {}, () => {});
  filtered.registerTool('create_patient', {}, () => {});
  assert.deepEqual(registered, ['build_composition']);
  assert.equal(filtered.other, 42);
});
