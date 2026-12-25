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
async function bfarm(t, { file = zip({ [NAME]: claml(), 'ClaML.xsd': XSD }), mode = 'redirect', target = '/datei.zip', status = 302, files } = {}) {
  const posts = []; const downloads = [];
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
      res.writeHead(status, { Location: mode === 'elsewhere' ? 'http://example.org/datei.zip' : target.replace('BFARM', req.headers.host) }); return res.end();
    }
    if (path === '/datei.zip') { downloads.push({ method: req.method, cookie: req.headers.cookie }); res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(file); }
    res.writeHead(404); return res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { posts, downloads, source: icd10gmSource(new BfarmClient(`http://127.0.0.1:${server.address().port}/downloads.html`, files)) };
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

/** A second address, as BfArM uses one for its files; keeps what it was asked for. */
async function fileServer(t) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    requests.push({ method: req.method, url: req.url, cookie: req.headers.cookie, body });
    if (req.url === '/BfArM/weiter.zip') { res.writeHead(302, { Location: '/BfArM/icd10gm2026.zip', 'Set-Cookie': 'fremd=1; Path=/' }); return res.end(); }
    if (req.url.startsWith('/BfArM/zurueck.zip?')) { res.writeHead(302, { Location: req.url.split('?')[1], 'Set-Cookie': 'fremd=1; Path=/' }); return res.end(); }
    if (req.url === '/BfArM/woanders.zip') { res.writeHead(302, { Location: '/Andere/x.zip' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(zip({ [NAME]: claml(), 'ClaML.xsd': XSD }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { requests, origin: `http://127.0.0.1:${server.address().port}` };
}

test('follows to the file server with a plain request, without the form and without cookies', async (t) => {
  const { origin, requests } = await fileServer(t);
  for (const path of ['/BfArM/icd10gm2026.zip', '/BfArM/weiter.zip']) {
    const { source, posts } = await bfarm(t, { target: `${origin}${path}`, files: `${origin}/BfArM/` });
    assert.deepEqual(found(await source.download('2026')), CODES);
    assert.equal(posts[0].cookie, 'JSESSIONID=abc');
  }
  const plain = (url) => ({ method: 'GET', url, cookie: undefined, body: '' });
  assert.deepEqual(requests, ['/BfArM/icd10gm2026.zip', '/BfArM/weiter.zip', '/BfArM/icd10gm2026.zip'].map(plain));
});

test('cookies of the file server never reach BfArM', async (t) => {
  const { origin, requests } = await fileServer(t);
  const { source, downloads } = await bfarm(t, { target: `${origin}/BfArM/zurueck.zip?http://BFARM/datei.zip`, files: `${origin}/BfArM/` });
  assert.deepEqual(found(await source.download('2026')), CODES);
  assert.equal(requests[0].cookie, undefined);
  assert.deepEqual(downloads, [{ method: 'GET', cookie: 'JSESSIONID=abc' }]);
});

test('refuses any other address and never sends the form to the file server', async (t) => {
  const { origin, requests } = await fileServer(t);
  const files = `${origin}/BfArM/`;
  for (const target of [`${origin}/Andere/x.zip`, `${origin}/BfArM/../Andere/x.zip`, `${origin}/BfArM/%2e%2e/Andere/x.zip`, `${origin.replace('127.0.0.1', 'localhost')}/BfArM/x.zip`, `${origin.replace('http:', 'https:')}/BfArM/x.zip`]) {
    await assert.rejects((await bfarm(t, { target, files })).source.download('2026'), /fremde Adresse/, target);
  }
  // 307 and 308 ask to repeat the POST, form included.
  for (const status of [307, 308]) await assert.rejects((await bfarm(t, { target: `${origin}/BfArM/x.zip`, files, status })).source.download('2026'), /fremde Adresse/);
  assert.deepEqual(requests, []);
  // The file server cannot send the download on to somewhere else either.
  await assert.rejects((await bfarm(t, { target: `${origin}/BfArM/woanders.zip`, files })).source.download('2026'), /fremde Adresse/);
  assert.deepEqual(requests.map(({ url }) => url), ['/BfArM/woanders.zip']);
});

test('knows the file server BfArM uses and nothing that only looks like it', async (t) => {
  const original = global.fetch; t.after(() => { global.fetch = original; });
  const page = '<a href="/icd10gm2026syst-claml_zip.html">ICD-10-GM</a>';
  const file = zip({ [NAME]: claml() });
  const download = (target) => {
    global.fetch = async (url) => (url.endsWith('/_node.html') ? new Response(page) : url.startsWith('https://www.bfarm.de/') ? new Response(null, { status: 302, headers: { location: target } }) : new Response(file));
    return new BfarmClient().download('2026');
  };
  assert.deepEqual(await download('https://multimedia.gsb.bund.de/BfArM/downloads/icd10gm2026syst-claml.zip'), file);
  for (const target of ['https://example.org/x.zip', 'http://multimedia.gsb.bund.de/BfArM/x.zip', 'https://multimedia.gsb.bund.de/Andere/x.zip', 'https://multimedia.gsb.bund.de.example.org/BfArM/x.zip', 'https://x@multimedia.gsb.bund.de/BfArM/x.zip', 'http://www.bfarm.de/x.zip']) {
    await assert.rejects(download(target), /fremde Adresse/, target);
  }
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
