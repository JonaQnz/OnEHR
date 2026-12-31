'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fieldsInLanguage, formInLanguage, formLanguage, formName, formTexts, getCompositionDefinition, setLanguageSource,
  summarizeRuntimeValues, templateTranslations, translateForm, validateRuntimeValues,
} = require('../dist');

const severity = {
  type: 'input-select', id: 'severity', name: 'T_severity', label: 'Schweregrad', description: 'Wie schwer?', helpText: 'Wie schwer?', required: true,
  translations: { label: { en: 'Severity' }, description: { en: 'How severe?' } },
  binding: { templateAlias: 'T', path: '/severity', rmType: 'DV_CODED_TEXT' },
  options: [
    { value: 'at0047', text: 'Leicht', rmValue: 'Mild', translations: { text: { en: 'Mild' } } },
    { value: 'at0048', text: 'Schwer' },
  ],
};
const form = () => ({
  id: 'f', name: 'Diagnose', version: '1', sourceTemplates: [], bindings: {}, locales: { en: {} },
  settings: { description: 'Eine Diagnose', translations: { name: { en: 'Diagnosis' } } },
  layout: { type: 'form', children: [{ type: 'container', children: [
    { type: 'header', id: 'h', content: 'Angaben', translations: { content: { en: 'Details' } } },
    structuredClone(severity),
    { type: 'input-text', id: 'note', name: 'T_note', label: 'Notiz', placeholder: 'Freitext', validation: { regex: '^a', regexMessage: 'Nur a', translations: { regexMessage: { en: 'Only a' } } } },
  ] }] },
});
const nodes = (value) => value.layout.children[0].children;

test('a form is shown in another language, untranslated texts stay as they are', () => {
  const english = formInLanguage(form(), 'en');
  const [header, select, note] = nodes(english);
  assert.equal(english.name, 'Diagnosis');
  assert.equal(english.settings.description, 'Eine Diagnose');
  assert.equal(header.content, 'Details');
  assert.equal(select.label, 'Severity');
  assert.equal(select.description, 'How severe?');
  assert.equal(select.helpText, 'How severe?', 'the same text in another place changes as well');
  assert.equal(note.label, 'Notiz');
  assert.equal(note.validation.regexMessage, 'Only a');
  assert.equal(note.validation.regex, '^a');
});

test('the text the template prescribes does not depend on the language', () => {
  const [mild, severe] = nodes(formInLanguage(form(), 'en'))[1].options;
  assert.deepEqual([mild.value, mild.text, mild.rmValue ?? mild.text], ['at0047', 'Mild', 'Mild']);
  assert.deepEqual([severe.text, severe.rmValue ?? severe.text], ['Schwer', 'Schwer']);
  // A template written in German: the document keeps the German text.
  const german = form();
  nodes(german)[1].options = [{ value: 'a', text: 'Aktiv', translations: { text: { en: 'Active' } } }];
  const [active] = nodes(formInLanguage(german, 'en'))[1].options;
  assert.deepEqual([active.text, active.rmValue], ['Active', 'Aktiv']);
});

test('there and back gives the same form, and its own language changes nothing', () => {
  const german = form();
  assert.equal(formInLanguage(german, 'de'), german);
  const english = formInLanguage(german, 'en');
  assert.equal(formLanguage(english), 'en');
  assert.equal(formInLanguage(english, 'en'), english);
  const back = formInLanguage(english, 'de');
  assert.deepEqual({ ...back, settings: { ...back.settings, defaultLocale: undefined } }, { ...german, settings: { ...german.settings, defaultLocale: undefined } });
});

test('formTexts lists each text once, translateForm sets and removes translations', () => {
  const texts = formTexts(form());
  assert.deepEqual(texts.map(({ text }) => text), ['Diagnose', 'Eine Diagnose', 'Angaben', 'Schweregrad', 'Wie schwer?', 'Leicht', 'Schwer', 'Notiz', 'Freitext', 'Nur a']);
  const id = (text) => texts.find((entry) => entry.text === text).id;
  assert.equal(texts.find(({ text }) => text === 'Leicht').of, 'Schweregrad');
  const changed = translateForm(form(), 'en', { [id('Notiz')]: ' Note ', [id('Schweregrad')]: '', [id('Eine Diagnose')]: 'A diagnosis' });
  assert.equal(nodes(changed)[2].translations.label.en, 'Note');
  assert.deepEqual(nodes(changed)[1].translations, { description: { en: 'How severe?' } });
  assert.equal(nodes(changed)[1].label, 'Schweregrad');
  assert.deepEqual(changed.settings.translations, { name: { en: 'Diagnosis' }, description: { en: 'A diagnosis' } });
});

test('a label that is only kept in locales is translated too, and is not copied to the node', () => {
  const generated = { ...form(), locales: { en: { "[name='T_a']": { label: 'Größe' } } }, layout: { type: 'form', children: [{ type: 'input-text', name: 'T_a', translations: { label: { en: 'Height' } } }] } };
  assert.equal(formInLanguage(generated, 'en').layout.children[0].label, 'Height');
  assert.equal('label' in translateForm(generated, 'en', {}).layout.children[0], false);
});

test('pages, blocks and renamed fields of a composition', () => {
  const composition = {
    id: 'c', name: 'Aufnahme', version: '1', sourceTemplates: [], bindings: {}, locales: {}, layout: { type: 'form', children: [] },
    extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{
      id: 'p', title: 'Seite 1', translations: { title: { en: 'Page 1' } },
      blocks: [
        { id: 'b', type: 'form', formId: 'f', title: 'Diagnose', translations: { title: { en: 'Diagnosis' } }, fieldLabelOverrides: { note: 'Bemerkung', severity: 'Stärke' }, fieldLabelTranslations: { note: { en: 'Remark' } } },
        { id: 't', type: 'text', content: 'Bitte ausfüllen', translations: { content: { en: 'Please fill in' } } },
      ],
      layout: [{ id: 'l1', element: 'Header', label: 'Kopf', translations: { label: { en: 'Head' } } }, { id: 'l2', element: 'block', blockId: 'b' }, { id: 'l3', element: 'block', blockId: 't' }],
    }] } },
  };
  const page = getCompositionDefinition(formInLanguage(composition, 'en').extensions).pages[0];
  assert.equal(page.title, 'Page 1');
  assert.equal(page.blocks[0].title, 'Diagnosis');
  assert.deepEqual(page.blocks[0].fieldLabelOverrides, { note: 'Remark', severity: 'Stärke' });
  assert.equal(page.blocks[1].content, 'Please fill in');
  assert.equal(page.layout[0].label, 'Head');
  // Reading the definition keeps the translations, so that saving does as well.
  const stored = getCompositionDefinition(composition.extensions);
  assert.deepEqual(stored.pages[0].blocks[0].fieldLabelTranslations, { note: { en: 'Remark' } });
  assert.deepEqual(stored.pages[0].layout[0].translations, { label: { en: 'Head' } });
  assert.deepEqual(stored.pages[0].translations, { title: { en: 'Page 1' } });
});

test('names in lists, messages and summaries follow the reader', () => {
  const stored = { name: 'Diagnose', canonical_json: form() };
  assert.equal(formName(stored, 'en'), 'Diagnosis');
  assert.equal(formName(stored, 'de'), 'Diagnose');
  assert.equal(formName({ name: 'Ohne' }, 'en'), 'Ohne');
  try {
    setLanguageSource(() => 'en');
    assert.match(validateRuntimeValues(form(), {}).issues[0].message, /^Severity/);
    assert.equal(summarizeRuntimeValues(form(), { severity: 'at0047' }), 'Severity: Mild');
  } finally { setLanguageSource(() => 'de'); }
  assert.match(validateRuntimeValues(form(), {}).issues[0].message, /^Schweregrad/);
});

test('fields of a template are offered in the language of the form', () => {
  const field = { label: 'Schweregrad', openehrPath: '/severity', parentName: 'Diagnose', translations: { label: { en: 'Severity' } }, parentTranslations: { label: { en: 'Diagnosis' } }, options: severity.options };
  const [english] = fieldsInLanguage([field], 'en');
  assert.deepEqual([english.label, english.parentName, english.options[0].text], ['Severity', 'Diagnosis', 'Mild']);
  assert.deepEqual(english.translations, { label: { de: 'Schweregrad' } });
  assert.deepEqual(fieldsInLanguage([field], 'de'), [field]);
});

test('translations of the template: sure for its own names, a suggestion for renamed fields', () => {
  const mine = form();
  delete nodes(mine)[1].translations;
  const template = { fields: [{ openehrPath: '/severity', label: 'Schweregrad', translations: { label: { en: 'Severity' } }, options: severity.options }] };
  const id = (value, text) => formTexts(value).find((entry) => entry.text === text).id;
  assert.deepEqual(templateTranslations(mine, template, 'en')[id(mine, 'Schweregrad')], { text: 'Severity', sure: true });
  assert.deepEqual(templateTranslations(mine, template, 'en')[id(mine, 'Leicht')], { text: 'Mild', sure: true });
  nodes(mine)[1].label = 'Schmerzstärke';
  assert.deepEqual(templateTranslations(mine, template, 'en')[id(mine, 'Schmerzstärke')], { text: 'Severity', sure: false });
  // A form written in English gets the German names.
  const english = formInLanguage(form(), 'en');
  assert.deepEqual(templateTranslations(english, template, 'de')[id(english, 'Severity')], { text: 'Schweregrad', sure: true });
});

test('a form made of others needs no layout of its own', () => {
  const form = { name: 'Aufnahme', extensions: {} };
  assert.deepEqual(formTexts(form).map(({ text }) => text), ['Aufnahme']);
  assert.equal('layout' in formInLanguage(form, 'en'), false);
});
