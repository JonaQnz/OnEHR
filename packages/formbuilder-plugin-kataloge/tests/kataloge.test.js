const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { readOpsFile, readAlphaIdFile, readLoincFile, readIcfFile, readIcdOFile, readAtcFile, opsSource, alphaIdSource, loincSource, atcSource } = require('../dist/index');
const { BfarmClient, OPS_FILES, ALPHA_ID_FILES, ICF_FILES, ICDO_FILES, BFARM_FILES } = require('../dist/bfarm');
const { WidoClient } = require('../dist/atc');
const { opsXml, opsZip, alphaZip, loincZip, zip, icfXml, icdOXml, atcXlsx, atcZip, ATC_ROWS } = require('./fixtures');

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

test('ICF: categories from the second level down, no chapters, blocks or qualifiers', () => {
  const content = readIcfFile(zip({ 'Klassifikationsdateien/icf2005syst_claml.xml': icfXml() }));
  assert.equal(content.version, '2005');
  assert.deepEqual(codes(content), { b280: 'Schmerz', b2801: 'Schmerz an einer Stelle', b28013: 'Schmerz im Rücken' });
  assert.match(content.copyright, /© Weltgesundheitsorganisation/);
  assert.match(content.notes[0], /Beurteilungsmerkmale/);
  assert.throws(() => readIcfFile(Buffer.from(icdOXml())), /nicht die ICF, sondern „ICD-O-3“/);
});

test('ICD-O-3: both axes, morphology in its official notation, outdated names marked', () => {
  const content = readIcdOFile(zip({ 'Klassifikationsdateien/icdo3.xml': icdOXml() }));
  assert.equal(content.version, '2019');
  assert.deepEqual(codes(content), {
    'C50.4': 'Quadrant oben außen',
    '8500/3': 'Duktales Karzinom (C50.-) (Exkl.: in situ (8500/2))',
    '8245/3': 'Alter Name [obs.]',
  });
  assert.match(content.notes[0], /1 Codes zur Topographie.*2 zur Morphologie/);
  assert.throws(() => readIcdOFile(Buffer.from(icfXml())), /nicht die ICD-O-3, sondern „ICF“/);
  assert.throws(() => readIcdOFile(Buffer.from(icdOXml({ long: 'ICD-O-3' }))), /Versionsjahr/);
  assert.throws(() => readIcdOFile(Buffer.from(icdOXml({ more: '<Class code="X1" kind="category"><Rubric kind="preferred"><Label>X</Label></Rubric></Class>' }))), /„X1“ ist kein ICD-O-3-Code/);
});

test('ATC: groups and substances from the official workbook, in the ZIP or on its own', () => {
  const content = readAtcFile(atcZip());
  assert.equal(content.version, '2027');
  assert.deepEqual(codes(content), {
    A: 'GRUPPE A', A01: 'Untergruppe', A01A: 'Untergruppe', A01AA: 'Untergruppe',
    A01AA01: 'Wirkstoff eins & zwei, Kombinationen', A01AA51: 'Pflanzliches',
  });
  assert.match(content.notes[0], /2 Wirkstoffe und 4 Gruppen/);
  assert.match(content.copyright, /Genehmigung des AOK-Bundesverbandes/);
  assert.equal(readAtcFile(atcXlsx()).concepts.length, 6);
});

test('ATC: says what is wrong with another file', () => {
  assert.throws(() => readAtcFile(Buffer.from('Hallo')), /weder eine ZIP- noch eine Excel-Datei/);
  assert.throws(() => readAtcFile(zip({ 'x.pdf': 'x' })), /keine Excel-Datei/);
  assert.throws(() => readAtcFile(zip({ 'x.xlsx': 'x' })), /beschädigt/);
  assert.throws(() => readAtcFile(atcZip({ sheet: 'Tabelle1' })), /nicht die amtliche ATC-Klassifikation/);
  assert.throws(() => readAtcFile(atcZip({ rows: ATC_ROWS.slice(1) })), /fehlen die Spalten/);
  assert.throws(() => readAtcFile(atcZip({ rows: [...ATC_ROWS, ['A01AA01', 'Doppelt', '']] })), /mehrfach/);
  assert.throws(() => readAtcFile(atcZip({ rows: [...ATC_ROWS, ['Summe', 'x', '']] })), /„Summe“ ist kein ATC-Code/);
});

const mockFetch = (t, answer) => {
  const calls = []; const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async (url, init) => { calls.push({ url: String(url), method: init.method, cookie: init.headers.Cookie, body: init.body && String(init.body) }); return answer(String(url), init); };
  return calls;
};
const redirect = (location) => new Response(null, { status: 302, headers: { location } });

test('BfArM: the file server gets a plain request, without the form and without cookies', async (t) => {
  const page = '/SharedDocs/Downloads/DE/Kodiersysteme/klassifikationen/icf/icf2005syst-claml_zip.html?nn=1';
  const file = zip({ 'icf.xml': icfXml() });
  const target = `${BFARM_FILES}downloads/icf2005syst-claml.zip`;
  const calls = mockFetch(t, (url, { method }) => {
    if (url.startsWith(BFARM_FILES)) return new Response(file);
    if (method === 'POST') return redirect(target);
    if (url.includes('icf2005syst')) return new Response('<form name="downloadConfirm" action="/confirm"><input name="ok" value="1"></form>', { headers: { 'set-cookie': 'session=abc; Path=/' } });
    return new Response(`<a href="${page}">ICF 2005 ClaML ZIP, 5,8 MB</a><a href="/x/icdo3rev2-2019syst-claml-20210129_zip.html">ICD-O-3 ZIP, 1,9 MB</a>`);
  });
  assert.deepEqual(await new BfarmClient(ICF_FILES).download('2005'), file);
  assert.deepEqual(calls.slice(-2), [
    { url: 'https://www.bfarm.de/confirm', method: 'POST', cookie: 'session=abc', body: 'ok=1' },
    { url: target, method: 'GET', cookie: undefined, body: undefined },
  ]);
  assert.deepEqual((await new BfarmClient(ICDO_FILES).offers()).map((offer) => offer.version), ['2019']);
});

test('BfArM: any other address is refused', async (t) => {
  for (const target of ['https://example.org/x.zip', 'https://multimedia.gsb.bund.de/Andere/x.zip', 'http://www.bfarm.de/x.zip', 'https://multimedia.gsb.bund.de.example.org/BfArM/x.zip']) {
    mockFetch(t, (url) => (url.includes('_node.html') ? new Response('<a href="/icf2005syst-claml_zip.html">ICF</a>') : redirect(target)));
    await assert.rejects(new BfarmClient(ICF_FILES).download('2005'), /fremde Adresse/, target);
  }
});

test('ATC: finds the yearly files on the WIdO page and checks what it got', async (t) => {
  const page = '<a href="/fileadmin/ATC-2027/wido_arz_amtl.ATC-Index2027_12_2026.zip">Die aktuelle amtliche ATC-Klassifikation mit Tagesdosen 2027 (ZIP, 4,8 MB)</a>'
    + '<a href="/fileadmin/ATC-2026/wido_arz_amtl_atc-index_2026.zip">Amtliche ATC-Klassifikation 2026 (ZIP, 5 MB)</a><a href="/fileadmin/GKV-2026.zip">ATC des GKV-Arzneimittelindex 2026</a><a href="/x.pdf">Amtliche Fassung 2025</a>';
  mockFetch(t, (url) => new Response(url.endsWith('.zip') ? atcZip() : page));
  const source = atcSource(new WidoClient());
  assert.deepEqual(await source.listVersions(), [{ version: '2027', label: '2027', detail: '4,8 MB' }, { version: '2026', label: '2026', detail: '5 MB' }]);
  assert.equal((await source.download('2027')).concepts.length, 6);
  await assert.rejects(source.download('2026'), /Geliefert wurde die Version 2027 statt 2026/);
  await assert.rejects(source.download('2020'), /nicht mehr an/);
});

test('the plugin offers all six catalogues, each under its own address', () => {
  const plugin = require('../dist/index').default;
  const sources = [];
  plugin.activate({ registerTerminologySource: (source) => sources.push(source) });
  assert.deepEqual(sources.map((source) => source.id), ['ops', 'atc', 'icf', 'icd-o-3', 'alpha-id-se', 'loinc']);
  assert.equal(new Set(sources.map((source) => source.namespace)).size, 6);
  assert.equal(new Set(sources.map((source) => source.bindingId)).size, 6);
  assert.equal(plugin.manifest.version, require('../package.json').version);
});

// With the real files: OPS_FILE=… ALPHA_ID_FILE=… ICF_FILE=… ICDO_FILE=… ATC_FILE=… npm test
const real = ['OPS_FILE', 'ALPHA_ID_FILE', 'ICF_FILE', 'ICDO_FILE', 'ATC_FILE'].filter((name) => process.env[name]);
test('reads the real files', { skip: !real.length }, () => {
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
  if (process.env.ICF_FILE) {
    const icf = readIcfFile(fs.readFileSync(process.env.ICF_FILE));
    assert.equal(icf.concepts.length, 1424);
    assert.equal(codes(icf).d450, 'Gehen');
  }
  if (process.env.ICDO_FILE) {
    const icdO = readIcdOFile(fs.readFileSync(process.env.ICDO_FILE));
    assert.equal(icdO.concepts.length, 1475);
    assert.equal(codes(icdO)['8500/3'], 'Invasives duktales Karzinom o.n.A. (C50.-)');
  }
  if (process.env.ATC_FILE) {
    const atc = readAtcFile(fs.readFileSync(process.env.ATC_FILE));
    assert.ok(atc.concepts.length > 8000, `${atc.concepts.length} ATC-Codes`);
    assert.equal(codes(atc).N02BE01, 'Paracetamol');
  }
});
