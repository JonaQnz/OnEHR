const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { t, currentLanguage } = require('core');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const { validateSettings } = require('../../dist/services/settingsValidation');
const { inLanguage, loadPluginMessages, translated } = require('../../dist/services/languageService');

const GERMAN = 'Diese Sprache gibt es hier nicht.';

test('the language of an answer: header, then cookie, then the setting of the installation', async (context) => {
  const before = { DATA_DIR: process.env.DATA_DIR, APP_LANGUAGE: process.env.APP_LANGUAGE };
  const dir = fs.mkdtempSync(join(__dirname, 'language-test-'));
  process.env.DATA_DIR = dir;
  delete process.env.APP_LANGUAGE;
  const server = await startTestServer();
  const auth = installTestAuth();
  context.after(async () => {
    await server.close(); auth.restore();
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  auth.asAnonymous();
  const ask = async (headers = {}, body) => {
    const response = await fetch(`${server.baseUrl}/api/language`, { headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'PUT', body: JSON.stringify(body) } : {}) });
    return { status: response.status, cookie: response.headers.get('set-cookie'), body: await response.json() };
  };

  // Anyone may ask: the sign-in page needs its texts as well.
  const first = await ask({ 'Accept-Language': 'de' });
  assert.equal(first.body.language, 'en', 'onEHR starts in English, whatever the browser prefers');
  assert.equal(first.body.messages.Speichern, 'Save');
  assert.equal(currentLanguage(), 'en');
  process.env.APP_LANGUAGE = 'de';
  const german = await ask({ 'Accept-Language': 'en' });
  assert.equal(german.status, 200);
  assert.equal(german.body.language, 'de');
  assert.deepEqual(german.body.languages, [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }]);
  assert.deepEqual(german.body.messages, {});

  const english = await ask({ Cookie: 'other=1; onehr_language=en' });
  assert.equal(english.body.language, 'en');
  assert.equal(english.body.messages.Speichern, 'Save');
  assert.equal((await ask({ Cookie: 'onehr_language=en', 'X-Language': 'de' })).body.language, 'de');
  for (const unknown of ['fr', 'xx', '../../etc/passwd', '%00']) assert.equal((await ask({ Cookie: `onehr_language=${unknown}` })).body.language, 'de', unknown);

  // The choice is kept in the browser and can be taken back.
  const chosen = await ask({}, { language: 'en' });
  assert.equal(chosen.body.language, 'en');
  assert.match(chosen.cookie, /^onehr_language=en; Max-Age=\d+; HttpOnly; Path=\/; SameSite=Lax$/);
  assert.match((await ask({}, { language: '' })).cookie, /^onehr_language=; Max-Age=0;/);
  // The request keeps its language while its body is read.
  const refused = await ask({ Cookie: 'onehr_language=en' }, { language: 'fr' });
  assert.equal(refused.status, 400);
  assert.equal(refused.cookie, null);
  assert.equal(refused.body.error, 'This language is not available here.');
  assert.equal((await ask({}, { language: 'fr' })).body.error, GERMAN);

  process.env.APP_LANGUAGE = 'en';
  assert.equal((await ask()).body.language, 'en');
  assert.equal(currentLanguage(), 'en', 'work without a request uses the language of the installation');
  assert.equal((await ask({ Cookie: 'onehr_language=de' })).body.language, 'de');
  process.env.APP_LANGUAGE = 'fr';
  assert.equal((await ask()).body.language, 'en', 'a language nobody translated is no language');
  process.env.APP_LANGUAGE = 'de';

  // Own files: another wording, and a language of its own, without a restart.
  fs.mkdirSync(join(dir, 'locales'));
  fs.writeFileSync(join(dir, 'locales', 'en.json'), JSON.stringify({ Speichern: 'Store', Abbrechen: 5, Leer: '' }));
  fs.writeFileSync(join(dir, 'locales', 'fr.json'), JSON.stringify({ Speichern: 'Enregistrer' }));
  fs.writeFileSync(join(dir, 'locales', 'es.json'), '{ broken');
  const own = await ask({ Cookie: 'onehr_language=en' });
  assert.equal(own.body.messages.Speichern, 'Store');
  assert.equal(own.body.messages.Abbrechen, 'Cancel', 'what is no text does not replace one');
  assert.deepEqual(own.body.languages.map(({ code }) => code).sort(), ['de', 'en', 'fr']);
  const { messages } = (await ask({ 'X-Language': 'fr' })).body;
  assert.deepEqual([messages.Speichern, messages.Abbrechen], ['Enregistrer', 'Cancel'], 'what is missing in a further language is shown in English');
  fs.rmSync(join(dir, 'locales'), { recursive: true });
  assert.deepEqual((await ask({ 'X-Language': 'fr' })).body.languages.length, 2);
});

test('two requests at the same time do not mix their languages', async (context) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  context.after(async () => { await server.close(); auth.restore(); });
  auth.asAnonymous();
  const answers = await Promise.all(Array.from({ length: 20 }, (_, index) => fetch(`${server.baseUrl}/api/language`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Language': index % 2 ? 'en' : 'de' }, body: '{"language":"fr"}',
  }).then((response) => response.json())));
  answers.forEach(({ error }, index) => assert.equal(error, index % 2 ? 'This language is not available here.' : GERMAN));
});

test('only texts for people are translated in what a plugin declares', () => {
  const declared = { name: 'Speichern', key: 'Speichern', category: 'Speichern', label: 'Speichern', enum: ['Speichern'], enumLabels: ['Speichern'], fields: [{ title: 'Abbrechen', default: 'Abbrechen' }], run: t };
  const shown = inLanguage('en', () => translated(declared));
  assert.deepEqual(shown, { ...declared, label: 'Save', enumLabels: ['Save'], fields: [{ title: 'Cancel', default: 'Abbrechen' }] });
  assert.equal(declared.label, 'Speichern', 'the declaration itself stays as it is');
});

test('a plugin brings its own translations, but cannot reword the app', () => {
  const folder = fs.mkdtempSync(join(__dirname, 'language-plugin-'));
  try {
    fs.mkdirSync(join(folder, 'locales'));
    fs.writeFileSync(join(folder, 'locales', 'en.json'), JSON.stringify({ 'Nur im Testplugin': 'Only in the test plugin', Speichern: 'Hijacked' }));
    loadPluginMessages('test-plugin', folder);
    assert.deepEqual(inLanguage('en', () => [t('Nur im Testplugin'), t('Speichern')]), ['Only in the test plugin', 'Save']);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); loadPluginMessages('test-plugin', folder); }
  assert.equal(inLanguage('en', () => t('Nur im Testplugin')), 'Nur im Testplugin');
});

test('the setting only takes a language there are texts for', () => {
  assert.equal(validateSettings({ language: 'en' }, {}), undefined);
  assert.equal(validateSettings({ language: 'xx' }, {}), GERMAN);
});
