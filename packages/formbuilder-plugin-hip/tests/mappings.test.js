const assert = require('node:assert/strict');
const test = require('node:test');
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const { hipConnectionProvider } = require('../dist/index');

const connection = {
  id: 'mappings-test', name: 'HIP Test', url: 'https://hip.example', authPlugin: 'hip-keycloak', username: 'service', password: 'test-only',
  keycloakBaseUrl: 'https://keycloak.example', keycloakRealm: 'tenant', keycloakClientId: 'client', mappingBaseUrl: 'https://mapping.example/',
};
const entry = (id, more = {}) => ({
  mappingId: id, mappingVersion: 4, mappingName: 'HL7 FHIR Condition (R4) -> openEHR vg_Diagnosis.v1.2.0 (main|8c06ece)', status: 'ACTIVATED', type: 'CUSTOM',
  sourceProtocol: 'FHIR', sourceProtocolType: 'Condition', targetProtocol: 'openEHR', targetProtocolType: 'Composition', templateId: 'vg_Diagnosis.v1.2.0',
  matchingConditions: [{ condition: 'resourceType', expectedValue: 'Condition' }, { condition: 'encounter.reference', anyExpectedValue: [] }], ...more,
});

test('all pages are read and turned into the neutral form', async (t) => {
  hipConnectionProvider.clearCache();
  t.mock.method(axios, 'post', async () => ({ status: 200, data: { access_token: 'token', expires_in: 300 } }));
  const get = t.mock.method(axios, 'get', async (_url, { params }) => ({ data: params.page === 0
    ? { entries: [entry('a')], links: { next: '/api/v1/mappings?page=1' } }
    : { entries: [entry('b', { mappingName: 'HL7v2 IN1 (v2.5 - v2.8) -> HL7 FHIR Coverage (R4)', status: 'DEACTIVATED', templateId: null, mappingVersion: null, matchingConditions: null }), { mappingName: 'no id' }], links: { next: null } } }));
  const mappings = await hipConnectionProvider.listMappings(connection);
  assert.deepEqual(get.mock.calls.map(({ arguments: [url, { params }] }) => [url, params.page]), [['https://mapping.example/api/v1/mappings', 0], ['https://mapping.example/api/v1/mappings', 1]]);
  assert.equal(get.mock.calls[0].arguments[1].headers.Authorization, 'Bearer token');
  assert.equal(get.mock.calls[0].arguments[1].maxRedirects, 0, 'the token does not follow a redirect to another address');
  assert.deepEqual(mappings[0], {
    id: 'a', name: 'HL7 FHIR Condition (R4) -> openEHR vg_Diagnosis.v1.2.0', version: '4 · main 8c06ece', active: true,
    source: { protocol: 'FHIR', type: 'Condition' }, target: { protocol: 'openEHR', type: 'Composition' }, templateId: 'vg_Diagnosis.v1.2.0',
    conditions: [{ path: 'resourceType', values: ['Condition'] }, { path: 'encounter.reference', values: [] }],
  });
  assert.equal(mappings.length, 2);
  assert.equal(mappings[1].name, 'HL7v2 IN1 (v2.5 - v2.8) -> HL7 FHIR Coverage (R4)');
  assert.equal(mappings[1].active, false);
  assert.ok(!('templateId' in mappings[1]) && !('version' in mappings[1]));
});

test('a missing address is told apart from a failing service, before anyone signs in', async (t) => {
  const post = t.mock.method(axios, 'post', async () => { throw new Error('must not be called'); });
  await assert.rejects(hipConnectionProvider.listMappings({ ...connection, id: 'other', mappingBaseUrl: ' ' }), { code: 'NOT_CONFIGURED' });
  assert.equal(post.mock.callCount(), 0);
});
