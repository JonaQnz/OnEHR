const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const http = require('node:http');
const test = require('node:test');
const connections = require('../dist/services/ehrbaseConnectionPlugins');
const { provideFormInstanceTemplate, formInstanceTemplateFile } = require('../dist/services/formInstanceTemplate');
const { checkSetting } = require('../dist/services/settingsChecks');

const TEMPLATES = '/ehrbase/rest/openehr/v1/definition/template/adl1.4';

/** An EHRbase that knows only templates. Each one has an address of its own, and with it its own memory of what is there. */
async function ehrbase(t, { present = false, look, upload } = {}) {
  const state = { present, requests: [] };
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; }).on('end', () => {
      state.requests.push([request.method, request.url, body, request.headers.authorization]);
      const answer = request.method === 'GET' ? look?.(state) ?? (state.present ? 200 : 404)
        : upload?.(state) ?? (state.present ? 409 : 201);
      if (request.method === 'POST' && answer === 201) state.present = true;
      response.writeHead(answer).end();
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  t.mock.method(connections, 'getEhrbaseRequestConfig', async () => ({
    ehrbaseUrl: `http://127.0.0.1:${server.address().port}/ehrbase/rest/openehr/v1`, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, auth: { username: 'u', password: 'p' },
  }));
  return Object.assign(state, { server, sent: () => state.requests.map(([method]) => method).join(' ') });
}

test('a missing template is added once, unchanged and signed in', async (t) => {
  const cdr = await ehrbase(t);
  assert.deepEqual(await Promise.all([provideFormInstanceTemplate(), provideFormInstanceTemplate()]), [{ state: 'added' }, { state: 'added' }]);
  assert.equal(cdr.sent(), 'GET POST');
  const [[, looked], [, sentTo, body, authorization]] = cdr.requests;
  assert.deepEqual([looked, sentTo], [`${TEMPLATES}/onehr_form_instance.v1`, TEMPLATES]);
  assert.equal(body, readFileSync(formInstanceTemplateFile, 'utf8'));
  assert.match(authorization, /^Basic /);
  // Every further form starts without asking, the settings always ask.
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'present' });
  assert.equal(cdr.sent(), 'GET POST');
  assert.deepEqual(await checkSetting('template'), { state: 'ok', message: 'Vorhanden' });
  assert.equal(cdr.sent(), 'GET POST GET');
});

test('an existing template is never sent again', async (t) => {
  const cdr = await ehrbase(t, { present: true });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'present' });
  assert.equal(cdr.sent(), 'GET');
});

test('without the right to add it the settings say so, and it is looked for again each time', async (t) => {
  const cdr = await ehrbase(t, { upload: () => 403 });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'missing', status: 403 });
  const { state, message } = await checkSetting('template');
  assert.equal(state, 'error');
  assert.match(message, /ließ sich nicht anlegen \(HTTP 403\)/);
  cdr.present = true; // somebody uploaded it by hand
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'present' });
});

test('without the right to look nothing is sent', async (t) => {
  const cdr = await ehrbase(t, { look: () => 403 });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'denied', status: 403 });
  assert.match((await checkSetting('template')).message, /keinen Zugriff auf Templates \(HTTP 403\)/);
  assert.equal(cdr.sent(), 'GET GET');
});

test('a second process adding it at the same moment is no error', async (t) => {
  // EHRbase answers 500 to one of the two.
  await ehrbase(t, { upload: (state) => { state.present = true; return 500; } });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'present' });
});

test('no answer is not a refusal', async (t) => {
  for (const status of [401, 503]) {
    const cdr = await ehrbase(t, { look: () => status });
    assert.deepEqual(await provideFormInstanceTemplate(), { state: 'unreachable' });
    assert.equal(cdr.sent(), 'GET');
  }
  const gone = await ehrbase(t);
  await new Promise((resolve) => { gone.server.close(resolve); });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'unreachable' });
  t.mock.method(connections, 'getEhrbaseRequestConfig', async () => { throw new Error('not configured'); });
  assert.deepEqual(await provideFormInstanceTemplate(), { state: 'unreachable' });
  assert.deepEqual(await checkSetting('template'), { state: 'error', message: 'Prüfung fehlgeschlagen. Verbindung und Zugang prüfen.' });
});
