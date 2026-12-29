const assert = require('node:assert/strict');
const test = require('node:test');
const { FhirClient } = require('formbuilder-plugin-hapi-terminology/dist/fhirClient');
const provider = require('formbuilder-plugin-hapi-terminology/dist/terminologyProvider');
const { importTerminology } = require('formbuilder-plugin-hapi-terminology/dist/importTerminology');
const { readIcd10gm } = require('../dist');
const { zip, claml, XSD } = require('./fixtures');

// From the ZIP file to a search on a real, disposable HAPI server:
// HAPI_TEST_URL=http://127.0.0.1:8093/fhir
const url = process.env.HAPI_TEST_URL;

test('codes from a ClaML file can be searched on the terminology server', { skip: url ? false : 'HAPI_TEST_URL is not set' }, async () => {
  const client = new FhirClient(url, 'none');
  const target = { namespace: `http://example.org/cs/icd-${Date.now()}`, bindingId: `http://example.org/vs/icd-${Date.now()}` };
  const { version, concepts, copyright } = readIcd10gm(zip({ 'a.xml': claml(), 'ClaML.xsd': XSD }));
  await importTerminology(client, { ...target, label: 'ICD-10-GM', version, concepts, copyright });
  assert.deepEqual((await provider.search(client, { ...target, query: 'nieren entgleist' })).map(({ code }) => code).sort(), ['E10.20', 'E10.21']);
  assert.equal((await provider.validate(client, { ...target, code: 'S32.01' })).status, 'valid');
  assert.equal((await provider.validate(client, { ...target, code: 'E10' })).status, 'invalid-code');
  const { body } = await client.get(`/CodeSystem?url=${encodeURIComponent(target.namespace)}`);
  assert.equal(body.entry[0].resource.copyright, copyright);
});
