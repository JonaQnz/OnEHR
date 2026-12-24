const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'formbuilder-hip-plugin-test-'));
const configService = require('../dist/services/configService');
const patientService = require('../dist/services/patientService');
const { loadPluginPackage, unloadPluginPackage } = require('../dist/plugins/pluginRegistry');
const { getEhrbaseRequestConfig, ConnectionAuthUnavailableError } = require('../dist/services/ehrbaseConnectionPlugins');

test.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

function connection(overrides = {}) {
  return {
    id: `hip-fhir-test-${Math.random()}`,
    name: 'HIP Test',
    url: 'https://hip.example/ehrbase/rest/openehr/v1',
    authPlugin: 'hip-keycloak',
    username: 'service-user',
    password: 'pw-test',
    keycloakBaseUrl: 'https://keycloak.example',
    keycloakRealm: 'tenant',
    keycloakClientId: 'HIP-CDR-Bridge-FHIR-Connector',
    keycloakGrantType: 'password',
    fhirBaseUrl: 'https://fhir.example',
    fhirPatientProfile: 'https://gematik.de/fhir/isik/StructureDefinition/ISiKPatient',
    fhirPatientMapping: {
      insuranceNumber: 'insuranceNumber', insuranceType: 'insuranceType',
      firstName: 'firstName', lastName: 'lastName', gender: 'gender', birthDate: 'birthDate',
      street: 'street', houseNumber: 'houseNumber', city: 'city', postalCode: 'postalCode', country: 'country',
    },
    ...overrides,
  };
}

const values = {
  insuranceNumber: 'N618425648', insuranceType: 'PKV',
  firstName: 'Günter', lastName: 'Krause', gender: 'male', birthDate: '1955-09-17',
  street: 'Kirchstraße', houseNumber: '20', city: 'Augsburg', postalCode: '86150', country: 'DE',
};


test('onEHR runs on a plain EHRbase without the HIP plugin', async () => {
  const basic = { id: 'basic', name: 'EHRbase', url: 'https://ehr.example', authPlugin: 'basic', username: 'u', password: 'p' };
  assert.deepEqual((await getEhrbaseRequestConfig(basic)).auth, { username: 'u', password: 'p' });
  const original = configService.getActiveEhrbaseConnection;
  try {
    configService.getActiveEhrbaseConnection = () => basic;
    assert.deepEqual(patientService.getPatientCreationConfiguration(), { mode: 'ehrbase', configured: true });
  } finally {
    configService.getActiveEhrbaseConnection = original;
  }
});

test('a HIP connection fails with a clear message while the HIP plugin is off', async () => {
  await assert.rejects(() => getEhrbaseRequestConfig(connection()), (error) => error instanceof ConnectionAuthUnavailableError && /HIP-Integration/.test(error.message));
});

test('with the HIP plugin, patient creation goes through FHIR and fails closed for incomplete settings', async () => {
  await loadPluginPackage('formbuilder-plugin-hip');
  const original = configService.getActiveEhrbaseConnection;
  try {
    configService.getActiveEhrbaseConnection = () => ({ id: 'hip', name: 'HIP', url: 'https://ehr.example', authPlugin: 'hip-keycloak' });
    const incomplete = patientService.getPatientCreationConfiguration();
    assert.equal(incomplete.mode, 'fhir');
    assert.equal(incomplete.configured, false);
    assert.match(incomplete.error, /FHIR API.*Person-Formular.*Mapping Vorname/);

    configService.getActiveEhrbaseConnection = () => connection({ fhirPatientFormId: 'person-form-parent' });
    assert.deepEqual(patientService.getPatientCreationConfiguration(), { mode: 'fhir', configured: true, formId: 'person-form-parent' });
  } finally {
    configService.getActiveEhrbaseConnection = original;
    unloadPluginPackage('formbuilder-plugin-hip');
  }
});
