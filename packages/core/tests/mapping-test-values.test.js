const assert = require('node:assert/strict');
const test = require('node:test');
const { changedTestValues, otherTypesOf, readMappingTest, readTestValues, TEST_AUTHOR } = require('../dist/fhir-mapping');

const field = (name, rmType, extra = {}) => ({ flatPath: `doc/${name}`, label: name, rmType, section: [], repeatable: false, ...extra });
const FIELDS = [
  field('weight', 'DV_QUANTITY'), field('comment', 'DV_TEXT'), field('name', 'DV_TEXT'), field('onset', 'DV_DATE_TIME'),
  field('status', 'DV_CODED_TEXT', { options: [{ code: 'at1', text: 'Aktiv' }, { code: 'at2', text: 'Inaktiv' }] }),
];

test('reads the values of a document for every data type', () => {
  const fields = [
    ...FIELDS, field('share', 'DV_PROPORTION'), field('length', 'DV_DURATION'), field('number', 'DV_IDENTIFIER'),
    field('sure', 'DV_BOOLEAN', { options: [{ code: 'true', text: 'Ja' }] }), field('coded', 'DV_TEXT'), field('empty', 'DV_TEXT'), { ...field('x', 'DV_TEXT'), flatPath: 'ctx/composer_name' },
  ];
  assert.deepEqual(readTestValues({
    'doc/weight|magnitude': 72.5, 'doc/weight|unit': 'kg', 'doc/comment': 'Text', 'doc/onset': '2026-01-02T10:00:00Z',
    'doc/name': 'Asthma', 'doc/name/_mapping:0|match': '=', 'doc/name/_mapping:0/target|code': 'J45.9', 'doc/name/_mapping:0/target|terminology': 'icd',
    'doc/status|code': 'at2', 'doc/status|value': 'Inaktiv', 'doc/status|terminology': 'local',
    'doc/share|numerator': 40, 'doc/share|denominator': 100, 'doc/length': 'PT15M', 'doc/number|id': 'N-1', 'doc/sure': false,
    'doc/coded|code': 'A1', 'doc/coded|value': 'Kodiert', 'doc/coded|terminology': 'own', 'ctx/composer_name': 'onEHR',
  }, fields), {
    'doc/weight': { value: '72.5', unit: 'kg' }, 'doc/comment': { value: 'Text' }, 'doc/onset': { value: '2026-01-02T10:00:00Z' },
    'doc/name': { value: 'Asthma', code: 'J45.9', terminology: 'icd' }, 'doc/status': { value: 'at2' }, 'doc/share': { value: '40' },
    'doc/length': { value: '15', unit: 'minute' }, 'doc/number': { value: 'N-1' }, 'doc/sure': { value: 'false' },
    'doc/coded': { value: 'Kodiert', code: 'A1', terminology: 'own', coded: true },
  });
});

test('tells which fields are filled differently; missing and empty are the same', () => {
  const before = { a: { value: '1', unit: 'kg' }, b: { value: 'x' }, c: { value: '' } };
  assert.deepEqual(changedTestValues(before, { a: { value: '1', unit: 'g' }, b: { value: 'x' } }), ['a']);
  assert.deepEqual(changedTestValues(before, { a: before.a, b: { value: 'x', code: 'X1' }, d: { value: 'new' } }), ['b', 'd']);
});

test('knows the other data types of an entry', () => {
  const paths = ['doc/dose/quantity_value', 'doc/dose/text_value', 'doc/dose/interval<dv_quantity>_value/lower', 'doc/dose/interval<dv_quantity>_value/upper', 'doc/comment'];
  assert.deepEqual(otherTypesOf(paths[0], paths), paths.slice(1, 4));
  assert.deepEqual(otherTypesOf(paths[2], paths), paths.slice(0, 2), 'both ends of an interval belong together');
  assert.deepEqual(otherTypesOf('doc/comment', paths), []);
});

/** What the other system makes of the values. The name only arrives with an active status. */
let documents = 0;
function convert(values) {
  documents += 1;
  const get = (name) => values[`doc/${name}`]?.value;
  return {
    resourceType: 'Condition', id: `id-${documents}`, meta: { versionId: '1', lastUpdated: `2026-05-01T10:00:${10 + documents}Z` },
    recordedDate: `2026-05-01T10:00:${10 + documents}Z`, recorder: { display: `${TEST_AUTHOR} ${documents}` }, identifier: [{ value: `id-${documents}` }],
    ...(get('comment') ? { note: [{ text: get('comment') }] } : {}),
    ...(get('onset') ? { onsetDateTime: get('onset').replace('T10:00:00Z', 'T12:00:00+02:00') } : {}),
    ...(get('status') ? { clinicalStatus: { coding: [{ code: get('status') === 'at1' ? 'active' : 'inactive' }] } } : {}),
    ...(get('status') === 'at1' && get('name') ? { code: { text: get('name') } } : {}),
  };
}
const START = { 'doc/weight': { value: '72.5', unit: 'kg' }, 'doc/comment': { value: 'Erster Text' }, 'doc/name': { value: 'Asthma' }, 'doc/onset': { value: '2026-01-02T10:00:00Z' }, 'doc/status': { value: 'at1' } };
const state = (values) => ({ values, resource: convert(values) });
const outcomes = ({ results }) => Object.fromEntries(results.map(({ flatPath, outcome, targets }) => [flatPath.slice(4), outcome === 'arrives' ? targets.map(({ path }) => path).join() : outcome]));
const NOTHING = { results: [], known: [] };

test('finds free values without any run before, and leaves selections open', () => {
  assert.deepEqual(outcomes(readMappingTest({ fields: FIELDS, last: NOTHING, now: state(START) })), { weight: 'lost', comment: 'note.text', name: 'code.text', onset: 'onsetDateTime' });
});

test('learns what a selection turns into once only this field is changed, and what depends on it', () => {
  const first = state(START);
  const opened = readMappingTest({ fields: FIELDS, last: NOTHING, now: first });
  const second = state({ ...START, 'doc/status': { value: 'at2' } });
  const learned = readMappingTest({ fields: FIELDS, last: opened, now: second, before: first });
  // The place of the name changed as well: it was there before and is gone now.
  assert.match(outcomes(learned).status, /clinicalStatus\.coding/);
  assert.equal(outcomes(learned).name, 'lost');
  assert.deepEqual(learned.changed, ['clinicalStatus.coding.code', 'code.text'], 'id, author and moment of saving are no change');

  const third = state({ ...START, 'doc/status': { value: 'at2' }, 'doc/comment': { value: 'Zweiter Text' } });
  const later = readMappingTest({ fields: FIELDS, last: learned, now: third, before: second });
  assert.match(outcomes(later).status, /clinicalStatus\.coding/, 'what was learned stays known');
  assert.deepEqual(later.changed, ['note.text']);

  const back = readMappingTest({ fields: FIELDS, last: later, now: state(START), before: third });
  assert.equal(outcomes(back).name, 'code.text');
});

test('a change elsewhere says nothing about fields that were missing before as well', () => {
  const values = { ...START, 'doc/status': { value: 'at2' } };
  // The run knows that the name can arrive, in another document than this one.
  const results = [{ flatPath: 'doc/name', outcome: 'arrives', targets: [{ path: 'code.text' }] }];
  const read = (next) => outcomes(readMappingTest({ fields: FIELDS, last: { results, known: results }, before: state(values), now: state(next) }));
  assert.equal(read({ ...values, 'doc/comment': { value: 'Neu' } }).name, 'code.text');
  assert.equal(read({ ...values, 'doc/name': { value: 'Anders' } }).name, 'lost', 'its own new value does');
});

test('an emptied field keeps its place, and an ordinary value proves nothing', () => {
  const first = state(START);
  const opened = readMappingTest({ fields: FIELDS, last: NOTHING, now: first });
  const { 'doc/comment': _comment, ...rest } = START;
  const emptied = readMappingTest({ fields: FIELDS, last: opened, now: state(rest), before: first });
  assert.equal(outcomes(emptied).comment, 'note.text');
  const chance = readMappingTest({ fields: FIELDS, last: NOTHING, now: { values: { 'doc/weight': { value: '1', unit: 'kg' } }, resource: { resourceType: 'Condition', stage: [{ rank: 1 }] } } });
  assert.deepEqual(outcomes(chance), { weight: 'lost' });
});
