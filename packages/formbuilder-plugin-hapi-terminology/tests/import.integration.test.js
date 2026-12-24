const assert = require('node:assert/strict');
const test = require('node:test');
const { FhirClient } = require('../dist/fhirClient');
const provider = require('../dist/terminologyProvider');
const { importTerminology } = require('../dist/importTerminology');

// Supplying a terminology after forms already asked for it, on a real HAPI
// server. It must be disposable: HAPI_TEST_URL=http://127.0.0.1:8093/fhir
const url = process.env.HAPI_TEST_URL;

test('an uploaded terminology works at once although it was searched before', { skip: url ? false : 'HAPI_TEST_URL is not set' }, async (t) => {
  const client = new FhirClient(url, 'none');
  const run = Date.now();
  const input = { namespace: `http://example.org/cs/${run}`, bindingId: `http://example.org/vs/${run}`, label: 'ICD-Test' };
  const field = { namespace: input.namespace, bindingId: input.bindingId };
  const concepts = [{ code: 'E11.90', display: 'Diabetes mellitus, Typ 2: Nicht entgleist' }, { code: 'I10.90', display: 'Essentielle Hypertonie' }, { code: 'U99', display: 'Diabetes, entfallen', active: false }];
  const codes = async (query, extra) => (await provider.search(client, { ...field, query, ...extra })).map((concept) => concept.code);

  await t.test('before the upload it is reported as missing', async () => {
    await assert.rejects(codes('Diabetes'), { code: 'terminology-missing', status: 404 });
    assert.deepEqual(await provider.validate(client, { ...field, code: 'I10.90' }), { status: 'unknown-binding' });
    assert.equal(await provider.getBinding(client, input.bindingId), undefined);
  });
  await t.test('after it, codes are found by code and by words in any order', async () => {
    assert.deepEqual(await importTerminology(client, { ...input, version: '2025', concepts }), { conceptCount: 3 });
    assert.deepEqual(await codes('e11'), ['E11.90']);
    assert.deepEqual(await codes('typ diab'), ['E11.90']);
    assert.deepEqual(await codes('diabetes', { activeOnly: false }), ['E11.90', 'U99']);
    assert.equal((await provider.validate(client, { ...field, code: 'I10.90' })).status, 'valid');
    assert.equal((await provider.validate(client, { ...field, code: 'NIX' })).status, 'invalid-code');
    assert.equal((await provider.getBinding(client, input.bindingId)).bindingVersion, '2025');
  });
  await t.test('a newer version takes over, a pinned one stays', async () => {
    await importTerminology(client, { ...input, version: '2026', concepts: [...concepts, { code: 'Z99.1', display: 'Neu im Jahr 2026' }] });
    assert.deepEqual(await codes('Z99'), ['Z99.1']);
    assert.equal((await provider.validate(client, { ...field, code: 'Z99.1' })).status, 'valid');
    assert.deepEqual(await codes('Z99', { bindingVersion: '2025' }), []);
    assert.equal((await provider.validate(client, { ...field, bindingVersion: '2025', code: 'Z99.1' })).status, 'invalid-code');
  });
  await t.test('an existing version is not replaced', async () => {
    await assert.rejects(importTerminology(client, { ...input, version: '2026', concepts }), /bereits vorhanden/);
  });
  await t.test('sixteen thousand codes, the size of ICD-10-GM, can be uploaded and searched', async () => {
    const many = Array.from({ length: 16500 }, (_, index) => ({ code: `Q${index}`, display: `Krankheit Nummer ${index}` }));
    await importTerminology(client, { ...input, version: '2027', concepts: many });
    assert.deepEqual(await codes('nummer 16499'), ['Q16499']);
    assert.equal((await provider.validate(client, { ...field, code: 'Q16499' })).status, 'valid');
  });
});
