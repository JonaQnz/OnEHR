const assert = require('node:assert/strict');
const test = require('node:test');
const { PDFDocument } = require('pdf-lib');
const { documentSections, printable, renderPdf } = require('../dist/index');
const { pdfInput } = require('../dist/index');
const plugin = require('../dist/index').default;

const form = {
  name: 'Entlassbericht', version: '3',
  layout: {
    type: 'form', children: [
      { type: 'input-text', id: 'empfaenger', label: 'Empfänger', name: 'empfaenger' },
      { type: 'container', id: 'befund', label: 'Befund', children: [
        { type: 'row', children: [
          { type: 'input-select', id: 'schwere', label: 'Schweregrad', options: [{ value: 'at1', text: 'Leicht' }, { value: 'at2', text: 'Schwer' }] },
          { type: 'input-quantity', id: 'gewicht', label: 'Gewicht' },
        ] },
        { type: 'input-date', id: 'datum', label: 'Aufnahmedatum' },
        { type: 'input-boolean', id: 'raucher', label: 'Raucher' },
        { type: 'input-text', id: 'leer', label: 'Bemerkung' },
        { type: 'input-text', id: 'intern', label: 'Intern', alwaysHidden: true },
        { type: 'header', id: 'h1', label: 'Nur Überschrift' },
      ] },
      { type: 'container', id: 'diagnosen', label: 'Diagnosen', repeatable: true, children: [
        { type: 'input-text', id: 'diagnose', label: 'Diagnose' },
        { type: 'input-text', id: 'icd', label: 'ICD-10-GM' },
      ] },
      { type: 'input-textarea', id: 'verlauf', label: 'Verlauf' },
    ],
  },
};
const values = {
  empfaenger: 'Dr. med. Anna Beispiel\nHauptstraße 1\n10115 Berlin',
  schwere: 'at2', gewicht: { magnitude: 72.5, unit: 'kg' }, datum: '2026-12-01', raucher: false, intern: 'geheim',
  diagnosen: [{ diagnose: 'Pneumonie', icd: { code: 'J18.9', display: 'Pneumonie, nicht näher bezeichnet' } }, { diagnose: 'Diabetes mellitus Typ 2' }],
  verlauf: 'Unter Antibiose rasche Besserung.\nEntlassung in gutem Allgemeinzustand.',
};
const context = { form, data: values, metadata: { status: 'submitted', patient: { firstName: 'Max', lastName: 'Mustermann', birthDate: '1960-04-03', gender: 'male', identifier: 'P-1' } } };
const settings = { letterhead: { organisation: 'Klinikum Musterstadt', department: 'Innere Medizin', address: 'Klinikstraße 5\n12345 Musterstadt', contact: 'Tel. 0123 456' }, signature: { name: 'Dr. med. Erika Muster', role: 'Oberärztin', place: 'Musterstadt' }, footer: 'Vertraulich' };

test('lists filled-in fields by section, readable, repeated groups numbered', () => {
  assert.deepEqual(documentSections(form, values), [
    { lines: [{ label: 'Empfänger', value: values.empfaenger, long: true }, { label: 'Verlauf', value: values.verlauf, long: true }] },
    { title: 'Befund', lines: [
      { label: 'Schweregrad', value: 'Schwer', long: false }, { label: 'Gewicht', value: '72,5 kg', long: false },
      { label: 'Aufnahmedatum', value: '01.12.2026', long: false }, { label: 'Raucher', value: 'Nein', long: false },
    ] },
    { title: 'Diagnosen', lines: [], entries: [
      { title: '1.', lines: [{ label: 'Diagnose', value: 'Pneumonie', long: false }, { label: 'ICD-10-GM', value: 'Pneumonie, nicht näher bezeichnet (J18.9)', long: false }] },
      { title: '2.', lines: [{ label: 'Diagnose', value: 'Diabetes mellitus Typ 2', long: false }] },
    ] },
  ]);
  const withEmpty = documentSections(form, values, { includeEmpty: true });
  assert.ok(withEmpty[1].lines.some((line) => line.label === 'Bemerkung' && line.value === ''));
  assert.ok(!JSON.stringify(withEmpty).includes('geheim'), 'hidden fields are never printed');
});

test('a letter takes the recipient from the form and names the patient', () => {
  const input = pdfInput('letter', context, settings, new Date('2026-12-24T10:00:00Z'));
  assert.equal(input.recipient, values.empfaenger);
  assert.equal(input.title, 'Arztbrief: Entlassbericht');
  assert.deepEqual(input.patient, { name: 'Max Mustermann', birthDate: '03.04.1960', gender: 'männlich', identifier: 'P-1' });
  assert.equal(input.draft, false);
  assert.ok(!input.sections[0].lines.some((line) => line.label === 'Empfänger'), 'the recipient is not repeated in the text');
  assert.equal(pdfInput('form', { ...context, metadata: { ...context.metadata, status: 'in_progress' } }, settings).draft, true);
});

test('renders the form and the letter as A4 PDFs, long ones over several pages', async () => {
  for (const kind of ['form', 'letter']) {
    const bytes = await renderPdf(pdfInput(kind, context, settings));
    assert.equal(Buffer.from(bytes).subarray(0, 5).toString(), '%PDF-');
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
    assert.deepEqual(pdf.getPage(0).getSize(), { width: 595.28, height: 841.89 });
    assert.equal(pdf.getTitle(), kind === 'letter' ? 'Arztbrief: Entlassbericht' : 'Entlassbericht');
  }
  const long = { name: 'Lang', layout: { type: 'form', children: Array.from({ length: 150 }, (_, i) => ({ type: 'input-text', id: `f${i}`, label: `Feld ${i}` })) } };
  const longValues = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}`, 'Ein Wert, der ein wenig länger ist als nötig, damit umbrochen wird. '.repeat(i % 3 + 1)]));
  const pdf = await PDFDocument.load(await renderPdf(pdfInput('form', { form: long, data: longValues, metadata: {} }, {})));
  assert.ok(pdf.getPageCount() >= 4, `${pdf.getPageCount()} Seiten`);
});

test('characters the standard fonts lack are replaced instead of breaking the PDF', async () => {
  assert.equal(printable('SpO₂ ≥ 94 % → gut 😀 äöüß €'), 'SpO2 >= 94 % -> gut ? äöüß €');
  await renderPdf(pdfInput('form', { form, data: { ...values, verlauf: 'Werte ≥ 5 → 😀 ⚠ 中文' }, metadata: {} }, settings));
});

test('offers both buttons, also after sending, and hands back the PDF', async () => {
  const contributions = []; const actions = new Map();
  plugin.activate({
    getSettings: () => settings,
    registerSettingsPanel: (item) => contributions.push({ ...item, extensionPoint: 'settings' }),
    registerRuntimeAction: (item) => contributions.push({ ...item, extensionPoint: 'runtime' }),
    registerAction: (id, handler) => actions.set(id, handler),
    registerView: () => {},
  });
  assert.deepEqual(contributions.filter((item) => item.extensionPoint === 'runtime').map((item) => [item.actionId, item.readsOnly]), [['pdf.form', true], ['pdf.letter', true]]);
  const result = await actions.get('pdf.letter')(context);
  assert.match(result.download.fileName, /^Arztbrief-Entlassbericht_\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.equal(result.download.mediaType, 'application/pdf');
  assert.ok(result.download.base64.startsWith('JVBERi0'));
  assert.equal(result.data, undefined, 'never touches the form values');
  await assert.rejects(actions.get('pdf.form')({ form: {}, data: {} }), /Formular fehlt/);
});

test('activates in the real registry', async () => {
  const { PluginRegistry } = require('plugin-api');
  const registry = new PluginRegistry(console, undefined, () => ({}));
  await registry.register(plugin);
  const result = await registry.runAction('pdf', 'pdf.form', context);
  assert.ok(result.download.base64.length > 1000);
  const { view } = await registry.runAction('pdf', 'pdf.preview', { form: {} });
  assert.equal(view.blocks[0].tone, 'warning', 'an empty letterhead is pointed out');
  for (const id of ['pdf.sample-letter', 'pdf.sample-form']) assert.ok((await registry.runAction('pdf', id, { form: {} })).download.base64.startsWith('JVBERi0'), id);
  registry.unregister('pdf');
});

test('names with letters the standard fonts lack stay readable, and what is missing is said', async () => {
  const { printable, undrawable } = require('../dist/pdf');
  assert.equal(printable('Şahin, Łukasz Đorđević, Dvořák, Müller-Lüdenscheidt'), 'Sahin, Lukasz Dordevic, Dvorák, Müller-Lüdenscheidt');
  assert.equal(printable('Mu\u0308ller'), 'Müller', 'decomposed input');
  assert.equal(printable('SpO₂ ≥ 94 %, β-Blocker, 5 μg'), 'SpO2 >= 94 %, beta-Blocker, 5 µg');
  assert.equal(printable('Иван'), '????');
  assert.deepEqual(undrawable('Şahin Иван\n'), ['И', 'в', 'а', 'н']);
});
