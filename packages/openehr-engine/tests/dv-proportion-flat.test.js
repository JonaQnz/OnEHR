const assert = require('node:assert/strict');
const test = require('node:test');
const { toOpenEhrFlatComposition, fromOpenEhrFlatComposition } = require('../dist');

// DV_PROPORTION support added 2026-09-02 after auditing the codebase
// against the openEHR RM Data Types spec - previously had no branch at all
// in setFlatValue/readFlatValue, fell through to a bare `output[key] =
// value` write with no suffix. numerator/denominator are always suffixed
// sibling keys, same convention as DV_QUANTITY's magnitude/unit - both
// confirmed against a real EHRbase WebTemplate ("Vital_Signs" SpO₂). |type
// is a PROPORTION_KIND ordinal (java.lang.Long), NOT the kind's string
// name - confirmed live via a real EHRbase submission that rejected the
// string with "Cannot deserialize value of type `java.lang.Long` from
// String \"percent\"". Ordinals per BaseTypes.xsd (0=ratio, 1=unitary,
// 2=percent, 3=fraction, 4=integer_fraction).
const PATH = '/content/data/items[at0005]';

function definition(proportionType) {
  return {
    sourceTemplates: [{ alias: 'obs', id: 'obs.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
    layout: {
      type: 'form',
      children: [{ id: 'ratio_field', type: 'input-proportion', binding: { path: PATH, rmType: 'DV_PROPORTION' }, ...(proportionType ? { proportionType } : {}) }],
    },
    bindings: {},
  };
}

test('a {numerator, denominator} value writes both to their own suffix, never a bare path', () => {
  const flat = toOpenEhrFlatComposition(definition('ratio'), { ratio_field: { numerator: 1, denominator: 128 } });
  assert.equal(flat[`${PATH}|numerator`], 1);
  assert.equal(flat[`${PATH}|denominator`], 128);
  assert.equal(flat[`${PATH}|type`], 0, 'PROPORTION_KIND ordinal for "ratio", not the string name');
  assert.equal(flat[PATH], undefined, 'must never write a bare, unsuffixed key for DV_PROPORTION');
});

test('type "percent" with only a numerator supplied still writes the implied denominator of 100', () => {
  const flat = toOpenEhrFlatComposition(definition('percent'), { ratio_field: { numerator: 45.2 } });
  assert.equal(flat[`${PATH}|numerator`], 45.2);
  assert.equal(flat[`${PATH}|denominator`], 100);
  assert.equal(flat[`${PATH}|type`], 2, 'PROPORTION_KIND ordinal for "percent", not the string name');
});

test('type "unitary" with only a numerator supplied still writes the implied denominator of 1', () => {
  const flat = toOpenEhrFlatComposition(definition('unitary'), { ratio_field: { numerator: 0.35 } });
  assert.equal(flat[`${PATH}|numerator`], 0.35);
  assert.equal(flat[`${PATH}|denominator`], 1);
});

test('an incompatible denominator fails without changing the value', () => {
  assert.throws(() => toOpenEhrFlatComposition(definition('percent'), { ratio_field: { numerator: 1, denominator: 4 } }), /Nenner muss 100 sein/);
});

test('an unconstrained field always writes a ratio type', () => {
  const flat = toOpenEhrFlatComposition(definition(undefined), { ratio_field: { numerator: 1, denominator: 100 } });
  assert.equal(flat[`${PATH}|numerator`], 1);
  assert.equal(flat[`${PATH}|denominator`], 100);
  assert.equal(flat[`${PATH}|type`], 0);
});

test('the bound RM alternative supplies the type and FLAT path for an older form', () => {
  const tree = { id: 'root', children: [
    { id: 'saturation', rmType: 'DV_PROPORTION', aqlPath: PATH, proportionTypes: ['percent'] },
    { id: 'count', rmType: 'DV_COUNT', aqlPath: PATH },
  ] };
  const form = definition(undefined);
  const flat = toOpenEhrFlatComposition(form, { ratio_field: { numerator: 97 } }, {}, tree);
  assert.equal(flat['root/saturation|numerator'], 97);
  assert.equal(flat['root/saturation|denominator'], 100);
  assert.equal(flat['root/saturation|type'], 2);
  assert.equal(flat['root/count|type'], undefined);
  assert.deepEqual(fromOpenEhrFlatComposition(form, flat, tree), { ratio_field: { numerator: 97, denominator: 100 } });
  assert.deepEqual(require('../dist').auditFormBindings(form, tree), []);
});

test('a count uses a bare FLAT key and ignores supplemental attributes when reading', () => {
  const form = definition(undefined);
  form.layout.children[0].binding.rmType = 'DV_COUNT';
  const flat = toOpenEhrFlatComposition(form, { ratio_field: '2' });
  assert.equal(flat[PATH], 2);
  assert.deepEqual(fromOpenEhrFlatComposition(form, { [`${PATH}|magnitude_status`]: '~', ...flat }), { ratio_field: 2 });
  assert.throws(() => toOpenEhrFlatComposition(form, { ratio_field: { magnitude: 2 } }), /DV_COUNT erfordert eine ganze Zahl/);
});

test('an empty value writes nothing at all', () => {
  const flat = toOpenEhrFlatComposition(definition('ratio'), {});
  assert.equal(Object.keys(flat).filter((key) => key.startsWith(PATH)).length, 0);
});

test('round-trips: write then read back reconstructs {numerator, denominator}', () => {
  const flat = toOpenEhrFlatComposition(definition('ratio'), { ratio_field: { numerator: 1, denominator: 128 } });
  const values = fromOpenEhrFlatComposition(definition('ratio'), flat);
  assert.deepEqual(values.ratio_field, { numerator: 1, denominator: 128 });
});

test('reading back a numerator with no denominator sibling at all omits denominator, not a fabricated one', () => {
  const flat = { [`${PATH}|numerator`]: 45.2 };
  const values = fromOpenEhrFlatComposition(definition('percent'), flat);
  assert.deepEqual(values.ratio_field, { numerator: 45.2 });
});
