const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { PluginRegistry } = require('plugin-api');
const { default: plugin, icd10gmSource, readIcd10gm } = require('../dist');
const { BfarmClient } = require('../dist/bfarm');
const { zip, claml, cls, CODES, XSD, DTD } = require('./fixtures');

const NAME = 'Klassifikationsdateien/icd10gm2026syst_claml_20250912.xml';
const found = (content) => Object.fromEntries(content.concepts.map(({ code, display }) => [code, display]));

test('reads the usable codes, extra digits included, from the ZIP file', () => {
  const content = readIcd10gm(zip({ 'Liesmich.txt': 'Hinweise', 'Anhang/anderes.xml': '<anderes/>', [NAME]: claml(), 'Klassifikationsdateien/ClaML.xsd': XSD }));
  assert.deepEqual(found(content), CODES);
  assert.equal(content.version, '2026');
  assert.deepEqual(content.notes, []);
  assert.match(content.copyright, /BfArM/);
});

test('reads the unpacked XML file and an unpacked ZIP entry as well', () => {
  assert.deepEqual(found(readIcd10gm(Buffer.from(`\uFEFF${claml()}`))), CODES);
  assert.match(readIcd10gm(zip({ [NAME]: claml() }, { store: true })).notes[0], /kein lesbares Schema/);
});

test('a code listed on its own wins over the combination', () => {
  const xml = claml({ more: cls('E10.20', 'category', 'Eigener Text', { up: 'E10' }) });
  assert.deepEqual(found(readIcd10gm(Buffer.from(xml))), { ...CODES, 'E10.20': 'Eigener Text' });
});

test('checks the file against the XSD or the DTD next to it', () => {
  const odd = claml({ more: `${cls('U99', 'category', 'Neu')}<Zusatz/>`.replace('kind="category"', 'art="category" kind="category"') });
  for (const schema of [{ 'ClaML.xsd': XSD }, { 'ClaML.dtd': DTD }, { 'ClaML.xsd': '<kaputt', 'ClaML.dtd': DTD }]) {
    assert.deepEqual(readIcd10gm(zip({ [NAME]: claml(), ...schema })).notes, [], Object.keys(schema).join());
    const [note, ...more] = readIcd10gm(zip({ [NAME]: odd, ...schema })).notes;
    assert.match(note, /Unbekannte Angabe „art“ an „Class“; Unbekanntes Element „Zusatz“/);
    assert.deepEqual(more, []);
  }
});

test('a preliminary edition never takes the place of the final one', () => {
  const content = readIcd10gm(Buffer.from(claml({ year: '2027', meta: '<Meta name="preliminary" value="true"/>' })));
  assert.equal(content.version, '2027-vorab');
  assert.match(content.notes[0], /Vorabfassung/);
});

test('refuses files that are something else, damaged or incomplete', () => {
  const whole = zip({ [NAME]: claml() });
  const cases = [
    [Buffer.from('a;b;c'), /weder eine ZIP- noch eine XML-Datei/],
    [Buffer.from('<html></html>'), /keine ClaML-Datei/],
    [zip({ 'kodes.txt': 'x' }), /keine ClaML-Datei/],
    [whole.subarray(0, whole.length - 200), /beschädigt/],
    [Buffer.from(claml().slice(0, -30)), /beschädigt/],
    [Buffer.from(claml({ usage: '<UsageKind mark="*" name="aster"/><UsageKind mark="†" name="dagger"/>' })), /andere Klassifikation/],
    [Buffer.from(claml({ year: '' })), /Versionsjahr/],
    [Buffer.from(claml({ more: cls('A00', 'category', 'Cholera', { up: 'A00-A09' }) })), /A00-A09 von A00 fehlt/],
    [Buffer.from(claml({ more: cls('A00', 'category', 'Cholera', { extra: '<ModifiedBy code="WEG"/>' }) })), /Liste WEG/],
    [Buffer.from(claml({ more: cls('A00', 'category', '') })), /A00 hat keinen Text/],
    [Buffer.from(claml({ more: cls('E10', 'category', 'Doppelt') })), /E10 kommt mehrfach vor/],
  ];
  for (const [file, message] of cases) assert.throws(() => readIcd10gm(file), message);
});

/** The parts of bfarm.de that matter, consent form included. */
async function bfarm(t, { file = zip({ [NAME]: claml(), 'ClaML.xsd': XSD }), mode = 'redirect' } = {}) {
  const posts = [];
  const server = http.createServer(async (req, res) => {
    const html = (body, headers) => { res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', ...headers }); res.end(body); };
    const path = req.url.split('?')[0];
    if (path === '/downloads.html') {
      const link = (name, text) => `<a class="x" href="/SharedDocs/${name}_zip.html?nn=1&amp;dlConfirm=true"><span>${text}</span></a>`;
      return html(link('icd10gm2025syst-claml', 'ICD-10-GM 2025 Systematik ClaML/XML ZIP, 18,3&nbsp;MB, Stand: 13.09.2024') + link('icd10gm2026syst-meta', 'Metadaten')
        + link('icd10gm2026syst-claml', 'ICD-10-GM 2026 Systematik ClaML/XML ZIP, 17 MB, Datei ist nicht barrierefrei Stand: 12.09.2025') + link('ops2026syst-claml', 'OPS')
        + link('icd10gm2027syst_claml-vorab', 'ICD-10-GM 2027 Vorabfassung'));
    }
    if (path.startsWith('/SharedDocs/icd10gm')) {
      return html(mode === 'changed' ? '<p>Neu gestaltet</p>' : `<form name="suche" action="/suche"></form><form name="downloadConfirm" action="/bestaetigung.html" method="post">
        <input type="hidden" name="resourceId" value="1077434" /><input type="hidden" name="calledDcoumentID" value=""/>
        <input type="checkbox" name="datenschutzhinweis" value="accept" required="required" /><input type="submit" name="submit" value="Jetzt herunterladen"/></form>`, { 'Set-Cookie': 'JSESSIONID=abc; Path=/; HttpOnly' });
    }
    if (path === '/bestaetigung.html') {
      let body = ''; for await (const part of req) body += part;
      posts.push({ form: Object.fromEntries(new URLSearchParams(body)), cookie: req.headers.cookie, method: req.method });
      if (mode === 'page') return html('<a href="/datei.zip?__blob=publicationFile&amp;v=1&amp;name=icd10gm2026syst-claml">hier</a>');
      if (mode === 'nothing') return html('<p>Bitte zustimmen</p>');
      res.writeHead(302, { Location: mode === 'elsewhere' ? 'http://example.org/datei.zip' : '/datei.zip' }); return res.end();
    }
    if (path === '/datei.zip') { res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(file); }
    res.writeHead(404); return res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { posts, source: icd10gmSource(new BfarmClient(`http://127.0.0.1:${server.address().port}/downloads.html`)) };
}

test('lists what BfArM offers, newest first', async (t) => {
  const { source, posts } = await bfarm(t);
  assert.deepEqual(await source.listVersions(), [
    { version: '2027-vorab', label: '2027 (Vorabfassung)' },
    { version: '2026', label: '2026', detail: '17 MB, Stand 12.09.2025' },
    { version: '2025', label: '2025', detail: '18,3 MB, Stand 13.09.2024' },
  ]);
  assert.deepEqual(posts, []);
});

test('downloads through the consent form', async (t) => {
  for (const mode of ['redirect', 'page']) {
    const { source, posts } = await bfarm(t, { mode });
    const content = await source.download('2026');
    assert.deepEqual(found(content), CODES);
    assert.deepEqual(posts, [{ method: 'POST', cookie: 'JSESSIONID=abc', form: { resourceId: '1077434', calledDcoumentID: '', datenschutzhinweis: 'accept', submit: 'Jetzt herunterladen' } }]);
  }
});

test('says what to do when the download does not work', async (t) => {
  await assert.rejects((await bfarm(t, { mode: 'changed' })).source.download('2026'), /geändert.*herunterladen und hier auswählen/);
  await assert.rejects((await bfarm(t, { mode: 'nothing' })).source.download('2026'), /keine ZIP-Datei.*hier auswählen/);
  await assert.rejects((await bfarm(t, { mode: 'elsewhere' })).source.download('2026'), /fremde Adresse/);
  await assert.rejects((await bfarm(t)).source.download('2025'), /2026 statt 2025/);
  await assert.rejects((await bfarm(t)).source.download('2019'), /nicht mehr einzeln/);
  await assert.rejects(icd10gmSource(new BfarmClient('http://127.0.0.1:9/x')).listVersions(), /nicht erreichbar/);
});

test('is there while the plugin is on and gone when it is off', async () => {
  const registry = new PluginRegistry({ debug() {}, info() {}, warn() {}, error() {} });
  await registry.register(plugin);
  assert.deepEqual(registry.listTerminologySources().map(({ id }) => id), ['icd10gm']);
  assert.equal(registry.getContributions()[0].key, 'source.icd10gm');
  registry.unregister('icd10gm');
  assert.equal(registry.getTerminologySource('icd10gm'), undefined);
  await registry.register(plugin);
  assert.ok(registry.getTerminologySource('icd10gm'));
});

test('a file the size of ICD-10-GM is read quickly', () => {
  let more = '';
  for (let i = 0; i < 1600; i += 1) {
    const code = `${String.fromCharCode(70 + Math.floor(i / 100))}${String(i % 100).padStart(2, '0')}`;
    if (/^[MS]/.test(code)) continue;
    const down = Array.from({ length: 10 }, (_, n) => `${code}.${n}`);
    more += cls(code, 'category', 'Krankheit', { down });
    for (const sub of down) more += cls(sub, 'category', `Krankheit ${sub} ${'mit Zusatz '.repeat(8)}`, { up: code, extra: `<Rubric kind="text"><Label xml:lang="de">${'Hinweis '.repeat(120)}</Label></Rubric>` });
  }
  const file = zip({ [NAME]: claml({ more }), 'ClaML.xsd': XSD });
  const start = Date.now();
  assert.ok(readIcd10gm(file).concepts.length > 13_000);
  assert.ok(Date.now() - start < 20_000);
});
