const test = require('node:test');
const assert = require('node:assert/strict');
const plugin = require('../dist/index.js').default;
const { PostalLookup } = require('../dist/index.js');

const places = [{ name: 'Bärenstein', federalState: { name: 'Sachsen' } }, { name: 'Altenberg', federalState: { name: 'Sachsen' } }, { name: 'Altenberg' }];

test('names every place of a postal code, asks once and only for well-formed codes', async () => {
  const asked = [];
  let now = 0;
  const lookup = new PostalLookup(() => 'https://plz.example', async (url) => { asked.push(url); return Response.json(places); }, () => now);
  assert.deepEqual(await lookup.find(' 01773 ', 'de'), { ort: 'Bärenstein', bundesland: 'Sachsen', land: 'Deutschland', orte: ['Bärenstein', 'Altenberg'] });
  await lookup.find('01773');
  assert.deepEqual(asked, ['https://plz.example/de/Localities?postalCode=01773&page=1&pageSize=50']);
  now += 25 * 60 * 60 * 1000;
  await lookup.find('01773');
  assert.equal(asked.length, 2, 'asked again after a day');
  for (const [plz, country, message] of [['', 'DE', /fehlt/], ['123', 'DE', /5 Ziffern/], ['12345', 'AT', /4 Ziffern/], ['1234&x=1', 'CH', /4 Ziffern/], ['12345', 'FR', /nicht unterstützt/], ['12345', '__proto__', /nicht unterstützt/]]) {
    await assert.rejects(lookup.find(plz, country), message);
  }
  assert.equal(asked.length, 2, 'nothing else went out');
});

test('explains what went wrong, and does not remember failures', async () => {
  let answer = () => { throw new TypeError('fetch failed'); };
  const lookup = new PostalLookup(() => 'https://plz.example', async () => answer());
  await assert.rejects(lookup.find('10115'), /nicht erreichbar/);
  answer = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
  await assert.rejects(lookup.find('10115'), /5 Sekunden/);
  answer = () => new Response('', { status: 503 });
  await assert.rejects(lookup.find('10115'), /HTTP 503/);
  answer = () => new Response('<html>');
  await assert.rejects(lookup.find('10115'), /keine gültige Antwort/);
  answer = () => Response.json([]);
  await assert.rejects(lookup.find('10115'), /Keine Ortschaft/);
  answer = () => Response.json([{ name: 'Berlin', federalState: { name: 'Berlin' } }]);
  assert.equal((await lookup.find('10115')).ort, 'Berlin');
});

test('uses the address from the settings, for scripts and on its own page', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => { asked.push(url); return Response.json(places); });
  let operation; let view;
  plugin.activate({
    getSettings: () => ({ baseUrl: 'https://intern.example/plz/' }), requirePermission: () => undefined,
    registerSettingsPanel: () => undefined, registerView: (value) => { view = value; }, registerScriptingOperation: (_meta, handler) => { operation = handler; },
  });
  assert.equal((await operation({ data: { plz: '01773' } })).data.ort, 'Bärenstein');
  assert.ok(asked[0].startsWith('https://intern.example/plz/de/Localities?'));
  assert.match((await operation({ data: {} })).errors[0].message, /fehlt/);
  const run = view.actions['postal-lookup.try'];
  assert.equal((await run({ input: { plz: '01773', country: 'DE' } })).message, '01773: Bärenstein, Altenberg (Sachsen)');
  assert.match((await run({ input: { plz: '1' } })).errors[0].message, /5 Ziffern/);
});
