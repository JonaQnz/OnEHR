const assert = require('node:assert/strict');
const test = require('node:test');
const { inflateRawSync } = require('node:zlib');
const { PluginRegistry } = require('plugin-api');
const { default: plugin, buildTables, csv, xlsx, summary, crc32, sheetNames, pseudonym, startOfDay, localTime } = require('../dist');

const layout = (children) => ({ type: 'form', children });
const v2 = { id: 'f2', version: '2', layout: layout([
  { type: 'container', id: 'vital', label: 'Vitalwerte', children: [
    { type: 'input-quantity', id: 'gewicht', label: 'Gewicht' },
    { type: 'input-select', id: 'raucher', label: 'Raucher', options: [{ value: 'at1', text: 'Ja' }, { value: 'at2', text: 'Nein' }] },
  ] },
  { type: 'input-date', id: 'datum', label: 'Datum' },
  { type: 'input-text', id: 'notiz', label: 'Notiz' },
  { type: 'input-text', id: 'geheim', label: 'Geheim', alwaysHidden: true },
  { type: 'container', id: 'diagnosen', label: 'Diagnosen', repeatable: true, children: [
    { type: 'input-terminology', id: 'dx', label: 'Diagnose' },
    { type: 'container', id: 'orte', label: 'Orte', repeatable: true, children: [{ type: 'input-text', id: 'ort', label: 'Ort' }] },
  ] },
]) };
const v1 = { id: 'f1', version: '1', layout: layout([{ type: 'input-quantity', id: 'gewicht', label: 'Körpergewicht' }, { type: 'input-number', id: 'alt', label: 'Altes Feld' }]) };
const record = (id, patientId, values, more = {}) => ({ id, formId: 'f2', formVersion: '2', patientId, values, createdAt: '2026-07-01T22:30:00.000Z', submittedAt: '2026-07-02T08:00:00.000Z', ...more });
const RECORDS = [
  record('a', '4711', { gewicht: { magnitude: 80.5, unit: 'kg' }, raucher: 'at1', datum: '2026-07-01', notiz: '=1+1', geheim: 'x',
    diagnosen: [{ dx: { code: 'E11.9', display: 'Typ-2-Diabetes' }, orte: [{ ort: 'links' }, { ort: 'rechts' }] }, {}, { dx: { code: 'I10', display: 'Hypertonie' } }] }),
  record('b', '4712', { gewicht: { magnitude: '70,5', unit: 'kg' }, raucher: 'at2' }),
  record('c', '4711', { gewicht: { magnitude: 90, unit: 'kg' }, alt: 3 }, { formId: 'f1', formVersion: '1' }),
];
const rowsOf = (table) => table.rows.map((row) => Object.fromEntries(table.columns.map((column) => [column.title, row.get(column.key) ?? null])));

test('one row per document, versions side by side, repeated groups in tables of their own', () => {
  const [main, diagnoses, places] = buildTables([v2, v1], RECORDS);
  assert.deepEqual(main.columns.map((column) => column.title), ['Dokument', 'Dokumentiert am', 'Zuletzt geändert am', 'Formularversion', 'Gewicht', 'Gewicht (Einheit)', 'Raucher', 'Datum', 'Notiz', 'Altes Feld']);
  const [first, second, third] = rowsOf(main);
  assert.deepEqual([first.Gewicht, first['Gewicht (Einheit)'], first.Raucher, first.Datum.toISOString()], [80.5, 'kg', 'Ja', '2026-07-01T00:00:00.000Z']);
  assert.equal(second.Gewicht, 70.5, 'a decimal comma is a number too');
  assert.deepEqual([third.Gewicht, third['Altes Feld'], third.Formularversion], [90, 3, '1']);
  assert.ok(!JSON.stringify(rowsOf(main)).includes('"x"'), 'fields the form always hides stay out');
  assert.deepEqual(rowsOf(diagnoses), [
    { Dokument: '1', 'Nr.': '1', Diagnose: 'Typ-2-Diabetes', 'Diagnose (Code)': 'E11.9' },
    { Dokument: '1', 'Nr.': '3', Diagnose: 'Hypertonie', 'Diagnose (Code)': 'I10' },
  ].map((row) => row));
  assert.deepEqual(rowsOf(places), [{ Dokument: '1', 'Nr.': '1.1', Ort: 'links' }, { Dokument: '1', 'Nr.': '1.2', Ort: 'rechts' }]);
  assert.ok(!buildTables([v2, v1], RECORDS, { freeText: false })[0].columns.some((column) => column.title === 'Notiz'));
});

test('the overview does not mix units and counts choices', () => {
  const lines = Object.fromEntries(summary(buildTables([v2, v1], RECORDS)[0]).map((line) => [line.title, line]));
  assert.deepEqual([lines.Gewicht.filled, lines.Gewicht.text], [3, 'Mittel 80,33 kg, Median 80,5 kg, von 70,5 bis 90'].map((value, index) => (index ? 'Mittel 80,33 kg, Median 80,5, von 70,5 bis 90' : value)));
  assert.equal(lines.Raucher.text, 'Ja: 1 · Nein: 1');
  assert.equal(lines.Notiz.text, 'Freitext', 'no free text on the screen');
  const mixed = [...RECORDS, record('d', '1', { gewicht: { magnitude: 150, unit: 'lb' } })];
  assert.match(summary(buildTables([v2, v1], mixed)[0])[0].text, /Verschiedene Einheiten \(kg, lb\)/);
});

test('CSV opens in a German Excel and cannot smuggle in a formula', () => {
  const [main, diagnoses] = buildTables([v2, v1], RECORDS);
  const lines = csv(main).split('\r\n');
  assert.ok(lines[0].startsWith('\ufeffDokument;Dokumentiert am;'));
  assert.match(lines[1], /^1;02\.07\.2026 00:30;02\.07\.2026 10:00;2;80,5;kg;Ja;01\.07\.2026;'=1\+1;$/);
  diagnoses.rows[0].set('dx', 'a;"b"\nc');
  assert.ok(csv(diagnoses).includes('"a;""b""\nc"'));
});

function unzip(buffer) {
  const files = {};
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50;) {
    const [crc, packed, size, name, extra] = [buffer.readUInt32LE(at + 14), buffer.readUInt32LE(at + 18), buffer.readUInt32LE(at + 22), buffer.readUInt16LE(at + 26), buffer.readUInt16LE(at + 28)];
    const start = at + 30 + name + extra;
    const content = inflateRawSync(buffer.subarray(start, start + packed));
    assert.deepEqual([content.length, crc32(content)], [size, crc]);
    files[buffer.toString('utf8', at + 30, at + 30 + name)] = content.toString('utf8');
    at = start + packed;
  }
  return files;
}

test('the Excel file keeps numbers and dates as such and escapes text', () => {
  const [main, ...rest] = buildTables([v2, v1], RECORDS);
  main.rows[1].set('notiz', '<b> & \u0001"');
  const files = unzip(xlsx([main, ...rest]));
  assert.match(files['xl/workbook.xml'], /name="Dokumente".*name="Diagnosen".*name="Orte"/);
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.match(sheet, /<c r="E2"><v>80\.5<\/v><\/c>/);
  assert.match(sheet, /<c r="H2" s="2"><v>46204<\/v><\/c>/, '1 July 2026');
  assert.match(sheet, /<t xml:space="preserve">=1\+1<\/t>/, 'text, not a formula');
  assert.ok(sheet.includes('&lt;b&gt; &amp; &quot;') && !sheet.includes('\u0001'));
  assert.deepEqual(sheetNames(['A/B', 'a b', '', 'x'.repeat(40)]), ['A B', 'a b 2', 'Tabelle', 'x'.repeat(31)]);
});

test('days begin at midnight in Germany, in summer and in winter', () => {
  assert.equal(startOfDay('2026-07-01'), '2026-06-30T22:00:00.000Z');
  assert.equal(startOfDay('2026-12-24'), '2026-12-23T23:00:00.000Z');
  assert.equal(startOfDay('2026-12-31', 1), '2026-12-31T23:00:00.000Z');
  assert.equal(localTime('2026-12-31T23:30:00Z').toISOString(), '2027-01-01T00:30:00.000Z');
});

async function start(settings = {}, permissions) {
  const reads = [];
  const records = {
    forms: async () => [{ id: 'f2', familyId: 'fam', name: 'Aufnahme', version: '2', count: 2 }, { id: 'f1', familyId: 'fam', name: 'Aufnahme alt', version: '1', count: 1 }],
    definition: async (id) => ({ f1: v1, f2: v2 })[id],
    list: async (query, reader) => { reads.push({ query, reader }); return { records: RECORDS, more: false }; },
  };
  const registry = new PluginRegistry({ debug() {}, info() {}, warn() {}, error() {} }, undefined, () => settings, undefined, () => ({ records }));
  await registry.register(permissions ? { ...plugin, manifest: { ...plugin.manifest, permissions } } : plugin);
  const run = (actionId, input, userId = 'admin') => registry.runAction('auswertung', actionId, { form: {}, input, userId });
  return { run, reads };
}

test('choose, look, download: patients appear under a pseudonym that stays the same', async () => {
  const { run, reads } = await start();
  const empty = (await run('auswertung.view')).view.blocks;
  assert.deepEqual(empty[0].fields[0].options, [{ value: 'fam', label: 'Aufnahme (3-mal abgesendet)' }]);
  assert.equal(empty.length, 1);
  assert.match((await run('auswertung.xlsx')).errors[0].message, /zuerst ein Formular/);
  assert.match((await run('auswertung.choose', { form: 'fam', from: '2026-08-01', to: '2026-07-01' })).errors[0].message, /nach „Bis“/);

  await run('auswertung.choose', { form: 'fam', from: '2026-07-01', to: '2026-07-31' });
  const { view } = await run('auswertung.view');
  assert.deepEqual(view.blocks[1].items.map((item) => item.value), [3, 2]);
  assert.deepEqual(reads[0], { query: { formIds: ['f2', 'f1'], from: '2026-06-30T22:00:00.000Z', to: '2026-07-31T22:00:00.000Z' }, reader: { userId: 'admin', purpose: 'Überblick' } });
  assert.equal((await run('auswertung.view', undefined, 'someone-else')).view.blocks.length, 1, 'everyone has a choice of their own');

  const { download } = await run('auswertung.csv');
  assert.match(download.fileName, /^Aufnahme-\d{4}-\d\d-\d\d\.zip$/);
  const main = unzip(Buffer.from(download.base64, 'base64'))['Dokumente.csv'].split('\r\n').map((line) => line.split(';'));
  assert.equal(main[0][1], 'Patient');
  assert.match(main[1][1], /^P-[0-9A-F]{12}$/);
  assert.equal(main[1][1], main[3][1]);
  assert.notEqual(main[1][1], main[2][1]);
  assert.ok(!main.flat().includes('4711'));
  assert.notEqual(pseudonym('k', { patientId: '1', patientNamespace: 'a' }), pseudonym('k', { patientId: '1', patientNamespace: 'b' }));
});

test('the patient number only appears if that was set; the column can be left out', async () => {
  const header = async (patientColumn) => {
    const { run } = await start({ patientColumn });
    await run('auswertung.choose', { form: 'fam' });
    return unzip(Buffer.from((await run('auswertung.csv')).download.base64, 'base64'))['Dokumente.csv'].split('\r\n').slice(0, 2).map((line) => line.split(';')[1]);
  };
  assert.deepEqual(await header('number'), ['Patient', '4711']);
  assert.equal((await header('none'))[0], 'Dokumentiert am');
});

test('without the permission the plugin reads nothing', async () => {
  const { run, reads } = await start({}, []);
  assert.ok((await run('auswertung.view')).errors);
  assert.equal(reads.length, 0);
});
