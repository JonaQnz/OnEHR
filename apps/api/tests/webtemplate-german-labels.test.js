'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');

// German labels/option text should come through automatically for any
// freshly-parsed template - no per-form hand-translation should ever be
// needed again (see webTemplateParser.ts's preferredLabel/preferredOptionText,
// added after "Diagnose (Basis)" had to be manually translated). Uses the
// real test_Diagnosis.v1.1.1 WebTemplate export shared with the openehr-engine
// package's own OPT constraint engine tests.
const webTemplate = require(path.join(__dirname, '..', '..', '..', 'packages', 'openehr-engine', 'tests', 'fixtures', 'test_Diagnosis.v1.1.1.webtemplate.json'));

test('field labels default to German (localizedNames.de), not the template default language', () => {
  const parsed = parseWebTemplate(webTemplate);
  const severity = parsed.fields.find((f) => f.archetypeNodeId === 'at0005' && f.openehrPath.includes('primary'));
  assert.equal(severity.label, 'Schweregrad');
  const name = parsed.fields.find((f) => f.archetypeNodeId === 'at0002' && f.openehrPath.includes('primary'));
  assert.match(name.label, /Diagnose/);
});

test('DV_CODED_TEXT option text defaults to German (localizedLabels.de), not English', () => {
  const parsed = parseWebTemplate(webTemplate);
  function findByPath(node, targetPath) {
    if (node.binding?.path === targetPath) return node;
    for (const child of node.children || []) {
      const found = findByPath(child, targetPath);
      if (found) return found;
    }
    return undefined;
  }
  const severityField = parsed.fields.find((f) => f.archetypeNodeId === 'at0005' && f.openehrPath.includes('primary'));
  const severityNode = findByPath(parsed.layout, severityField.openehrPath);
  assert.deepEqual(severityNode.options.map((o) => o.text), ['Leicht', 'Mäßig', 'Schwer']);
});

test('coded options keep the code system of an external list; local lists stay without one', () => {
  const node = (id, terminology) => ({
    id, name: id, rmType: 'DV_CODED_TEXT', nodeId: 'at0002', min: 0, max: 1,
    aqlPath: `/content[openEHR-EHR-ADMIN_ENTRY.x.v0]/data[at0001]/items[at0002 and name/value='${id}']/value`,
    inputs: [{ suffix: 'code', type: 'CODED_TEXT', terminology, list: [{ value: 'GKV', label: 'Gesetzlich' }] }],
  });
  const parsed = parseWebTemplate({ templateId: 't.v1', tree: { id: 't.v1', name: 't', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.x.v1', aqlPath: '', children: [
    { id: 'entry', name: 'entry', rmType: 'ADMIN_ENTRY', nodeId: 'openEHR-EHR-ADMIN_ENTRY.x.v0', aqlPath: '/content[openEHR-EHR-ADMIN_ENTRY.x.v0]', children: [node('extern', 'http://fhir.de/CodeSystem/identifier-type-de-basis'), node('intern', 'local')] },
  ] } });
  const options = (name) => parsed.fields.find((field) => field.openehrPath.includes(`'${name}'`)).options;
  assert.equal(options('extern')[0].terminology, 'http://fhir.de/CodeSystem/identifier-type-de-basis');
  assert.equal('terminology' in options('intern')[0], false);
});

test('the other languages of the template come along with every field, folder and option', () => {
  const parsed = parseWebTemplate(webTemplate);
  const severity = parsed.fields.find((f) => f.archetypeNodeId === 'at0005' && f.openehrPath.includes('primary'));
  assert.deepEqual(severity.translations, { label: { en: 'Severity' } });
  assert.deepEqual(severity.options.map((option) => option.translations.text.en), ['Mild', 'Moderate', 'Severe']);
  // This entry was only named in English, so that is what both languages show.
  assert.equal(severity.parentName, 'primary diagnosis');
  assert.deepEqual(severity.parentTranslations, { label: { en: 'primary diagnosis' } });
  const all = (node) => [node, ...(node.children || []).flatMap(all)];
  const node = all(parsed.layout).find((entry) => entry.binding?.path === severity.openehrPath);
  assert.deepEqual(node.translations, { label: { en: 'Severity' } });
  assert.deepEqual(node.options, severity.options);
});

test('a template in one language only, regional codes and yes or no', () => {
  const field = (id, more) => ({ id, rmType: 'DV_TEXT', nodeId: 'at0002', min: 0, max: 1, aqlPath: `/content[openEHR-EHR-ADMIN_ENTRY.x.v0]/data[at0001]/items[at0002 and name/value='${id}']/value`, ...more });
  const parsed = parseWebTemplate({ templateId: 't.v1', defaultLanguage: 'en', tree: { id: 't.v1', name: 't', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.x.v1', aqlPath: '', children: [
    { id: 'entry', name: 'Admission', localizedNames: { de: 'Aufnahme' }, rmType: 'ADMIN_ENTRY', nodeId: 'openEHR-EHR-ADMIN_ENTRY.x.v0', aqlPath: '/content[openEHR-EHR-ADMIN_ENTRY.x.v0]', children: [
      field('plain', { name: 'Reason' }), field('regional', { name: 'Reason', localizedNames: { de: 'Grund', 'pt-br': 'Motivo', xx1: 'no language' } }),
      field('fall', { name: 'Fall', rmType: 'DV_BOOLEAN' }),
    ] },
  ] } });
  const [plain, regional, fall] = parsed.fields;
  assert.deepEqual([plain.label, plain.translations], ['Reason', { label: { en: 'Reason' } }]);
  assert.deepEqual([regional.label, regional.translations], ['Grund', { label: { en: 'Reason', pt: 'Motivo' } }]);
  assert.deepEqual([plain.parentName, plain.parentTranslations], ['Aufnahme', { label: { en: 'Admission' } }]);
  assert.deepEqual(fall.options, [
    { value: 'true', text: 'Ja', translations: { text: { en: 'Yes' } } },
    { value: 'false', text: 'Nein', translations: { text: { en: 'No' } } },
  ]);
});
