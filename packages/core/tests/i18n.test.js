'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyLanguagePack, availableLanguages, currentLanguage, currentLocale, languageCode, languagePack, messagesOf, msg, registerMessages, removeMessages, setLanguageSource, t,
} = require('../dist');

/** Runs in a language nobody has a catalogue for, so that nothing here depends on the real ones. */
function inLanguage(language, work) {
  try { setLanguageSource(() => language); work(); } finally {
    setLanguageSource(() => 'de');
    for (const origin of ['app', 'own', 'plugin:a']) removeMessages(origin);
  }
}

test('a text is its own key: German without a catalogue, and whatever is not translated stays German', () => {
  assert.equal(t('Speichern'), 'Speichern');
  inLanguage('xx', () => {
    registerMessages('xx', { Speichern: 'Save' });
    assert.equal(t('Speichern'), 'Save');
    assert.equal(t('Abbrechen'), 'Abbrechen');
  });
  assert.equal(msg('Speichern'), 'Speichern');
});

test('values are filled in, also when they look like a placeholder or a replacement pattern', () => {
  assert.equal(t('{count} von {total}', { count: 0, total: 3 }), '0 von 3');
  assert.equal(t('Hallo {name}', { name: '{name} $& $1' }), 'Hallo {name} $& $1');
  assert.equal(t('Pfad {id} bleibt', {}), 'Pfad {id} bleibt');
});

test('own files win over the app, the app over a plugin, in any order of loading', () => {
  inLanguage('xx', () => {
    registerMessages('xx', { a: 'own' }, 'own');
    registerMessages('xx', { a: 'app', b: 'app' });
    registerMessages('xx', { a: 'plugin', b: 'plugin', c: 'plugin' }, 'plugin:a');
    assert.deepEqual([t('a'), t('b'), t('c')], ['own', 'app', 'plugin']);
    assert.deepEqual(messagesOf('xx'), { a: 'own', b: 'app', c: 'plugin' });
    removeMessages('own');
    assert.equal(t('a'), 'app');
  });
});

test('a language can be chosen once the app itself is translated, not for a plugin alone', () => {
  const codes = () => availableLanguages().map(({ code }) => code);
  inLanguage('de', () => {
    registerMessages('fr', { a: 'b' }, 'plugin:a');
    assert.equal(codes().includes('fr'), false);
    registerMessages('fr', { a: 'b' }, 'own');
    assert.deepEqual(availableLanguages().find(({ code }) => code === 'fr'), { code: 'fr', name: 'Français' });
    assert.equal(codes()[0], 'de');
  });
});

test('language codes and the locale for dates', () => {
  assert.deepEqual(['en', 'en-GB', 'EN_us', ' de '].map(languageCode), ['en', 'en', 'en', 'de']);
  assert.deepEqual(['', '../etc', 'english', 'e', undefined, 5, ['en']].map(languageCode), Array(7).fill(undefined));
  assert.equal(currentLocale(), 'de-DE');
  inLanguage('en', () => assert.equal(currentLocale(), 'en-GB'));
});

test('a language pack takes the language to another place that runs this code', () => {
  inLanguage('xx', () => {
    registerMessages('xx', { a: 'b' });
    const pack = JSON.parse(JSON.stringify(languagePack()));
    assert.deepEqual(pack, { language: 'xx', messages: { a: 'b' } });
    removeMessages('app');
    setLanguageSource(() => 'de');
    applyLanguagePack(pack);
    assert.equal(currentLanguage(), 'xx');
    assert.equal(t('a'), 'b');
  });
});

test('what a further language lacks is shown in English, German never is', () => {
  registerMessages('en', { a: 'en a', b: 'en b' });
  registerMessages('fr', { a: 'fr a' }, 'own');
  try {
    setLanguageSource(() => 'fr');
    assert.deepEqual([t('a'), t('b'), t('c')], ['fr a', 'en b', 'c']);
    assert.deepEqual(messagesOf('fr'), { a: 'fr a', b: 'en b' });
    setLanguageSource(() => 'de');
    assert.equal(t('a'), 'a');
    assert.deepEqual(messagesOf('de'), {});
  } finally { setLanguageSource(() => 'de'); removeMessages('app'); removeMessages('own'); }
});
