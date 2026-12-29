'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XMLValidator } = require('fast-xml-parser');

const ROOT = path.join(__dirname, '..', '..');
const OPT_PATH = path.join(
  ROOT,
  'tests',
  'fixtures',
  'ui-test-templates',
  'ui_test_vital_signs_icu.v1.opt.xml',
);

function readOpt() {
  return fs.readFileSync(OPT_PATH, 'utf8');
}

test('ui_test_vital_signs_icu.v1 OPT is well-formed XML', () => {
  assert.strictEqual(XMLValidator.validate(readOpt()), true);
});

test('ui_test_vital_signs_icu.v1 OPT has template_id ui_test_vital_signs_icu.v1', () => {
  const xml = readOpt();
  const match = xml.match(/<template_id>\s*<value>([^<]+)<\/value>\s*<\/template_id>/);
  assert.ok(match, 'template_id/value is present');
  assert.strictEqual(match[1], 'ui_test_vital_signs_icu.v1');
});

test('ui_test_vital_signs_icu.v1 OPT contains COMPOSITION, OBSERVATION and DV_QUANTITY', () => {
  const xml = readOpt();
  for (const rmType of ['COMPOSITION', 'OBSERVATION', 'DV_QUANTITY']) {
    assert.match(xml, new RegExp(`<rm_type_name>${rmType}</rm_type_name>`), `rm_type_name ${rmType}`);
  }
});

test('ui_test_vital_signs_icu.v1 OPT includes Cel and [degF] units', () => {
  const xml = readOpt();
  assert.match(xml, /<units>Cel<\/units>/);
  assert.match(xml, /<units>\[degF\]<\/units>/);
});

test('ui_test_vital_signs_icu.v1 OPT archetype ids follow openEHR archetype id format', () => {
  const xml = readOpt();
  const archetypeIds = [
    ...xml.matchAll(/<archetype_id>\s*<value>([^<]+)<\/value>\s*<\/archetype_id>/g),
  ].map((match) => match[1]);

  assert.ok(archetypeIds.length > 0, 'at least one archetype_id is present');
  for (const id of archetypeIds) {
    assert.match(id, /^openEHR-EHR-[A-Z_]+\.[a-z0-9_]+(-[a-z0-9_]+)?\.v\d+$/);
  }
});
