const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { PluginRegistry } = require('plugin-api');
const { default: plugin, answersOf, askable, check, createAsk, describe: describeFields, hide, isLocal, problemOf } = require('../dist');

const form = { id: 'f', name: 'Aufnahme', version: '1', locales: {}, layout: { type: 'form', children: [
  { type: 'container', id: 'vital', label: 'Vitalwerte', children: [
    { type: 'input-quantity', id: 'gewicht', label: 'Gewicht', unitOptions: [{ unit: 'kg', min: 0, max: 300 }, { unit: 'g' }] },
    { type: 'input-number', id: 'puls', label: 'Puls' },
  ] },
  { type: 'input-select', id: 'raucher', label: 'Raucher', options: [{ value: 'at1', text: 'Ja' }, { value: 'at2', text: 'Nie geraucht' }] },
  { type: 'input-boolean', id: 'fieber', label: 'Fieber' },
  { type: 'input-date', id: 'seit', label: 'Beschwerden seit' },
  { type: 'input-textarea', id: 'anamnese', label: 'Anamnese' },
  { type: 'input-text', id: 'fest', label: 'Fest', readOnly: true },
  { type: 'input-text', id: 'versteckt', label: 'Versteckt', alwaysHidden: true },
  { type: 'container', id: 'med', label: 'Medikamente', repeatable: true, children: [{ type: 'input-text', id: 'wirkstoff', label: 'Wirkstoff' }] },
] } };
const TEXT = 'Herr Müller, geb. 3.4.1960, wiegt 82,5 kg, Puls 74. Hat nie geraucht. Kein Fieber. Beschwerden seit 1. Dezember.';
const plain = (value) => value;

test('asks only for fields a text can fill in, with their choices and units', () => {
  const fields = askable(form, {});
  assert.deepEqual(fields.map((entry) => entry.field.id), ['gewicht', 'puls', 'raucher', 'fieber', 'seit', 'anamnese']);
  const lines = describeFields(fields).split('\n');
  assert.equal(lines[0], 'f1: Vitalwerte / Gewicht [Zahl mit Einheit]; Einheiten: kg, g');
  assert.equal(lines[2], 'f3: Raucher [Auswahl]; erlaubt: "Ja", "Nie geraucht"');
});

test('offers what is in the text and fits the field; drops the rest', () => {
  const fields = askable(form, {});
  const run = (answers, values = {}) => check(form, values, fields, answers, TEXT, plain);
  const good = run([
    { key: 'f1', value: '82,5', unit: 'KG', quote: 'wiegt 82,5  kg' }, { key: 'f2', value: 74, quote: 'Puls 74' }, { key: 'f3', value: 'nie geraucht', quote: 'nie geraucht' },
    { key: 'f4', value: false, quote: 'Kein Fieber' }, { key: 'f5', value: '2026-12-01', quote: 'seit 1. Dezember' }, { key: 'f6', value: null, quote: '' },
  ]);
  assert.deepEqual(Object.fromEntries(good.suggestions.map((entry) => [entry.fieldId, entry.value])), { gewicht: { magnitude: 82.5, unit: 'kg' }, puls: 74, raucher: 'at2', fieber: false, seit: '2026-12-01' });
  assert.equal(good.dropped, 0);
  assert.equal(good.suggestions[0].section, 'Vitalwerte');

  const bad = run([
    { key: 'f1', value: 82.5, unit: 'lb', quote: 'wiegt 82,5 kg' }, { key: 'f1', value: 900, unit: 'kg', quote: 'wiegt' }, { key: 'f2', value: 'schnell', quote: 'Puls 74' },
    { key: 'f2', value: 74, quote: 'Herzfrequenz 74' }, { key: 'f2', value: 74 }, { key: 'f3', value: 'Manchmal', quote: 'geraucht' }, { key: 'f5', value: '2026-02-30', quote: 'Beschwerden' },
    { key: 'f99', value: 1, quote: 'Puls' }, { key: 'fest', value: 'x', quote: 'Puls' },
  ]);
  assert.deepEqual([bad.suggestions, bad.dropped], [[], 7], 'wrong unit, out of range, no number, invented or missing quote, unknown choice, impossible date');
  assert.equal(run([{ key: 'f2', value: 74, quote: 'Puls 74' }], { puls: 74 }).suggestions.length, 0, 'nothing to say about what is already there');
});

test('replaces who the text is about before it leaves, and puts it back afterwards', () => {
  const patient = { firstName: 'Anna-Lena', lastName: 'von Müller', birthDate: '1960-04-03', identifier: 'MRN-4711' };
  const { text, restore } = hide('ANNA Lena von Müller (*03.04.1960, 3.4.60, 1960-04-03), Müllers Befund, Nr. MRN-4711. Annahme durch Dr. Meier, Müllerei.', patient);
  assert.equal(text, '[VORNAME] [NACHNAME] (*[GEBURTSDATUM], [GEBURTSDATUM], [GEBURTSDATUM]), [NACHNAME] Befund, Nr. [PATIENTENNUMMER]. Annahme durch Dr. Meier, Müllerei.');
  assert.equal(restore('Mutter von [VORNAME] [NACHNAME]'), 'Mutter von Anna-Lena von Müller');
  assert.equal(hide('Text (a.b)', {}).text, 'Text (a.b)');
  assert.equal(hide('a+b und C', { lastName: 'a+b', firstName: 'C' }).text, '[NACHNAME] und C', 'a single letter is no name');
});

test('outside the own network only with approval and encryption', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '10.0.0.5', '172.20.1.1', '192.168.1.2', 'ollama', 'ki.klinik.intern', '[fd12::1]']) assert.ok(isLocal(host), host);
  for (const host of ['api.example.com', '172.32.0.1', '8.8.8.8', '10.example.com', '[2001:db8::1]', 'localhost.example.com']) assert.ok(!isLocal(host), host);
  assert.match(problemOf({}), /Adresse und Modell/);
  assert.equal(problemOf({ baseUrl: 'http://ollama:11434/v1', model: 'm' }), undefined);
  assert.match(problemOf({ baseUrl: 'http://api.example.com/v1', model: 'm', approved: true }), /https/);
  assert.match(problemOf({ baseUrl: 'https://api.example.com/v1', model: 'm' }), /bestätigen/);
  assert.equal(problemOf({ baseUrl: 'https://api.example.com/v1', model: 'm', approved: true }), undefined);
});

async function service(t, reply) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    seen.push({ url: req.url, key: req.headers.authorization, body: JSON.parse(body) });
    const { status = 200, content, raw } = reply(seen.at(-1).body, seen.length);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(raw ?? JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { seen, settings: { baseUrl: `http://127.0.0.1:${server.address().port}/v1/`, model: 'klein', apiKey: 'k' } };
}

test('talks to the service and explains what went wrong', async (t) => {
  assert.deepEqual(answersOf('Hier:\n```json\n{"fields":[{"key":"f1"},null,3]}\n```'), [{ key: 'f1' }]);
  assert.throws(() => answersOf('Gerne!'), /Format/);
  const picky = await service(t, (body) => (body.response_format ? { status: 400, content: '' } : { content: 'ok' }));
  assert.equal(await createAsk(() => picky.settings)([]), 'ok');
  assert.deepEqual([picky.seen[0].url, picky.seen[0].key, picky.seen[0].body.model], ['/v1/chat/completions', 'Bearer k', 'klein']);
  const rejected = await service(t, () => ({ status: 401, content: '' }));
  await assert.rejects(createAsk(() => rejected.settings)([]), /Schlüssel/);
  const odd = await service(t, () => ({ raw: '<html>' }));
  await assert.rejects(createAsk(() => odd.settings)([]), /keine brauchbare Antwort/);
  await assert.rejects(createAsk(() => ({ baseUrl: 'http://127.0.0.1:1', model: 'm' }))([]), /nicht erreichbar/);
  const slow = http.createServer(() => undefined); await new Promise((done) => slow.listen(0, '127.0.0.1', done));
  t.after(() => { slow.closeAllConnections?.(); slow.close(); });
  await assert.rejects(createAsk(() => ({ baseUrl: `http://127.0.0.1:${slow.address().port}`, model: 'm' }), 50)([]), /rechtzeitig/);
});

test('from text to form: propose, take one, take the empty ones, never overwrite unasked', async (t) => {
  const ai = await service(t, () => ({ content: JSON.stringify({ fields: [
    { key: 'f1', value: 82.5, unit: 'kg', quote: 'wiegt 82,5 kg' }, { key: 'f2', value: 74, quote: 'Puls 74' }, { key: 'f4', value: false, quote: 'Kein Fieber' },
    { key: 'f6', value: 'Herr [NACHNAME] klagt', quote: '[NACHNAME]' }, { key: 'f3', value: 'Ja', quote: 'raucht viel' },
  ] }) }));
  const registry = new PluginRegistry({ debug() {}, info() {}, warn() {}, error() {} }, undefined, () => ai.settings);
  await registry.register(plugin);
  const data = { puls: 60 };
  const run = (actionId, input, userId = 'u1') => registry.runAction('ki', actionId, { form, data, input, userId, sessionId: 's1', metadata: { patient: { lastName: 'Müller', birthDate: '1960-04-03' } } });

  assert.match((await run('ki.suggest', { text: TEXT })).message, /4 Vorschläge/);
  const sent = ai.seen[0].body.messages[1].content;
  assert.ok(!sent.includes('Müller') && !sent.includes('1960') && sent.includes('[NACHNAME], geb. [GEBURTSDATUM]'));

  const { blocks } = (await run('ki.view')).view;
  assert.deepEqual(blocks[0].rows.map((row) => [row.cells[0], row.cells[1], row.cells[2].text, row.buttons[0].label]), [
    ['Vitalwerte / Gewicht', '–', '82,5 kg', 'Übernehmen'], ['Vitalwerte / Puls', '60', '74', 'Ersetzen'], ['Fieber', '–', 'Nein', 'Übernehmen'], ['Anamnese', '–', 'Herr Müller klagt', 'Übernehmen'],
  ]);
  assert.match(blocks[0].rows[1].buttons[0].confirm, /Bisher: 60/);
  assert.match(blocks[2].text, /weiterer Vorschlag wurde verworfen/);
  assert.equal((await run('ki.view', undefined, 'u2')).view.blocks.length, 1, 'nobody else sees them');

  assert.deepEqual((await run('ki.take', { fieldId: 'fieber' })).formValues, { fieber: false });
  assert.deepEqual((await run('ki.take-free')).formValues, { gewicht: { magnitude: 82.5, unit: 'kg' }, anamnese: 'Herr Müller klagt' });
  assert.deepEqual((await run('ki.view')).view.blocks[0].rows.map((row) => row.cells[0]), ['Vitalwerte / Puls']);
  assert.match((await run('ki.take', { fieldId: 'fieber' })).errors[0].message, /nicht mehr da/);
  await run('ki.discard');
  assert.equal((await run('ki.view')).view.blocks.length, 1);
  assert.match((await run('ki.suggest', { text: 'x'.repeat(20_001) })).errors[0].message, /zu lang/);
  ai.settings.model = '';
  assert.match((await run('ki.view')).view.blocks[0].text, /noch nicht eingerichtet/);
});
