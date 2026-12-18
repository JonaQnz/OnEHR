'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XMLParser, XMLValidator } = require('fast-xml-parser');

const { checkOptStructure, parseOpt, findAll } = require('./opt-structure');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE_PATH = path.join(
  ROOT,
  'tests',
  'fixtures',
  'ui-test-templates',
  'ui_test_verlauf.v2.opt.xml',
);

test('ui_test_verlauf.v2 OPT is well-formed and follows OPT 1.4 structure', () => {
  const xml = fs.readFileSync(FIXTURE_PATH, 'utf8');

  assert.strictEqual(XMLValidator.validate(xml), true);
  assert.deepStrictEqual(checkOptStructure(xml), []);

  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const parsed = parser.parse(xml);
  const template = parsed.template;

  assert.strictEqual(template.template_id.value, 'ui_test_verlauf.v2');
  assert.strictEqual(
    template.definition.archetype_id.value,
    'openEHR-EHR-COMPOSITION.progress_note.v1',
  );

  const sectionMatches = xml.match(/<rm_type_name>SECTION<\/rm_type_name>/g) || [];
  assert.ok(
    sectionMatches.length >= 6,
    `expected at least 6 SECTIONs, got ${sectionMatches.length}`,
  );

  for (const name of [
    'Subjektiv',
    'Objektiv',
    'Beurteilung',
    'Plan',
    'Pflege',
    'Medikation',
  ]) {
    assert.ok(xml.includes(`<list>${name}</list>`), `section name ${name} constrained`);
  }

  const parsedTemplate = parseOpt(xml);
  const childText = (node, name) => {
    const child = node.children.find((candidate) => candidate.name === name);
    return child ? child.text.trim() : '';
  };
  const elements = findAll(
    parsedTemplate,
    (node) => childText(node, 'rm_type_name') === 'ELEMENT',
  );
  const optionalElements = elements.filter(
    (element) => {
      const occurrences = element.children.find((child) => child.name === 'occurrences');
      if (!occurrences) return false;
      return (
        childText(occurrences, 'lower') === '0' && childText(occurrences, 'upper') === '1'
      );
    },
  );
  assert.ok(
    optionalElements.length >= 3,
    `expected at least 3 optional ELEMENTs, got ${optionalElements.length}`,
  );
  const optionalDvText = optionalElements.filter((element) =>
    findAll(element, (node) => node.name === 'rm_type_name' && node.text.trim() === 'DV_TEXT').length > 0,
  );
  assert.ok(
    optionalDvText.length >= 1,
    'expected at least one optional ELEMENT with a DV_TEXT value',
  );
});
