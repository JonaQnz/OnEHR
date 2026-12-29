const assert = require('node:assert/strict');
const test = require('node:test');
const { readTestValues } = require('core');
const { buildTestDocument, testUnits, TestValueError, DOCUMENT_AUTHOR, DOCUMENT_TIME } = require('../dist');

const at = (id, rmType, extra = {}) => ({ id, rmType, min: 0, max: 1, aqlPath: `/x[${id}]/value`, ...extra });
const options = (...codes) => ({ inputs: [{ suffix: 'code', type: 'CODED_TEXT', terminology: 'local', list: codes.map((value) => ({ value, label: `Label ${value}` })) }] });
const units = (...list) => ({ inputs: [{ suffix: 'magnitude', type: 'DECIMAL' }, { suffix: 'unit', type: 'CODED_TEXT', list: list.map((value) => ({ value })) }] });
const same = (node) => ({ ...node, min: 1, aqlPath: '/dose' });
const tree = {
  id: 'doc', rmType: 'COMPOSITION', min: 1, max: 1, children: [{ id: 'main', rmType: 'EVALUATION', min: 0, max: 1, children: [
    at('name', 'DV_TEXT', { min: 1 }), at('comment', 'DV_TEXT'), at('onset', 'DV_DATE_TIME'), at('day', 'DV_DATE'), at('clock', 'DV_TIME'),
    at('weight', 'DV_QUANTITY', units('kg', 'g')), at('score', 'DV_COUNT', { inputs: [{ type: 'INTEGER' }] }),
    at('length', 'DV_DURATION', { inputs: [{ suffix: 'day', type: 'INTEGER' }, { suffix: 'hour', type: 'INTEGER' }] }),
    at('status', 'DV_CODED_TEXT', options('at1', 'at2')), at('sure', 'DV_BOOLEAN', { inputs: [{ type: 'BOOLEAN' }] }), at('number', 'DV_IDENTIFIER'),
    { id: 'dose', rmType: 'ELEMENT', min: 0, max: 1, children: [same(at('quantity_value', 'DV_QUANTITY', units('mg'))), same(at('text_value', 'DV_TEXT'))] },
  ] }],
};
const RM = { name: 'DV_TEXT', comment: 'DV_TEXT', onset: 'DV_DATE_TIME', day: 'DV_DATE', clock: 'DV_TIME', weight: 'DV_QUANTITY', score: 'DV_COUNT', length: 'DV_DURATION', status: 'DV_CODED_TEXT', sure: 'DV_BOOLEAN', number: 'DV_IDENTIFIER', 'dose/quantity_value': 'DV_QUANTITY', 'dose/text_value': 'DV_TEXT' };
const path = (name) => `doc/main/${name}`;
const fields = Object.keys(RM).map(path);
const infos = Object.entries(RM).map(([name, rmType]) => ({ flatPath: path(name), rmType, label: name, section: [], repeatable: false, ...(name === 'status' ? { options: [{ code: 'at1', text: '' }, { code: 'at2', text: '' }] } : {}) }));
const build = (values, extra = {}) => buildTestDocument({ tree, fields, author: 'onEHR Testwert 1', time: '2026-05-01T10:00:00Z', ...(values ? { values: Object.fromEntries(Object.entries(values).map(([name, value]) => [path(name), typeof value === 'string' ? { value } : value])) } : {}), ...extra });
const of = (document, name) => Object.fromEntries(Object.entries(document).filter(([key]) => key === path(name) || key.startsWith(`${path(name)}|`) || key.startsWith(`${path(name)}/`)).map(([key, value]) => [key.slice(path(name).length), value]));

test('starts with an invented value in every field, and reads the same values back', () => {
  const document = build();
  assert.equal(document[DOCUMENT_AUTHOR], 'onEHR Testwert 1');
  assert.equal(document[DOCUMENT_TIME], '2026-05-01T10:00:00Z');
  const values = readTestValues(document, infos);
  assert.deepEqual(fields.filter((field) => !values[field]).length, 1, 'only one of the two data types of the dose');
  assert.deepEqual(buildTestDocument({ tree, fields, values, author: 'onEHR Testwert 1', time: '2026-05-01T10:00:00Z' }), document);
});

test('writes every data type as EHRbase expects it', () => {
  const document = build({
    name: 'Asthma', onset: '2026-01-02T10:00:00Z', day: '2026-01-02', clock: '08:30:00', weight: { value: '72,5', unit: 'g' }, score: '12',
    length: { value: '3', unit: 'hour' }, status: 'at2', sure: 'false', number: 'N-1', 'dose/text_value': 'zwei Tabletten',
  });
  assert.deepEqual(of(document, 'name'), { '': 'Asthma' });
  assert.deepEqual(of(document, 'onset'), { '': '2026-01-02T10:00:00Z' });
  assert.deepEqual(of(document, 'day'), { '': '2026-01-02' });
  assert.deepEqual(of(document, 'clock'), { '': '08:30:00' });
  assert.deepEqual(of(document, 'weight'), { '|magnitude': 72.5, '|unit': 'g' });
  assert.deepEqual(of(document, 'score'), { '': 12 });
  assert.deepEqual(of(document, 'length'), { '': 'PT3H' });
  assert.equal(of(document, 'status')['|code'], 'at2');
  assert.deepEqual(of(document, 'sure'), { '': false });
  assert.equal(of(document, 'number')['|id'], 'N-1');
  assert.deepEqual([of(document, 'dose/text_value'), of(document, 'dose/quantity_value')], [{ '': 'zwei Tabletten' }, {}]);
  assert.deepEqual(of(document, 'comment'), {}, 'what was left empty is not in the document');
});

test('attaches a code to a text as forms do, or makes it a coded text', () => {
  const code = { value: 'Asthma', code: 'J45.9', terminology: 'icd' };
  assert.deepEqual(of(build({ name: code }), 'name'), { '': 'Asthma', '/_mapping:0|match': '=', '/_mapping:0/target|code': 'J45.9', '/_mapping:0/target|terminology': 'icd' });
  assert.deepEqual(of(build({ name: { ...code, coded: true } }), 'name'), { '|code': 'J45.9', '|value': 'Asthma', '|terminology': 'icd' });
});

test('fills what the template demands even if somebody emptied it', () => {
  assert.ok(of(build({ comment: 'Text', name: '' }), 'name')['']);
});

test('says which field cannot hold a value', () => {
  const refused = (values, name, message) => assert.throws(() => build(values), (error) => error instanceof TestValueError && error.flatPath === path(name) && message.test(error.message), name);
  refused({ weight: 'viel' }, 'weight', /keine Zahl/);
  refused({ weight: { value: '1', unit: 'mm' } }, 'weight', /Einheit „mm“/);
  refused({ score: '1.5' }, 'score', /ganze Zahl/);
  refused({ onset: 'gestern' }, 'onset', /kein Zeitpunkt/);
  refused({ day: '2026-13-45' }, 'day', /kein Datum/);
  refused({ status: 'at9' }, 'status', /nicht in der Auswahl/);
  refused({ unknown: 'x' }, 'unknown', /gibt es im Template nicht/);
});

test('names the units to choose from', () => {
  assert.deepEqual(testUnits(tree, fields), { [path('weight')]: ['kg', 'g'], [path('length')]: ['day', 'hour'], [path('dose/quantity_value')]: ['mg'] });
});
