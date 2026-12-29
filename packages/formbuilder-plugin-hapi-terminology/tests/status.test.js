const test = require('node:test');
const assert = require('node:assert/strict');
const { statusView } = require('../dist/index');

const server = (answers) => ({ baseUrl: 'http://hapi.example/fhir', get: async (path) => { const answer = answers[path]; if (!answer) throw new Error('unreachable'); return answer; } });

test('the page says whether the server answers and what it holds', async () => {
  const ok = { status: 200, body: { resourceType: 'CapabilityStatement', fhirVersion: '4.0.1', software: { name: 'HAPI FHIR Server', version: '8.0' } } };
  const view = await statusView(server({ '/metadata': ok, '/CodeSystem?_summary=count': { status: 200, body: { total: 3 } }, '/ValueSet?_summary=count': { status: 500, body: {} } }));
  assert.equal(view.blocks[0].tone, 'good');
  assert.deepEqual(view.blocks[1].items.map((item) => item.value), [3, '–']);
  const empty = await statusView(server({ '/metadata': ok, '/CodeSystem?_summary=count': { status: 200, body: { total: 0 } }, '/ValueSet?_summary=count': { status: 200, body: { total: 0 } } }));
  assert.match(empty.blocks[2].text, /noch kein Katalog/);
  assert.match((await statusView(server({ '/metadata': { status: 200, body: '<html>' } }))).blocks[0].text, /kein FHIR-Server/);
  assert.match((await statusView(server({}))).blocks[0].text, /antwortet kein Terminologieserver/);
});
