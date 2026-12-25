const assert = require('node:assert/strict');
const test = require('node:test');
const { FORM_FHIR_MAPPING_EXTENSION_KEY, getFormFhirMapping, isConvertedFrom } = require('../dist/fhir-mapping');

test('getFormFhirMapping returns null when the extension key is absent', () => {
  assert.equal(getFormFhirMapping({ layout: { type: 'form', children: [] }, extensions: {} }), null);
  assert.equal(getFormFhirMapping({ layout: { type: 'form', children: [] } }), null);
});

test('getFormFhirMapping returns null when resourceType is missing/blank', () => {
  assert.equal(getFormFhirMapping({ layout: { type: 'form', children: [] }, extensions: { [FORM_FHIR_MAPPING_EXTENSION_KEY]: {} } }), null);
  assert.equal(getFormFhirMapping({ layout: { type: 'form', children: [] }, extensions: { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: '  ' } } }), null);
});

test('getFormFhirMapping reads a plain resourceType', () => {
  const form = { layout: { type: 'form', children: [] }, extensions: { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'ServiceRequest' } } };
  assert.deepEqual(getFormFhirMapping(form), { resourceType: 'ServiceRequest' });
});

test('getFormFhirMapping trims resourceType and only keeps string searchParams entries', () => {
  const form = {
    layout: { type: 'form', children: [] },
    extensions: {
      [FORM_FHIR_MAPPING_EXTENSION_KEY]: {
        resourceType: '  Procedure  ',
        searchParams: { code: 'abc', bogus: 123, another: 'def' },
      },
    },
  };
  assert.deepEqual(getFormFhirMapping(form), { resourceType: 'Procedure', searchParams: { code: 'abc', another: 'def' } });
});

test('getFormFhirMapping omits an empty searchParams object entirely', () => {
  const form = {
    layout: { type: 'form', children: [] },
    extensions: { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'Observation', searchParams: { bogus: 123 } } },
  };
  assert.deepEqual(getFormFhirMapping(form), { resourceType: 'Observation' });
});

test('a FHIR resource belongs to an openEHR document by its id, and to a version of it by its number', () => {
  const resource = { resourceType: 'Observation', id: 'doc', meta: { versionId: '2' } };
  assert.equal(isConvertedFrom(resource, 'doc::hip.example::2'), true);
  assert.equal(isConvertedFrom(resource, 'doc::hip.example::1'), true, 'a newer version replaced it');
  assert.equal(isConvertedFrom(resource, 'doc::hip.example::3'), false, 'the last change is not there yet');
  assert.equal(isConvertedFrom(resource, 'other::hip.example::1'), false);
  assert.equal(isConvertedFrom({ id: 'doc' }, 'doc::hip.example::3'), true, 'a server without version numbers');
  assert.equal(isConvertedFrom(undefined, 'doc::hip.example::1'), false);
});
