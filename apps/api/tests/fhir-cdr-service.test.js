const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const config = require('../dist/services/configService');
const connections = require('../dist/services/ehrbaseConnectionPlugins');
const { fhirAddressOf, getFhirCdrMetadata, readFhirResources, searchFhirResource } = require('../dist/services/fhirCdrService');

const connection = { id: 'one', name: 'Testsystem', url: 'https://ehr.invalid', authPlugin: 'none' };

function setup(t, extra = {}, answer = async () => ({ data: {} })) {
  const before = process.env.FHIR_CDR_URL;
  delete process.env.FHIR_CDR_URL;
  t.after(() => { if (before === undefined) delete process.env.FHIR_CDR_URL; else process.env.FHIR_CDR_URL = before; });
  t.mock.method(config, 'getActiveEhrbaseConnection', () => ({ ...connection, ...extra }));
  const signedIn = [];
  t.mock.method(connections, 'getEhrbaseRequestConfig', async (used) => { signedIn.push(used); return { ehrbaseUrl: used.url, headers: { Authorization: 'Bearer test' } }; });
  return { signedIn, get: t.mock.method(axios, 'get', answer) };
}

test('the FHIR address is the one of the active connection, then the one of the environment', async (t) => {
  const { get, signedIn } = setup(t, { fhirBaseUrl: 'https://fhir.invalid/' });
  process.env.FHIR_CDR_URL = 'https://other.invalid';
  await searchFhirResource('Condition', { patient: '1' });
  await getFhirCdrMetadata();
  assert.deepEqual(get.mock.calls.map(({ arguments: [url] }) => url), ['https://fhir.invalid/fhir/R4/Condition', 'https://fhir.invalid/fhir/R4/metadata']);
  assert.equal(signedIn[0].fhirBaseUrl, 'https://fhir.invalid/', 'address and token come from the same connection');
  assert.equal(fhirAddressOf(connection), 'https://other.invalid');
});

test('without an address nothing leaves the server, not even a sign-in', async (t) => {
  const { get, signedIn } = setup(t);
  await assert.rejects(searchFhirResource('Condition'), (error) => error.status === 409 && /Testsystem.*keine FHIR-Adresse/.test(error.message));
  assert.equal(get.mock.callCount(), 0);
  assert.equal(signedIn.length, 0);
});

test('readFhirResources asks once for all ids and leaves out what is not there', async (t) => {
  const { get, signedIn } = setup(t, {}, async () => ({ data: { entry: [
    { resource: { resourceType: 'Condition', id: 'a' } }, { resource: { resourceType: 'OperationOutcome', id: 'x' } }, {},
  ] } }));
  const pinned = { ...connection, id: 'two', fhirBaseUrl: 'https://pinned.invalid' };
  const found = await readFhirResources('Condition', ['a', 'b'], pinned);
  assert.deepEqual([...found.keys()], ['a']);
  const [url, options] = get.mock.calls[0].arguments;
  assert.equal(url, 'https://pinned.invalid/fhir/R4/Condition');
  assert.deepEqual(options.params, { _id: 'a,b', _count: '2' });
  assert.equal(signedIn[0].id, 'two');
  assert.equal((await readFhirResources('Condition', [], pinned)).size, 0);
  assert.equal(get.mock.callCount(), 1);
});
