'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseOpt, checkOptStructure, findAll } = require('./opt-structure');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE_DIR = path.join(ROOT, 'tests', 'fixtures', 'ui-test-templates');
const ICU_PATH = path.join(FIXTURE_DIR, 'ui_test_vital_signs_icu.v1.opt.xml');
const DIAGNOSIS_PATH = path.join(
  ROOT,
  'packages',
  'openehr-engine',
  'tests',
  'fixtures',
  'test_Diagnosis.v1.1.1.opt.xml',
);

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

test('opt-structure exports exactly parseOpt, checkOptStructure, findAll', () => {
  assert.deepStrictEqual(
    Object.keys(require('./opt-structure')).sort(),
    ['checkOptStructure', 'findAll', 'parseOpt'],
  );
});

test('parseOpt returns the template node and findAll walks depth-first', () => {
  const xml = read(ICU_PATH);
  const template = parseOpt(xml);
  assert.strictEqual(template.name, 'template');
  const names = findAll(template, () => true).map((node) => node.name);
  assert.ok(names.includes('template'));
  assert.ok(names.includes('definition'));
  assert.throws(() => parseOpt('<not-a-template/>'));
});

test('test_Diagnosis.v1.1.1 OPT has no structure violations', () => {
  assert.deepStrictEqual(checkOptStructure(read(DIAGNOSIS_PATH)), []);
});

test('every UI test template OPT has no structure violations', () => {
  const files = fs
    .readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith('.opt.xml'))
    .sort();
  assert.ok(files.length >= 1, 'at least one UI test template fixture');
  for (const file of files) {
    assert.deepStrictEqual(checkOptStructure(read(path.join(FIXTURE_DIR, file))), [], file);
  }
});

const xml = read(ICU_PATH);
const negatives = [
  {
    name: 'N1 RM child type not allowed',
    mutate: (input) =>
      input.replace(
        '<rm_type_name>HISTORY</rm_type_name>',
        '<rm_type_name>ITEM_TREE</rm_type_name>',
      ),
    expected: 'OBSERVATION.data must not contain ITEM_TREE',
  },
  {
    name: 'N2 unexpected template child',
    mutate: (input) =>
      input.replace(
        '</template>',
        '<term_definitions code="at0000"><items id="text">x</items></term_definitions></template>',
      ),
    expected: 'template: unexpected element <term_definitions>',
  },
  {
    name: 'N3 missing archetype_id',
    mutate: (input) =>
      input.replace(
        /<archetype_id>\s*<value>openEHR-EHR-COMPOSITION\.encounter\.v1<\/value>\s*<\/archetype_id>/,
        '',
      ),
    expected: 'definition: missing archetype_id',
  },
  {
    name: 'N4 C_MULTIPLE_ATTRIBUTE needs cardinality last',
    mutate: (input) => input.replace(/<cardinality>[\s\S]*?<\/cardinality>/, ''),
    expected: 'needs <cardinality> as last child',
  },
  {
    name: 'N5 child out of order',
    mutate: (input) =>
      input.replace(
        '<rm_attribute_name>content</rm_attribute_name>',
        '<rm_attribute_name>content</rm_attribute_name><cardinality><is_ordered>false</is_ordered><is_unique>false</is_unique><interval><lower_included>true</lower_included><upper_included>false</upper_included><lower_unbounded>false</lower_unbounded><upper_unbounded>true</upper_unbounded><lower>0</lower></interval></cardinality>',
      ),
    expected: 'out of order',
  },
  {
    name: 'N6 undefined at-code',
    mutate: (input) => input.replace('<node_id>at0001</node_id>', '<node_id>at9999</node_id>'),
    expected: 'code at9999 not defined in term_definitions',
  },
  {
    name: 'N7 existence upper > 1',
    mutate: (input) =>
      input.replace(
        '<lower>0</lower><upper>1</upper></existence>',
        '<lower>0</lower><upper>6</upper></existence>',
      ),
    expected: 'existence upper 6 > 1',
  },
  {
    name: 'N8 malformed XML',
    mutate: (input) => input.replace('</definition>', ''),
    expected: 'xml: not well-formed',
  },
];

for (const { name, mutate, expected } of negatives) {
  test(`${name} -> ${expected}`, () => {
    const mutated = mutate(xml);
    assert.notStrictEqual(mutated, xml, 'mutation changed the fixture');
    const violations = checkOptStructure(mutated);
    assert.ok(
      violations.some((message) => message.includes(expected)),
      `expected violation including ${JSON.stringify(expected)}, got ${JSON.stringify(violations)}`,
    );
  });
}
