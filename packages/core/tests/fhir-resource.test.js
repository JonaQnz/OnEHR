const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FHIR_RESOURCE_TYPES, codeSystemName, countMappingOutcomes, describeFhirPath, fhirElementOf, fhirElements, fhirPathWords, fhirPlaceOf, flattenResource,
  mergeMappingResults, otherVersionOf, readableConditionPath, suggestFhirPlan, suggestFhirResourceType, suggestFhirTargets,
} = require('../dist/fhir-mapping');

test('flattenResource names what tells list entries apart and keeps the exact place', () => {
  const leaves = flattenResource({
    resourceType: 'Condition',
    code: { coding: [{
      system: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', code: 'I10.90',
      extension: [{ url: 'http://fhir.de/StructureDefinition/seitenlokalisation', valueCoding: { code: 'L' } }],
    }] },
    component: [{ code: { coding: [{ system: 'http://loinc.org', code: '8480-6' }] }, valueQuantity: { value: 120 } }],
    note: [{ text: 'a' }, { text: 'b' }],
    active: false,
  });
  const at = (path) => leaves.filter((leaf) => leaf.path === path).map(({ pointer, value }) => [pointer, value]);
  assert.deepEqual(at('code.coding(icd-10-gm).code'), [['/code/coding/0/code', 'I10.90']]);
  assert.deepEqual(at('code.coding(icd-10-gm).extension(seitenlokalisation).valueCoding.code'), [['/code/coding/0/extension/0/valueCoding/code', 'L']]);
  assert.deepEqual(at('component(8480-6).valueQuantity.value'), [['/component/0/valueQuantity/value', 120]]);
  assert.deepEqual(at('note.text'), [['/note/0/text', 'a'], ['/note/1/text', 'b']]);
  assert.deepEqual(at('active'), [['/active', false]]);
  assert.deepEqual(flattenResource(null), []);
});

test('readableConditionPath uses the same notation as a flattened resource', () => {
  const cases = {
    resourceType: 'resourceType',
    'code.coding[isList: true].code': 'code.coding.code',
    [`component[isList: true, where: 'code.coding[isList: true].code="8480-6"'].valueQuantity.value`]: 'component(8480-6).valueQuantity.value',
    [`extension[isList: true, where: "url='http://hl7.org/fhir/StructureDefinition/condition-assertedDate'"].valueDateTime`]: 'extension(condition-assertedDate).valueDateTime',
    [`code.coding[isList: true, where: "code='33732-9'"].code`]: 'code.coding(33732-9).code',
    '.[concat: "OBX.14.1, OBR.7.1"]': 'OBX.14.1 + OBR.7.1',
    'OBX.3.1': 'OBX.3.1',
  };
  for (const [condition, expected] of Object.entries(cases)) assert.equal(readableConditionPath(condition), expected);
});

test('real paths are described in words', () => {
  assert.equal(describeFhirPath('Condition', 'code.coding(icd-10-gm).code'), 'Diagnose · Code (ICD-10-GM)');
  assert.equal(describeFhirPath('Condition', 'code.coding(icd-10-gm).extension(seitenlokalisation).valueCoding.code'), 'Diagnose · Körperseite · Code (ICD-10-GM)');
  assert.equal(describeFhirPath('Observation', 'component(8480-6).valueQuantity.value'), 'Teilwert · systolisch');
  assert.equal(describeFhirPath('Condition', 'note.text'), 'Kommentar');
  assert.equal(describeFhirPath('Condition', 'somethingNew.code'), 'somethingNew · Code');
  // Places no form field goes to. The conditions of a mapping name them.
  assert.equal(describeFhirPath('Observation', 'subject.reference'), 'Patient · Verweis');
  assert.equal(describeFhirPath('Observation', 'component(8480-6).code.coding'), 'Teilwert · systolisch');
  assert.equal(describeFhirPath('Condition', 'extension(condition-assertedDate).valueDateTime'), 'Erweiterung · Festgestellt am');
  assert.equal(describeFhirPath('Condition', 'meta(some-profile).profile'), 'Metadaten · some-profile · Profil');
  // Code and display of one coding are one place, a free text next to them is another.
  assert.equal(fhirPlaceOf('code.coding(icd-10-gm).display'), fhirPlaceOf('code.coding(icd-10-gm).code'));
  assert.equal(fhirPlaceOf('code.text'), 'code.text');
  assert.equal(fhirPlaceOf('status'), 'status');
  assert.equal(describeFhirPath('Condition', fhirPlaceOf('code.coding(icd-10-gm).extension(seitenlokalisation).valueCoding.code')), 'Diagnose · Körperseite (ICD-10-GM)');
  assert.equal(describeFhirPath('Condition', fhirPlaceOf('encounter.identifier.value')), 'Fallnummer');
  assert.equal(describeFhirPath('Observation', fhirPlaceOf('valueQuantity.unit')), 'Messwert');
  assert.equal(fhirElementOf('Condition', 'encounter.identifier.system').path, 'encounter.identifier.value');
  assert.equal(codeSystemName('sct'), 'SNOMED CT');
  assert.equal(codeSystemName('v2-0052'), 'HL7');
  assert.equal(codeSystemName('something-else'), 'something-else');
  assert.deepEqual(fhirPathWords('Condition', 'clinicalStatus.coding(condition-clinical)'), { label: 'Klinischer Status', system: 'HL7' });
});

test('the element catalogue is consistent', () => {
  const kinds = new Set(['code', 'concept', 'text', 'date', 'time', 'duration', 'quantity', 'number', 'boolean', 'identifier', 'reference']);
  for (const { type, label } of FHIR_RESOURCE_TYPES) {
    const elements = fhirElements(type);
    assert.ok(label && elements.some(({ required }) => required), type);
    assert.equal(new Set(elements.map(({ path }) => path)).size, elements.length, `${type} lists an element twice`);
    for (const element of elements) assert.ok(kinds.has(element.kind) && element.label && element.words.length && !/[!*|]/.test(element.path), `${type}.${element.path}`);
  }
  assert.deepEqual(fhirElements('Unknown'), []);
});

test('suggestions follow name and data type', () => {
  const best = (flatPath, rmType, resourceType, label) => suggestFhirTargets({ flatPath, rmType, label }, resourceType)[0]?.element.path;
  assert.equal(best('d/primary_diagnosis/date_time_of_onset', 'DV_DATE_TIME', 'Condition'), 'onsetDateTime');
  assert.equal(best('d/primary_diagnosis/comment', 'DV_TEXT', 'Condition'), 'note.text');
  assert.equal(best('d/context/case_identification/case_identifier/identifier_value', 'DV_IDENTIFIER', 'Condition'), 'encounter.identifier.value');
  assert.equal(best('schlaf/schlafbericht/bemerkung', 'DV_TEXT', 'Observation', 'Bemerkung'), 'note.text');
  assert.equal(best('w/body_weight/any_event/weight', 'DV_QUANTITY', 'Observation'), 'valueQuantity', 'the only measurement is the result');
  assert.deepEqual(suggestFhirTargets({ flatPath: 'a/b', rmType: 'DV_MULTIMEDIA' }, 'Specimen'), []);
});

test('a name that merely contains a word is no match', () => {
  const best = (flatPath, rmType, resourceType, label) => suggestFhirTargets({ flatPath, rmType, label }, resourceType)[0]?.element.path;
  assert.notEqual(best('p/address/community_key', 'DV_TEXT', 'Patient', 'Gemeindeschlüssel'), 'address.city');
  assert.equal(best('p/address/city', 'DV_TEXT', 'Patient', 'Stadt / Gemeinde'), 'address.city');
  assert.equal(best('m/bericht/verlaufsnotiz', 'DV_TEXT', 'Observation', 'Verlaufsnotiz'), 'note.text', 'the end of a compound says what it is');
  assert.equal(best('ctx/composer_name', 'DV_TEXT', 'Condition', 'Verfasser des Dokuments'), 'recorder.display');
  const planned = (field, resourceType) => suggestFhirPlan([field], resourceType).get(field.flatPath)?.path;
  assert.equal(planned({ flatPath: 'b/any_event/status_of_clothing', rmType: 'DV_CODED_TEXT', label: 'Status der Bekleidung' }, 'Observation'), 'valueCodeableConcept', 'not the status of the observation');
  assert.equal(planned({ flatPath: 'b/context/case_started', rmType: 'DV_DATE_TIME', label: 'Fall-Beginn' }, 'Observation'), undefined, 'the case begins, not the measurement');
  assert.equal(planned({ flatPath: 'b/context/reason_for_request', rmType: 'DV_TEXT', label: 'Grund für die Anforderung' }, 'Observation'), undefined, 'a text is no order number');
});

test('a plan has no second-best targets, and alternatives of one entry share theirs', () => {
  const name = (group) => ({ flatPath: `d/${group}/problem_diagnosis_name`, rmType: 'DV_TEXT', label: 'Name des Problems/ der Diagnose' });
  assert.equal(suggestFhirPlan([name('primary')], 'Condition').get('d/primary/problem_diagnosis_name').path, 'code');
  assert.equal(suggestFhirPlan([name('primary')], 'Condition', ['code']).size, 0, 'better none than the category');
  const plan = suggestFhirPlan([
    { flatPath: 'd/context/case_identifier/identifier_value', rmType: 'DV_IDENTIFIER', label: 'Fall-Kennung' }, { flatPath: 'd/context/case_identifier/text_value', rmType: 'DV_TEXT', label: 'Fall-Kennung' },
  ], 'Condition');
  assert.deepEqual([...plan.values()].map(({ path }) => path), ['encounter.identifier.value', 'encounter.identifier.value']);
});

test('a template without a mapping gets a resource type by its name, its entries and its fields', () => {
  assert.equal(suggestFhirResourceType('test_Diagnosis.v1.1.1', []), 'Condition');
  assert.equal(suggestFhirResourceType('test_MedicationStatement.v2', []), 'MedicationStatement');
  const diagnosis = [{ flatPath: 'x/a/problem_diagnosis', rmType: 'DV_TEXT' }, { flatPath: 'x/a/severity', rmType: 'DV_CODED_TEXT' }, { flatPath: 'x/a/body_site', rmType: 'DV_TEXT' }];
  assert.equal(suggestFhirResourceType('something.v1', diagnosis, ['EVALUATION', 'EVALUATION', 'EVALUATION', 'INSTRUCTION']), 'Condition');
  assert.equal(suggestFhirResourceType('something.v1', []), 'Observation');
});

test('another version of a template is found by its name', () => {
  assert.equal(otherVersionOf('test_Diagnosis.v1.1.1', ['test_Diagnosis.v1.2.0', 'test_Diagnosis.v1.10.0', 'test_Diagnosis.v1.1.1', 'test_DiagnosticReport.v2']), 'test_Diagnosis.v1.10.0');
  assert.equal(otherVersionOf('schlaf.v1', ['test_Diagnosis.v1.2.0']), undefined);
});

test('a plan never gives a single-valued element to two fields', () => {
  const plan = suggestFhirPlan([
    { flatPath: 'b/any_event/systolic', rmType: 'DV_QUANTITY' }, { flatPath: 'b/any_event/pulse', rmType: 'DV_QUANTITY' }, { flatPath: 'b/any_event/height', rmType: 'DV_QUANTITY' },
    { flatPath: 'b/start', rmType: 'DV_DATE_TIME' }, { flatPath: 'b/beginn', rmType: 'DV_DATE_TIME' },
    { flatPath: 'b/comment', rmType: 'DV_TEXT' }, { flatPath: 'b/kommentar', rmType: 'DV_TEXT' },
  ], 'Observation');
  assert.equal(plan.get('b/any_event/pulse').path, 'component.valueQuantity', 'several measurements become components');
  assert.equal(plan.get('b/comment').path, 'note.text');
  assert.equal(plan.get('b/kommentar').path, 'note.text', 'a list takes both');
  const single = [...plan.values()].filter(({ list }) => !list).map(({ path }) => path);
  assert.equal(new Set(single).size, single.length);
});

test('a later part of a run adds to the earlier one', () => {
  const lost = (flatPath) => ({ flatPath, outcome: 'lost', targets: [] });
  const arrives = (flatPath) => ({ flatPath, outcome: 'arrives', targets: [{ path: 'note.text' }] });
  const merged = mergeMappingResults([arrives('a'), lost('b'), lost('c')], [lost('a'), arrives('b'), arrives('d')], true);
  assert.deepEqual(merged, [arrives('a'), { ...arrives('b'), onlyAlone: true }, lost('c'), arrives('d')]);
  assert.deepEqual(countMappingOutcomes(merged), { arrives: 3, lost: 1, unclear: 0, untested: 0 });
});
