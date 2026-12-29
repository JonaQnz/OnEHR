const assert = require('node:assert/strict');
const test = require('node:test');
const { checkCompositionPreservation, toOpenEhrFlatComposition } = require('../dist');

function form(bindings) {
  return {
    id: 'diagnosis', name: 'Diagnose', version: '1.0.0',
    sourceTemplates: [{ alias: 'dx', id: 'dx.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
    layout: { type: 'form', children: [] }, locales: {},
    bindings: Object.fromEntries(Object.entries(bindings).map(([id, openehr]) => [id, { openehr }])),
  };
}

// As EHRbase 2.30 returns it (GET ?format=FLAT), shortened.
const stored = {
  'dx/category|value': 'event', 'dx/category|code': '433', 'dx/category|terminology': 'openehr',
  'dx/context/start_time': '2024-03-01T10:00:00+01:00',
  'dx/context/setting|code': '238', 'dx/context/setting|value': 'other care', 'dx/context/setting|terminology': 'openehr',
  'dx/primary/name|code': 'E11.9', 'dx/primary/name|value': 'Diabetes mellitus Typ 2', 'dx/primary/name|terminology': 'icd-10-gm',
  'dx/primary/severity|code': 'at0048', 'dx/primary/severity|value': 'Moderate', 'dx/primary/severity|terminology': 'local',
  'dx/primary/language|code': 'de', 'dx/primary/language|terminology': 'ISO_639-1',
  'dx/primary/encoding|code': 'UTF-8', 'dx/primary/encoding|terminology': 'IANA_character-sets',
  'dx/language|code': 'de', 'dx/language|terminology': 'ISO_639-1',
  'dx/territory|code': 'DE', 'dx/territory|terminology': 'ISO_3166-1',
  'dx/composer|name': 'Test', 'dx/_uid': 'x::local::1',
};
const name = { flatPath: 'dx/primary/name', rmType: 'DV_CODED_TEXT', options: [{ value: 'E11.9', text: 'Diabetes mellitus Typ 2', terminology: 'icd-10-gm' }] };
const severity = { flatPath: 'dx/primary/severity', rmType: 'DV_CODED_TEXT' };

test('a form covering the complete content loses nothing, whatever version metadata EHRbase adds', () => {
  assert.deepEqual(checkCompositionPreservation(form({ name, severity }), stored), {
    lostPaths: [], startTime: '2024-03-01T10:00:00+01:00',
  });
});

test('an unbound element is reported', () => {
  assert.deepEqual(checkCompositionPreservation(form({ name }), stored).lostPaths, ['dx/primary/severity']);
});

test('a code behind a plain-text field or with an unknown terminology is reported', () => {
  const asText = form({ name: { flatPath: 'dx/primary/name', rmType: 'DV_TEXT' }, severity });
  assert.deepEqual(checkCompositionPreservation(asText, stored).lostPaths, ['dx/primary/name']);
  const withoutOption = form({ name: { ...name, options: [] }, severity });
  assert.deepEqual(checkCompositionPreservation(withoutOption, stored).lostPaths, ['dx/primary/name']);
});

test('context details, links and identifiers of other systems are reported', () => {
  const lost = checkCompositionPreservation(form({ name, severity }), {
    ...stored,
    'dx/context/setting|code': '225',
    'dx/context/case/identifier': 'FALL-1',
    'dx/primary/_link:0|target': 'ehr://x',
    'dx/context/_health_care_facility|name': 'Klinik',
  }).lostPaths;
  assert.deepEqual(lost, ['dx/context/_health_care_facility', 'dx/context/case/identifier', 'dx/context/setting', 'dx/primary/_link']);
});

test('a clinical field called "language" is not mistaken for the entry language', () => {
  const lost = checkCompositionPreservation(form({ name, severity }), {
    ...stored, 'dx/person/language|code': 'tr', 'dx/person/language|value': 'Türkisch', 'dx/person/language|terminology': 'ISO_639-1',
  }).lostPaths;
  assert.deepEqual(lost, ['dx/person/language']);
});

test('an observation time of its own is reported, the composition default is not', () => {
  const definition = form({ name, severity });
  const at = (time) => checkCompositionPreservation(definition, { ...stored, 'dx/pulse/time': time }).lostPaths;
  assert.deepEqual(at('2024-03-01T09:00:00Z'), []);
  assert.deepEqual(at('2024-02-01T09:00:00Z'), ['dx/pulse/time']);
});

test('what the form wrote itself is always editable again', () => {
  const definition = form({ count: { flatPath: 'dx/count', rmType: 'DV_COUNT' }, weight: { flatPath: 'dx/weight', rmType: 'DV_QUANTITY' }, active: { flatPath: 'dx/active', rmType: 'DV_BOOLEAN' } });
  const written = toOpenEhrFlatComposition(definition, { count: 3, weight: { magnitude: 63, unit: 'kg' }, active: false });
  assert.deepEqual(checkCompositionPreservation(definition, written).lostPaths, []);
});
