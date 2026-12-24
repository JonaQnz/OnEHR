const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { readOpsFile, readAlphaIdFile, readLoincFile, opsSource, alphaIdSource, loincSource } = require('../dist/index');
const { BfarmClient, OPS_FILES, ALPHA_ID_FILES } = require('../dist/bfarm');
const { opsXml, opsZip, alphaZip, loincZip, zip } = require('./fixtures');

const codes = (content) => Object.fromEntries(content.concepts.map((concept) => [concept.code, concept.display]));

test('OPS: codable are the final categories, with the positions of their list appended', () => {
  const content = readOpsFile(opsZip());
  assert.equal(content.version, '2027');
  assert.deepEqual(codes(content), {
    '5-071.00': 'Partielle Adrenalektomie: Exzision von erkranktem Gewebe: Offen chirurgisch lumbal',
    '5-071.01': 'Partielle Adrenalektomie: Exzision von erkranktem Gewebe: Laparoskopisch',
    // Only the permitted position.
    '5-071.41': 'Partielle Adrenalektomie: Partielle Adrenalektomie: Laparoskopisch',
    // Two-level list: the group itself is not codable.
    '5-380.00': 'Inzision, Embolektomie und Thrombektomie von Blutgefäßen: Arterien Kopf, extrakraniell, und Hals: A. carotis n.n.bez.',
    // The long text already names the code above.
    '9-693.15': 'Einzelbetreuung bei Kindern: Mehr als 18 Stunden pro Tag',
  });
  assert.match(content.copyright, /BfArM/);
});

test('OPS: reads the unpacked XML, marks a preliminary edition and refuses other classifications', () => {
  assert.equal(readOpsFile(Buffer.from(opsXml())).concepts.length, 5);
  const preliminary = readOpsFile(opsZip({ preliminary: 'true' }));
  assert.equal(preliminary.version, '2027-vorab');
  assert.match(preliminary.notes[0], /Vorabfassung/);
  assert.throws(() => readOpsFile(opsZip({ name: 'ICD-10' })), /nicht der OPS, sondern „ICD-10“/);
  assert.throws(() => readOpsFile(zip({ 'liesmich.txt': 'x' })), /keine ClaML-Datei/);
  assert.throws(() => readOpsFile(Buffer.from('Hallo')), /weder eine ZIP- noch eine XML-Datei/);
  assert.throws(() => readOpsFile(opsZip({ more: '<Class code="5-999" kind="category"><Meta name="ZusatzK" value="N"/><ModifiedBy all="true" code="ST9999"/><Rubric kind="preferred"><Label>X</Label></Rubric></Class>' })), /Liste ST9999/);
});

test('Alpha-ID-SE: every entry with its ICD codes; outdated ones stay readable but inactive', () => {
  const content = readAlphaIdFile(alphaZip());
  assert.equal(content.version, '2026');
  assert.deepEqual(content.concepts, [
    { code: 'I109254', display: '200 bis 499 T-Helferzellen pro Mikroliter Blut bei HIV-Krankheit (U61.2!)', active: true },
    { code: 'I97691', display: 'Acinetobacter als Erreger (B96.5!)', active: true },
    { code: 'I125678', display: 'Morbus Fabry (E75.2, ORPHA:324)', active: true },
    { code: 'I1001', display: 'Alte Cholera-Bezeichnung (A00.0)', active: false },
  ]);
  assert.match(content.notes.join(' '), /1 ältere Einträge.*1 Einträge tragen eine Orpha-Kennnummer/);
});

test('Alpha-ID-SE: refuses the bare text file and broken lines', () => {
  assert.throws(() => readAlphaIdFile(Buffer.from('1|I1|A00.0|||||Cholera')), /ZIP-Datei des BfArM/);
  assert.throws(() => readAlphaIdFile(alphaZip({ lines: ['1|I1|A00.0|Cholera'] })), /4 statt 8 Felder/);
  assert.throws(() => readAlphaIdFile(alphaZip({ lines: ['1|I1|A00.0|||||Cholera', '1|I1|A00.1|||||Cholera'] })), /mehrfach/);
  assert.throws(() => readAlphaIdFile(zip({ 'readme.pdf': 'x' })), /keine Alpha-ID-SE/);
});

test('LOINC: German text where the variant has one, deprecated codes inactive, version from the table', () => {
  const content = readLoincFile(loincZip());
  assert.equal(content.version, '2.81');
  assert.deepEqual(content.concepts, [
    { code: '2345-7', display: 'Glukose [Masse/Volumen] in Serum oder Plasma', active: true },
    { code: '718-7', display: 'Hemoglobin [Mass/volume] in Blood', active: true },
    { code: '1234-1', display: 'Old test, "quoted"\nwith a line break', active: false },
  ]);
  assert.match(content.copyright, /Regenstrief/);
  assert.match(readLoincFile(loincZip({ german: false })).notes[0], /keine deutsche Sprachvariante/);
  assert.throws(() => readLoincFile(zip({ 'Readme.txt': 'x' })), /Loinc\.csv/);
});

test('LOINC is upload only; OPS and Alpha-ID-SE come from the BfArM download page', async (t) => {
  const loinc = loincSource();
  assert.equal(loinc.uploadOnly, true);
  assert.deepEqual(await loinc.listVersions(), []);
  await assert.rejects(loinc.download('2.81'), /loinc\.org/);

  const page = `<a href="/SharedDocs/Downloads/DE/Kodiersysteme/klassifikationen/ops/version2027/ops2027syst_claml_zip.html?nn=1">OPS 2027 Systematik ClaML / XML ZIP, 22,1 MB Stand: 16.10.2026</a>
<a href="/SharedDocs/Downloads/DE/Kodiersysteme/klassifikationen/ops/version2026/ops2026syst-claml_zip.html?nn=1">OPS 2026 ClaML</a>
<a href="/SharedDocs/Downloads/DE/Kodiersysteme/klassifikationen/ops/version2027/ops2027syst_pdf_zip.html?nn=1">OPS 2027 PDF</a>
<a href="/SharedDocs/Downloads/DE/Kodiersysteme/klassifikationen/alpha-id/version2026/alphaidse2026_zip.html?nn=1">Alpha-ID-SE 2026 ZIP, 1,2 MB</a>`;
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async () => new Response(page, { status: 200 });
  const ops = await new BfarmClient(OPS_FILES).offers();
  assert.deepEqual(ops.map((offer) => [offer.version, offer.detail]), [['2027', '22,1 MB, Stand 16.10.2026'], ['2026', undefined]]);
  assert.deepEqual((await new BfarmClient(ALPHA_ID_FILES).offers()).map((offer) => offer.version), ['2026']);
  assert.equal(opsSource().namespace, 'http://fhir.de/CodeSystem/bfarm/ops');
  assert.equal(alphaIdSource().bindingId, 'http://fhir.de/ValueSet/bfarm/alpha-id');
});

test('the plugin offers all three catalogues', () => {
  const plugin = require('../dist/index').default;
  const sources = [];
  plugin.activate({ registerTerminologySource: (source) => sources.push(source.id) });
  assert.deepEqual(sources, ['ops', 'alpha-id-se', 'loinc']);
});

// With the real files from BfArM: OPS_FILE=… ALPHA_ID_FILE=… npm test
test('reads the real BfArM files', { skip: !process.env.OPS_FILE && !process.env.ALPHA_ID_FILE }, () => {
  if (process.env.OPS_FILE) {
    const ops = readOpsFile(fs.readFileSync(process.env.OPS_FILE));
    assert.ok(ops.concepts.length > 30000, `${ops.concepts.length} OPS-Codes`);
    assert.equal(codes(ops)['5-470.11'], 'Appendektomie: Laparoskopisch: Absetzung durch Klammern (Stapler)');
  }
  if (process.env.ALPHA_ID_FILE) {
    const alpha = readAlphaIdFile(fs.readFileSync(process.env.ALPHA_ID_FILE));
    assert.ok(alpha.concepts.length > 80000);
    assert.equal(codes(alpha).I97691, 'Acinetobacter als Erreger (B96.5!)');
  }
});
