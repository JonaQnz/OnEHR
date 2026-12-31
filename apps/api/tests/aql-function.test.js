const assert = require('node:assert/strict');
const test = require('node:test');
const {
  bindAqlParameters,
  qualifiedAqlFunctionName,
  validateAqlFunctionInput,
  validateCodeFunctionInput,
} = require('../dist/services/aqlFunctionService');
const { EhrbaseDataProvider } = require('../dist/services/ehrbaseDataProvider');

test('AQL functions accept a single read-only query and expose a qualified name', () => {
  const definition = validateAqlFunctionInput({
    packageName: 'laboratory',
    name: 'latest-result',
    query: "SELECT o/data[at0001]/items[at0004]/value/value FROM EHR e[ehr_id/value = :ehrId] CONTAINS OBSERVATION o LIMIT 1",
    parameters: { limit: { default: 10 } },
  });
  assert.equal(qualifiedAqlFunctionName(definition.packageName, definition.name), 'laboratory.latest-result');
  assert.equal(definition.autoload, true);
  assert.equal(definition.parameters.limit.default, 10);
});

test('AQL parameter binding quotes values and rejects missing parameters', () => {
  const query = bindAqlParameters("SELECT e/ehr_id/value FROM EHR e[ehr_id/value = :ehrId] WHERE e/system_id/value = :system", {
    ehrId: "ehr'42",
    system: 'clinical',
  });
  assert.match(query, /'ehr''42'/);
  assert.match(query, /'clinical'/);
  assert.throws(() => bindAqlParameters('SELECT e/ehr_id/value FROM EHR e[ehr_id/value = :ehrId]', {}), /Missing AQL parameter/);
  assert.equal(bindAqlParameters('c/uid/value = :uid', { uid: 'a1::local.ehrbase.org::1' }), "c/uid/value = 'a1::local.ehrbase.org::1'");
});

test('AQL functions reject mutation statements and statement chaining', () => {
  assert.throws(() => validateAqlFunctionInput({ packageName: 'laboratory', name: 'unsafe', query: 'DELETE FROM EHR e' }), /read-only SELECT/);
  assert.throws(() => validateAqlFunctionInput({ packageName: 'laboratory', name: 'chained', query: 'SELECT e/ehr_id/value FROM EHR e; SELECT 1' }), /read-only SELECT/);
});

test('code functions require an exported matching function and block network-capable code', () => {
  const definition = validateCodeFunctionInput({
    packageName: 'clinicalTools',
    name: 'doubleValue',
    source: 'export function doubleValue(params) { return params.value * 2; }',
  });
  assert.equal(definition.packageName, 'clinicalTools');
  assert.throws(() => validateCodeFunctionInput({ packageName: 'tools', name: 'run', source: 'export function other() { return 1; }' }), /must export function run/);
  assert.throws(() => validateCodeFunctionInput({ packageName: 'tools', name: 'run', source: 'export function run() { return fetch(\"/x\"); }' }), /cannot import modules/);
});

test('the latest Flat Composition is loaded as independent runtime context', async () => {
  const versionUid = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa::test_Test.v1::2';
  const provider = new EhrbaseDataProvider({
    http: {
      async post(url) {
        assert.match(url, /\/query\/aql$/);
        return { data: { rows: [[versionUid]] } };
      },
      async get(url) {
        assert.match(url, /\/composition\//);
        return { data: [{ 'ctx/template_id': 'test_Test.v1', 'test/value': 'latest' }] };
      },
    },
    config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' },
  });
  const context = await provider.loadLatestCompositionContext({
    context: { ehrId: 'ehr-42', patientId: 'patient-42', mode: 'create' },
    form: { id: 'form-42', version: '1.0.0', definition: { sourceTemplates: [{ id: 'test_Test.v1' }] } },
  });
  assert.equal(context.ehrId, 'ehr-42');
  assert.equal(context.reference, versionUid);
  assert.deepEqual(context.flat, { 'ctx/template_id': 'test_Test.v1', 'test/value': 'latest' });
});

test('AQL functions accept a reverse-domain namespace as package (openEHR qualified query name)', () => {
  const definition = validateAqlFunctionInput({
    packageName: 'org.example',
    name: 'example-mappings_base_diagnosis',
    query: 'SELECT e/ehr_id/value AS ehrId FROM EHR e LIMIT 1',
  });
  assert.equal(definition.packageName, 'org.example');
  assert.throws(() => validateAqlFunctionInput({ packageName: 'org..example', name: 'x', query: 'SELECT e/ehr_id/value FROM EHR e' }), /packageName/);
  assert.throws(() => validateAqlFunctionInput({ packageName: 'org.example', name: 'a.b', query: 'SELECT e/ehr_id/value FROM EHR e' }), /packageName/);
});

test('the AQL function list comes from EHRbase stored queries, dotted namespaces included, latest version only', async () => {
  const ehrbaseService = require('../dist/services/ehrbaseService');
  const prisma = require('../dist/db/prisma').default;
  const { listAqlFunctions } = require('../dist/services/aqlFunctionService');
  const originalList = ehrbaseService.listStoredQueries;
  const originalAql = prisma.aqlFunction;
  const rows = [
    // Only in Forms' own database, never defined on EHRbase: must not be listed.
    { id: 'local-only', packageName: 'laboratory', name: 'analyteResults', description: '', query: 'SELECT 1', ehrbaseVersion: null, parameters: {}, autoload: false, enabled: true, createdAt: new Date(), updatedAt: new Date() },
  ];
  ehrbaseService.listStoredQueries = async () => [
    { name: 'org.example::example-mappings_base_diagnosis', version: '1.0.0', q: 'SELECT a AS x FROM EHR e', type: 'AQL' },
    { name: 'org.example::example-mappings_base_diagnosis', version: '1.0.10', q: 'SELECT b AS x FROM EHR e', type: 'AQL' },
    { name: 'custom::meine-query', version: '1.0.0', q: 'SELECT c AS x FROM EHR e', type: 'AQL' },
    { name: 'kein-qualifizierter-name', version: '1.0.0', q: 'SELECT d FROM EHR e', type: 'AQL' },
  ];
  prisma.aqlFunction = {
    findMany: async () => rows,
    create: async ({ data }) => { const row = { id: `id-${rows.length}`, createdAt: new Date(), updatedAt: new Date(), ...data }; rows.push(row); return row; },
    update: async () => { throw new Error('unexpected update'); },
  };
  try {
    const listed = await listAqlFunctions();
    assert.deepEqual(listed.map((item) => `${item.packageName}::${item.name}@${item.ehrbaseVersion}`), [
      'custom::meine-query@1.0.0',
      'org.example::example-mappings_base_diagnosis@1.0.10',
    ]);
    assert.equal(listed.find((item) => item.packageName === 'org.example').query, 'SELECT b AS x FROM EHR e');
  } finally {
    ehrbaseService.listStoredQueries = originalList;
    prisma.aqlFunction = originalAql;
  }
});
