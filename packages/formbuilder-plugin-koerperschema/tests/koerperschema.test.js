const assert = require('node:assert/strict');
const { inflateSync } = require('node:zlib');
const test = require('node:test');
const { plugin, format, merge, page, preferred, print, readText, targets, write, writeText } = require('../dist/index.js');
const { OUTLINE, REGIONS, ZOOMS } = require('../dist/body.js');
const { GRADED, GRADES, isFinding, KINDS, kindOf, labelOf } = require('../dist/text.js');
const { WORDS } = require('../dist/fields.js');

const field = (name, type, label, extra = {}) => ({ id: name, name, type, label, required: false, ...(type === 'input-textarea' ? { uiElement: 'TextArea' } : {}), ...extra });
const form = (...children) => ({ name: 'Aufnahme', locales: {}, layout: { id: 'root', type: 'container', name: 'root', children } });
const FORM = form(
  field('reason', 'input-text', 'Anlass'),
  { id: 'exam', name: 'exam', type: 'container', label: 'Untersuchung', children: [field('place', 'input-textarea', 'Lokalisation und Befund')] },
  field('hidden', 'input-textarea', 'Schmerz früher', { alwaysHidden: true }),
);

function activate(settings = {}) {
  const views = new Map(); const panels = [];
  plugin.activate({ getSettings: () => settings, registerView: (view) => views.set(view.viewId, view), registerSettingsPanel: (panel) => panels.push(panel) });
  return { view: views.get('koerperschema.view'), attempt: views.get('koerperschema.try'), panels };
}

test('every region has its own name, a place to point at and its counterpart', () => {
  assert.equal(new Set(REGIONS.map((region) => region.id)).size, REGIONS.length);
  assert.equal(new Set(REGIONS.map(labelOf)).size, REGIONS.length);
  for (const region of REGIONS) {
    // These separate one entry from the next, so they must not be part of a name.
    assert.doesNotMatch(labelOf(region), /, | und | – |[;:\n]/);
    assert.ok(region.at.every(Number.isFinite), region.id);
    assert.match(region.path, /^M[\d. CMZ-]+Z$/, region.id);
    if (!region.side) continue;
    const other = REGIONS.find((entry) => entry.id === region.mirror);
    assert.equal(other.mirror, region.id);
    assert.notEqual(other.side, region.side);
  }
  assert.ok(OUTLINE.length > 0);
  for (const region of REGIONS.filter((entry) => entry.zoom)) assert.ok(ZOOMS.some((zoom) => zoom.id === region.zoom), region.id);
});

test('right and left are those of the patient', () => {
  const x = (name) => REGIONS.find((region) => labelOf(region) === name).at[0];
  assert.ok(x('Knie rechts') < x('Knie links'), 'seen from the front, the right knee is on the left');
  assert.ok(x('Wade links') < x('Wade rechts'), 'seen from behind, it is the other way round');
});

test('a finding becomes a sentence people can read', () => {
  const id = (name) => REGIONS.find((region) => labelOf(region) === name).id;
  assert.equal(format({ kind: 'pain', regions: [id('Lendenwirbelsäule')], level: 7, words: ['ziehend'], to: [id('Wade links')], note: 'seit 3 Tagen' }),
    'Schmerz: Lendenwirbelsäule – Stärke 7/10, ziehend, strahlt aus nach Wade links, seit 3 Tagen');
  assert.equal(format({ kind: 'pain', regions: [id('Knie rechts'), id('Knie links')], words: [], to: [], note: '' }), 'Schmerz: Knie beidseits');
  assert.equal(format({ kind: 'wound', regions: [id('Ferse links (Unterseite)')], words: [GRADED], grade: 'Kategorie II', size: { length: 2.5, width: 2 }, to: [], note: '' }),
    'Wunde: Ferse links (Unterseite) – Dekubitus, Kategorie II, Länge 2,5 cm, Breite 2 cm');
});

test('whatever is drawn is read back from the text, in both kinds of field', () => {
  let seed = 7;
  const random = (below) => { seed = (seed * 16807) % 2147483647; return seed % below; };
  const some = (list, most) => [...new Set(Array.from({ length: random(most + 1) }, () => list[random(list.length)]))];
  const ids = REGIONS.map((region) => region.id);
  const notes = ['', 'seit 3 Tagen', 'nach Sturz, links stärker; besser im Liegen', 'dumpf', 'nachts, dumpf', 'Kategorie II', 'Stärke 3/10', 'Schmerz: wie früher – schlimmer', ' , viel  Platz ,, ', 'Länge 3 cm', 'strahlt aus nach oben'];
  for (let round = 0; round < 3000; round += 1) {
    const kind = KINDS[random(KINDS.length)];
    const regions = [ids[random(ids.length)], ...some(ids, 3)].filter((id, index, all) => all.indexOf(id) === index);
    const words = some(kind.groups.flatMap((group) => group.words), 4);
    const finding = { kind: kind.id, regions, words, to: kind.spread ? some(ids, 2).filter((id) => !regions.includes(id)) : [], note: notes[random(notes.length)],
      ...(kind.level && random(2) ? { level: random(11) } : {}), ...(words.includes(GRADED) && random(2) ? { grade: GRADES[random(4)] } : {}), ...(kind.size && random(2) ? { size: { length: (1 + random(99)) / 10, depth: 1 + random(9) } } : {}) };
    for (const single of [false, true]) {
      const text = writeText(['Eigener Satz.', finding], single);
      const [own, back, ...rest] = readText(text, single);
      assert.equal(own, 'Eigener Satz.');
      assert.equal(rest.length, 0, text);
      assert.ok(isFinding(back), text);
      assert.deepEqual([...back.regions].sort(), [...regions].sort(), text);
      assert.equal(writeText([own, back], single), text);
    }
  }
});

test('text of the person\'s own stays letter for letter', () => {
  const text = 'Schmerz: im ganzen Bein – stark\n\nSchmerz: Knie links – Stärke 11/10\nWunde: Knie links – Kategorie II, Dekubitus.  \nschmerz: Knie links\nSchmerz: Knie links, Garten\n  eingerückt';
  assert.equal(writeText(readText(text, false), false), text);
  assert.deepEqual(readText(text, false).filter(isFinding).map((finding) => finding.note), ['Stärke 11/10']);
  assert.equal(readText('Schmerz: Knie links – dumpf', false)[0].words[0], 'dumpf');
  assert.deepEqual(readText('', false), []);
  assert.equal(writeText(readText('a\r\nSchmerz: Knie links\r\n', false), false), 'a\nSchmerz: Knie links');
});

test('a long text is read at once, whatever it consists of', () => {
  const words = kindOf('pain').groups.flatMap((group) => group.words);
  const long = {
    'one line full of commas': `Schmerz: Knie links – ${'dumpf, '.repeat(15_000)}Ende`,
    'all words first': `Schmerz: Knie links – Stärke 7/10, ${words.join(', ')}, ${'seit gestern, '.repeat(8_000)}Ende`,
    'the same place again and again': `Schmerz: ${'Knie links, '.repeat(9_000)}Knie rechts`,
    'a gap in the middle': `Schmerz: Knie links – vorn${' '.repeat(100_000)}hinten`,
    'many lines': 'Schmerz: Knie links – Stärke 7/10, dumpf\n'.repeat(2_500),
  };
  for (const [name, text] of Object.entries(long)) {
    assert.ok(text.length >= 100_000, name);
    const started = performance.now();
    const entries = readText(text, false);
    assert.equal(writeText(entries, false), text.trimEnd(), name);
    preferred(targets(form(field('place', 'input-textarea', 'Befund')), { place: text }), WORDS);
    const took = performance.now() - started;
    assert.ok(took < 1_000, `${name}: ${Math.round(took)} ms`);
  }
  // The chosen words are still told apart from the note.
  const [finding] = readText(long['all words first'], false);
  assert.deepEqual([finding.level, finding.words.length], [7, words.length]);
  assert.ok(finding.note.startsWith('seit gestern, seit gestern'));
});

test('typing in the form and drawing at the same time loses neither', () => {
  const read = (text) => readText(text, false);
  const before = read('Alt.\nSchmerz: Knie links\nWunde: Knie rechts');
  const mine = read('Alt.\nSchmerz: Knie links – Stärke 5/10\nWunde: Knie rechts\nNarbe: Knie links');
  const theirs = read('Alt. Neu dazu.\nSchmerz: Knie links\nWunde: Knie rechts\nMutter informiert.');
  assert.equal(writeText(merge(before, mine, theirs), false), 'Alt. Neu dazu.\nWunde: Knie rechts\nMutter informiert.\nSchmerz: Knie links – Stärke 5/10\nNarbe: Knie links');
  // Removed there and unchanged here: it stays removed.
  assert.equal(writeText(merge(before, before, read('Alt.')), false), 'Alt.');
});

test('offers free text fields only and starts with the one that fits', () => {
  const fields = targets(form(
    field('a', 'input-text', 'Anlass'), field('b', 'input-textarea', 'Wundbeschreibung'), field('c', 'input-text', 'Lokalisation'),
    field('d', 'input-number', 'Schmerz'), field('e', 'input-textarea', 'Schmerz', { readOnly: true }), field('f', 'input-textarea', 'Schmerz', { visibility: { field: 'a', equals: 'Sturz' } }),
  ), { a: 'Husten' });
  assert.deepEqual(fields.map(({ id, single }) => [id, single]), [['a', true], ['b', false], ['c', true]]);
  assert.equal(preferred(fields, WORDS), 'c');
  assert.equal(preferred(fields.slice(0, 2), WORDS), 'b', 'part of a word is enough');
  assert.equal(preferred(fields, 'garten, ANLASS'), 'a');
  assert.equal(preferred(fields.map((entry) => (entry.id === 'a' ? { ...entry, text: 'Schmerz: Knie links' } : entry)), WORDS), 'a', 'findings already there go first');
  assert.equal(preferred(fields.slice(0, 1), WORDS), undefined, 'never a guess');
  assert.deepEqual(targets({ locales: {} }, {}), []);
  // What counts is how onEHR draws the field: line breaks do not survive in a field of one line.
  assert.deepEqual(targets(form(field('a', 'input-textarea', 'A', { uiElement: undefined }), field('b', 'input-text', 'B', { uiElement: 'TextArea' }), field('c', 'input-text', 'C', { uiElement: 'Autocomplete' }), field('d', 'input-text', 'D', { uiElement: 'TextInput' })), {})
    .map(({ id, single }) => [id, single]), [['a', false], ['b', false], ['d', true]]);
});

test('writes into the form, unless somebody typed there meanwhile', () => {
  const run = (input, data = {}) => write({ form: FORM, data, input });
  const line = 'Schmerz: Knie links';
  assert.deepEqual(run({ fieldId: 'place', text: line, known: [''] }), { formValues: { place: line }, data: { changed: false } });
  assert.deepEqual(run({ fieldId: 'place', text: line, known: [''] }, { place: 'Von Hand.' }), { data: { changed: true, text: 'Von Hand.' } });
  assert.deepEqual(run({ fieldId: 'place', text: line, known: ['', 'Von Hand.\n'] }, { place: 'Von Hand.' }).formValues, { place: line });
  for (const input of [{ fieldId: 'hidden', text: line, known: [''] }, { fieldId: 'nope', text: line, known: [''] }, { fieldId: 'place', text: 1, known: [''] }, { fieldId: 'place', text: line }, { fieldId: 'place', text: 'x'.repeat(20_001), known: [''] }]) {
    const result = run(input);
    assert.equal(result.errors.length, 1);
    assert.equal(result.formValues, undefined);
  }
});

test('tells when the form itself refuses the text', () => {
  const strict = form(field('place', 'input-textarea', 'Lokalisation', { validation: { regex: '^.{0,10}$', regexMessage: 'Höchstens 10 Zeichen.' } }));
  const result = write({ form: strict, data: {}, input: { fieldId: 'place', text: 'Schmerz: Knie links', known: [''] } });
  assert.equal(result.formValues, undefined);
  assert.match(result.errors[0].message, /nimmt den Text nicht an: .*Höchstens 10 Zeichen/);
});

test('prints drawing and findings on one page', () => {
  const text = ['Freitext', 'Schmerz: Lendenwirbelsäule – Stärke 8/10, strahlt aus nach Wade links, (seit „gestern“) \\ Łukasz Dvořák 漢', 'Wunde: Knie beidseits'].join('\n');
  const { download, message } = print({ form: FORM, input: { text } });
  assert.equal(message, 'PDF erstellt.');
  assert.match(download.fileName, /^koerperschema-\d{4}-\d\d-\d\d\.pdf$/);
  const file = Buffer.from(download.base64, 'base64').toString('latin1');
  assert.ok(file.startsWith('%PDF-1.4'));
  assert.ok(file.includes('/Count 1/'));
  // Every entry of the table has to point at its object, otherwise some readers refuse the file.
  const table = [...file.slice(file.lastIndexOf('xref\n0 ')).matchAll(/^(\d{10}) 00000 n $/gm)].map(([, at]) => Number(at));
  assert.ok(table.length >= 6);
  table.forEach((at, index) => assert.ok(file.startsWith(`${index + 1} 0 obj`, at)));
  assert.equal(Number(file.match(/startxref\n(\d+)/)[1]), file.lastIndexOf('xref\n0 '));
  const start = file.indexOf('stream\n') + 7;
  const drawn = inflateSync(Buffer.from(file.slice(start, file.indexOf('\nendstream', start)), 'latin1')).toString('latin1');
  assert.match(drawn, /\(Aufnahme \xb7 \d\d\.\d\d\.\d{4}\)/);
  for (const part of ['\\(seit \x84gestern\x93\\)', '\\\\', 'Lukasz', 'Dvor\xe1k', '?)']) assert.ok(drawn.includes(part), part);
  assert.doesNotMatch(drawn, /NaN|undefined|Freitext/);
});

test('long lists go on on further pages, and nothing drawn means no file', () => {
  const lines = REGIONS.slice(0, 60).map((region) => `Schmerz: ${labelOf(region)}`).join('\n');
  assert.match(Buffer.from(print({ input: { text: lines } }).download.base64, 'base64').toString('latin1'), /\/Count 3\//);
  for (const text of ['', 'Nur Text', undefined, `Schmerz: Knie links\n${'x'.repeat(20_000)}`]) assert.equal(print({ input: { text } }).download, undefined);
});

test('nothing from the form can break out of the page', () => {
  const evil = '</script><script>alert(1)</script><!--\u2028';
  const html = page({ mode: 'edit', field: 'a', fields: [{ id: 'a', label: evil, single: false, text: evil }] });
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.doesNotMatch(html, /alert\(1\)<|\u2028/);
  assert.match(html, /\\u003c\/script>/);
  new Function(html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'))); // parses
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, 'the page loads nothing');
});

test('shows the drawing while the form is open and only the result afterwards', () => {
  const { view, attempt } = activate();
  const start = (html) => JSON.parse(html.match(/\.start\((.*)\)\}\)\(\);/)[1]);
  const text = 'Schmerz: Knie links';
  const open = start(view.render({ form: FORM, data: {}, metadata: { status: 'draft' } }).html);
  assert.deepEqual([open.mode, open.field, open.fields.map((entry) => entry.id)], ['edit', 'place', ['reason', 'place']]);
  assert.equal(open.fields[1].label, 'Untersuchung / Lokalisation und Befund');
  const done = start(view.render({ form: FORM, data: { place: text }, metadata: { status: 'submitted' } }).html);
  assert.deepEqual([done.mode, done.field, done.fields.length], ['read', 'place', 1]);
  assert.equal(start(view.render({ form: FORM, data: { place: text }, metadata: { status: 'in_progress', mode: 'view' } }).html).mode, 'read', 'opened just to look at it');
  assert.match(view.render({ form: form(field('n', 'input-number', 'Zahl')), data: {}, metadata: {} }).blocks[0].text, /kein freies Textfeld/);
  assert.match(view.render({ form: form(field('n', 'input-number', 'Zahl')), data: {}, metadata: { status: 'submitted' } }).blocks[0].text, /kein Körperschema/);
  assert.equal(start(attempt.render({}).html).mode, 'try');
  assert.equal(start(activate({ fieldWords: 'Anlass' }).view.render({ form: FORM, data: {}, metadata: {} }).html).field, 'reason');
  assert.equal(view.actions['koerperschema.read'].run({ form: FORM, data: { place: text }, input: { fieldId: 'place' } }).data.text, text);
});

test('only the action that writes is closed once the form is sent', () => {
  const { view, attempt } = activate();
  const writing = Object.entries(view.actions).filter(([, action]) => !action.readsOnly).map(([id]) => id);
  assert.deepEqual(writing, ['koerperschema.write']);
  assert.ok(Object.values(attempt.actions).every((action) => action.readsOnly));
});

test('works in the real registry, permissions included', async () => {
  const { PluginRegistry } = require('plugin-api');
  const registry = new PluginRegistry(console, undefined, () => ({}));
  await registry.register(plugin);
  const context = { form: FORM, data: {}, metadata: { status: 'draft' } };
  assert.match((await registry.runAction('koerperschema', 'koerperschema.view', context)).view.html, /^<!doctype html>/);
  assert.deepEqual((await registry.runAction('koerperschema', 'koerperschema.write', { ...context, input: { fieldId: 'place', text: 'Schmerz: Knie links', known: [''] } })).formValues, { place: 'Schmerz: Knie links' });
  assert.equal((await registry.runAction('koerperschema', 'koerperschema.read', { ...context, data: { place: 'x' }, input: { fieldId: 'place' } })).data.text, 'x');
  for (const id of ['koerperschema.sheet', 'koerperschema.try.sheet']) assert.ok((await registry.runAction('koerperschema', id, { input: { text: 'Narbe: Knie links' } })).download.base64.startsWith('JVBERi0'), id);
  registry.unregister('koerperschema');
});

test('manifest and package agree', () => {
  const own = require('../package.json');
  assert.equal(plugin.manifest.version, own.version);
  assert.equal(plugin.manifest.name, own.displayName);
  assert.deepEqual(plugin.manifest.permissions, own.onehr.permissions);
  assert.ok(own.onehr.provides.length && own.onehr.steps.length);
  assert.equal(kindOf('pain').name, 'Schmerz');
});
