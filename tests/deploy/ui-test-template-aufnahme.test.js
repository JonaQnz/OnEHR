'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XMLValidator } = require('fast-xml-parser');

const { parseOpt, checkOptStructure, findAll } = require('./opt-structure');

const ROOT = path.join(__dirname, '..', '..');
const OPT_PATH = path.join(
  ROOT,
  'tests',
  'fixtures',
  'ui-test-templates',
  'ui_test_aufnahme.v1.opt.xml',
);

function readOpt() {
  return fs.readFileSync(OPT_PATH, 'utf8');
}

function firstChild(node, name) {
  return node.children.find((child) => child.name === name) || null;
}

function childText(node, name) {
  const child = firstChild(node, name);
  return child ? child.text.trim() : null;
}

function archetypeIdOf(node) {
  const archetypeId = firstChild(node, 'archetype_id');
  return archetypeId ? childText(archetypeId, 'value') : null;
}

function rmTypeOf(node) {
  return childText(node, 'rm_type_name');
}

function occurrencesOf(node) {
  const occurrences = firstChild(node, 'occurrences');
  if (!occurrences) return { lower: null, upperUnbounded: null };
  return {
    lower: childText(occurrences, 'lower'),
    upperUnbounded: childText(occurrences, 'upper_unbounded'),
  };
}

test('ui_test_aufnahme.v1 OPT is well-formed XML', () => {
  assert.strictEqual(XMLValidator.validate(readOpt()), true);
});

test('ui_test_aufnahme.v1 OPT has no structure violations', () => {
  assert.deepStrictEqual(checkOptStructure(readOpt()), []);
});

test('ui_test_aufnahme.v1 OPT has template_id and concept ui_test_aufnahme.v1', () => {
  const template = parseOpt(readOpt());
  const templateId = firstChild(template, 'template_id');
  assert.ok(templateId, 'template_id is present');
  assert.strictEqual(childText(templateId, 'value'), 'ui_test_aufnahme.v1');
  assert.strictEqual(childText(template, 'concept'), 'ui_test_aufnahme.v1');
});

test('ui_test_aufnahme.v1 OPT has no ontology, component_ontologies or term_definitions at template level', () => {
  const template = parseOpt(readOpt());
  const names = template.children.map((child) => child.name);
  for (const forbidden of ['ontology', 'component_ontologies', 'term_definitions']) {
    assert.ok(!names.includes(forbidden), `template must not contain ${forbidden}`);
  }
});

test('ui_test_aufnahme.v1 OPT definition is the encounter COMPOSITION', () => {
  const template = parseOpt(readOpt());
  const definition = firstChild(template, 'definition');
  assert.ok(definition, 'definition is present');
  assert.strictEqual(archetypeIdOf(definition), 'openEHR-EHR-COMPOSITION.encounter.v1');
});

test('ui_test_aufnahme.v1 OPT content has exactly one EVALUATION ui_test_admission archetype root', () => {
  const template = parseOpt(readOpt());
  const content = findAll(
    template,
    (node) =>
      node.xsiType === 'C_MULTIPLE_ATTRIBUTE' &&
      childText(node, 'rm_attribute_name') === 'content',
  );
  assert.strictEqual(content.length, 1, 'one content attribute');
  const children = content[0].children.filter((child) => child.name === 'children');
  assert.strictEqual(children.length, 1, 'content has exactly one children node');
  assert.strictEqual(rmTypeOf(children[0]), 'EVALUATION');
  assert.strictEqual(archetypeIdOf(children[0]), 'openEHR-EHR-EVALUATION.ui_test_admission.v0');

  const archetypeIds = findAll(template, (node) => node.name === 'archetype_id');
  for (const archetypeId of archetypeIds) {
    const value = childText(archetypeId, 'value');
    if (value === 'openEHR-EHR-COMPOSITION.encounter.v1') continue;
    assert.ok(value.includes('.ui_test_'), `archetype_id ${value} contains .ui_test_`);
  }
});

test('ui_test_aufnahme.v1 OPT archetype_id values match the OPT archetype id pattern', () => {
  const template = parseOpt(readOpt());
  const archetypeIds = findAll(template, (node) => node.name === 'archetype_id');
  assert.ok(archetypeIds.length > 0, 'at least one archetype_id is present');
  for (const archetypeId of archetypeIds) {
    const value = childText(archetypeId, 'value');
    assert.match(
      value,
      /^openEHR-EHR-[A-Z_]+\.[a-z0-9_]+(-[a-z0-9_]+)?\.v\d+$/,
      `archetype_id ${value} matches OPT pattern`,
    );
  }
});

test('ui_test_aufnahme.v1 OPT includes the required rm_type_name values', () => {
  const template = parseOpt(readOpt());
  const rmTypes = findAll(template, (node) => node.name === 'rm_type_name').map((node) =>
    node.text.trim(),
  );
  for (const rmType of [
    'DV_TEXT',
    'DV_CODED_TEXT',
    'DV_QUANTITY',
    'DV_ORDINAL',
    'DV_DATE_TIME',
    'DV_BOOLEAN',
    'DV_COUNT',
    'CLUSTER',
  ]) {
    assert.ok(rmTypes.includes(rmType), `rm_type_name ${rmType}`);
  }
});

test('ui_test_aufnahme.v1 OPT has nested CLUSTER objects with unbounded occurrences', () => {
  const template = parseOpt(readOpt());
  const clusters = findAll(
    template,
    (node) => node.xsiType === 'C_COMPLEX_OBJECT' && rmTypeOf(node) === 'CLUSTER',
  );
  const elements = findAll(
    template,
    (node) => node.xsiType === 'C_COMPLEX_OBJECT' && rmTypeOf(node) === 'ELEMENT',
  );

  const hasNestedClusters = clusters.some((cluster) =>
    findAll(cluster, (node) => node !== cluster && rmTypeOf(node) === 'CLUSTER').some(
      (inner) =>
        findAll(inner, (node) => node !== inner && rmTypeOf(node) === 'CLUSTER').length > 0,
    ),
  );
  assert.ok(hasNestedClusters, 'a CLUSTER has a CLUSTER descendant with a CLUSTER descendant');

  assert.ok(
    elements.some((node) => occurrencesOf(node).upperUnbounded === 'true'),
    'an ELEMENT has upper_unbounded true',
  );
  assert.ok(
    clusters.some((node) => occurrencesOf(node).upperUnbounded === 'true'),
    'a CLUSTER has upper_unbounded true',
  );
  assert.ok(
    elements.filter((node) => occurrencesOf(node).lower === '1').length >= 3,
    'at least three ELEMENT objects have occurrences lower 1',
  );
});

test('ui_test_aufnahme.v1 OPT has quantity, ordinal and local coded text constraints', () => {
  const template = parseOpt(readOpt());

  const quantity = findAll(template, (node) => node.xsiType === 'C_DV_QUANTITY');
  assert.ok(quantity.length >= 1, 'C_DV_QUANTITY is present');
  const units = findAll(template, (node) => node.name === 'list')
    .map((list) => childText(list, 'units'))
    .filter((value) => value !== null);
  assert.ok(units.includes('kg'), 'quantity units include kg');
  assert.ok(units.includes('[lb_av]'), 'quantity units include [lb_av]');

  const ordinal = findAll(template, (node) => node.xsiType === 'C_DV_ORDINAL');
  assert.ok(ordinal.length >= 1, 'C_DV_ORDINAL is present');
  assert.ok(
    ordinal.some((node) => node.children.filter((child) => child.name === 'list').length >= 3),
    'C_DV_ORDINAL has at least three list children',
  );

  const codePhrases = findAll(template, (node) => node.xsiType === 'C_CODE_PHRASE');
  const localCodePhrase = codePhrases.find((node) => {
    const terminology = firstChild(node, 'terminology_id');
    return terminology && childText(terminology, 'value') === 'local';
  });
  assert.ok(localCodePhrase, 'a local C_CODE_PHRASE is present');
  assert.ok(
    localCodePhrase.children.filter((child) => child.name === 'code_list').length >= 3,
    'local C_CODE_PHRASE has at least three code_list entries',
  );
});

test('ui_test_aufnahme.v1 OPT description details use unique languages de and en', () => {
  const template = parseOpt(readOpt());
  const description = firstChild(template, 'description');
  assert.ok(description, 'description is present');
  const details = description.children.filter((child) => child.name === 'details');
  assert.ok(details.length >= 2, 'at least two details blocks');
  const languages = details.map((detail) => {
    const language = firstChild(detail, 'language');
    assert.ok(language, 'details language is present');
    return childText(language, 'code_string');
  });
  assert.strictEqual(new Set(languages).size, languages.length, 'detail languages are unique');
  assert.ok(languages.includes('de'), 'details include de');
  assert.ok(languages.includes('en'), 'details include en');
});
