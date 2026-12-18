'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XMLParser, XMLValidator } = require('fast-xml-parser');

const { checkOptStructure } = require('./opt-structure');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE_PATH = path.join(
  ROOT,
  'tests',
  'fixtures',
  'ui-test-templates',
  'ui_test_verlauf.v1.opt.xml',
);

test('ui_test_verlauf.v1 OPT is well-formed and follows OPT 1.4 structure', () => {
  const xml = fs.readFileSync(FIXTURE_PATH, 'utf8');

  assert.strictEqual(XMLValidator.validate(xml), true);
  assert.deepStrictEqual(checkOptStructure(xml), []);

  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const parsed = parser.parse(xml);
  const template = parsed.template;

  assert.strictEqual(template.template_id.value, 'ui_test_verlauf.v1');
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
});
