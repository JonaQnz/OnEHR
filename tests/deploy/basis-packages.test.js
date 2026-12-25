'use strict';

/** The five basic packages: complete, reproducible and calculating correctly. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { checkOptStructure } = require('./opt-structure');
const { openScript, fieldsOf } = require('./basis-script-runner');
const { pakete, build, buildOpt, card, serialize } = require('../../examples/bundles/quellen');

const root = resolve(__dirname, '../../examples/bundles');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const bundleOf = (slug) => JSON.parse(read(slug, slug + '.json'));
const section = (slug, name) => bundleOf(slug).content.forms.find((form) => form.name === name).definition;

for (const paket of pakete) {
  test(`${paket.slug}: files match their source`, async () => {
    const raw = read(paket.slug, paket.slug + '.json');
    if (paket.template) {
      const opt = read(paket.slug, paket.template + '.opt.xml');
      assert.equal(opt, buildOpt(paket));
      assert.deepEqual(checkOptStructure(opt), []);
    }
    const bundle = JSON.parse(raw);
    assert.deepEqual(JSON.parse(read(paket.slug, 'card.json')), card(paket, bundle, raw));
    assert.equal(createHash('sha256').update(raw).digest('hex'), JSON.parse(read(paket.slug, 'card.json')).sha256);
    if (existsSync(resolve(__dirname, '../../apps/api/dist/services/formBundleService.js'))) assert.equal(serialize(await build(paket)), raw);
  });

  test(`${paket.slug}: needs nothing but itself`, () => {
    const { content, manifest } = bundleOf(paket.slug);
    assert.deepEqual(Object.values(manifest.requirements).flat(), []);
    for (const query of content.storedQueries) {
      assert.match(query.query, /e\/ehr_id\/value = \$ehr_id/, query.name);
      assert.doesNotMatch(query.query, /case_id/, query.name);
      assert.match(query.query, / LIMIT \d+$/, query.name);
    }
    // Two forms with one name cannot be told apart in the list.
    const names = content.forms.map((form) => form.name);
    assert.equal(new Set(names).size, names.length);
    for (const form of content.forms) {
      assert.deepEqual(form.definition.formScript?.diagnostics || [], []);
      const ids = fieldsOf(form.definition).map((field) => field.id);
      assert.equal(new Set(ids).size, ids.length, form.name);
    }
  });
}

const q = (magnitude, unit = '') => ({ magnitude, unit });
const NORMAL = { af: q(16), spo2: { numerator: 98 }, raumluft: 'true', rr_sys: q(120), puls: q(70), bewusstsein: 'at0005', temp: q(37) };
const news2 = (values) => { const script = openScript(section('vitalzeichen', 'Vitalzeichen mit NEWS2')); script.enter({ zeit: '2026-02-01T10:00', ...values }); return script; };

test('NEWS2 follows the published bands', () => {
  // Royal College of Physicians, NEWS2 (2017), written down independently of the function.
  const bands = {
    af: [[8, 3], [9, 1], [11, 1], [12, 0], [20, 0], [21, 2], [24, 2], [25, 3]],
    rr_sys: [[90, 3], [91, 2], [100, 2], [101, 1], [110, 1], [111, 0], [219, 0], [220, 3]],
    puls: [[40, 3], [41, 1], [50, 1], [51, 0], [90, 0], [91, 1], [110, 1], [111, 2], [130, 2], [131, 3]],
    temp: [[35, 3], [35.1, 1], [36, 1], [36.1, 0], [38, 0], [38.1, 1], [39, 1], [39.1, 2]],
  };
  for (const [id, list] of Object.entries(bands)) for (const [value, points] of list) assert.equal(news2({ ...NORMAL, [id]: q(value) }).values.news2, points, `${id} ${value}`);
  for (const [value, points] of [[91, 3], [92, 2], [93, 2], [94, 1], [95, 1], [96, 0]]) assert.equal(news2({ ...NORMAL, spo2: { numerator: value } }).values.news2, points, `SpO2 ${value}`);
  // Scale 2; oxygen itself adds 2 points.
  for (const [value, air, oxygen] of [[83, 3, 5], [84, 2, 4], [85, 2, 4], [86, 1, 3], [87, 1, 3], [88, 0, 2], [92, 0, 2], [93, 0, 3], [94, 0, 3], [95, 0, 4], [96, 0, 4], [97, 0, 5]]) {
    assert.equal(news2({ ...NORMAL, skala2: true, spo2: { numerator: value } }).values.news2, air, `scale 2, air, ${value}`);
    assert.equal(news2({ ...NORMAL, skala2: true, raumluft: 'false', spo2: { numerator: value } }).values.news2, oxygen, `scale 2, oxygen, ${value}`);
  }
  for (const [value, points] of [['at0005', 0], ['at0006', 3], ['at0007', 3], ['at0008', 3], ['at0009', 3]]) assert.equal(news2({ ...NORMAL, bewusstsein: value }).values.news2, points, value);
});

test('NEWS2 stays empty while a value is missing and says which', () => {
  for (const id of Object.keys(NORMAL)) {
    const script = news2({ ...NORMAL, [id]: null });
    assert.equal(script.values.news2, null, id);
    assert.match(script.state.news2.help, /^Für NEWS2 fehlt noch: [^,]+\.$/, id);
  }
  assert.match(news2({ ...NORMAL, af: q(25) }).state.news2.help, /3 Punkte in einem einzelnen Wert: Atemfrequenz\./);
  assert.match(news2({ ...NORMAL, skala2: true, raumluft: 'false', spo2: { numerator: 97 } }).state.news2.help, /einzelnen Wert: Sauerstoffsättigung\./);
  assert.match(news2({ ...NORMAL, skala2: true, raumluft: 'false', spo2: { numerator: 95 } }).state.news2.help, /Kein einzelner Wert/);
  assert.match(news2(NORMAL).state.news2.help, /Kein einzelner Wert/);
});

test('vital signs: one entered time, only for values that exist', () => {
  const script = news2({ rr_sys: q(120), rr_dia: q(80), gewicht: q(80), groesse: q(180) });
  assert.equal(script.values.zeit_rr, '2026-02-01T10:00');
  assert.equal(script.values.zeit_bmi, '2026-02-01T10:00');
  assert.equal(script.values.zeit_puls, null);
  assert.equal(script.values.zeit_news, null);
  assert.equal(script.values.bmi.magnitude, 24.7);
  assert.deepEqual(script.problems(), []);
  script.enter({ rr_dia: q(130) });
  assert.match(script.problems()[0], /diastolische Wert/);
  assert.match(news2({}).problems()[0], /mindestens einen Messwert/);
  const oxygen = news2({ raumluft: 'false', o2_fluss: q(2, 'l/min') });
  assert.equal(oxygen.state.o2_fluss.visible, true);
  oxygen.enter({ raumluft: 'true' });
  assert.equal(oxygen.state.o2_fluss.visible, false);
  assert.equal(oxygen.values.o2_fluss.magnitude, null);
});

test('Barthel index: sum of the ten areas, nothing before all are given', () => {
  const definition = section('pflegeassessment', 'Barthel-Index');
  const options = Object.fromEntries(fieldsOf(definition).filter((field) => field.type === 'input-ordinal').map((field) => [field.id, field.options]));
  assert.equal(Object.keys(options).length, 10);
  for (const [id, list] of Object.entries(options)) for (const option of list) assert.equal(Number(option.value.slice(-2)), option.ordinal, id);
  const pick = (choose) => Object.fromEntries(Object.entries(options).map(([id, list]) => [id, choose(list).value]));
  const best = openScript(definition);
  best.enter(pick((list) => list.at(-1)));
  assert.equal(best.values.summe, 100);
  assert.match(best.state.summe.help, /^Keine oder geringe/);
  const worst = openScript(definition);
  worst.enter(pick((list) => list[0]));
  assert.equal(worst.values.summe, 0);
  worst.enter({ essen: null });
  assert.equal(worst.values.summe, null);
  assert.equal(worst.state.summe.help, 'Noch offen: 1 von 10 Bereichen.');
});

test('pain and pack years', () => {
  const pain = openScript(section('schmerz', 'Schmerzen im Detail'));
  assert.equal(pain.state.danach.visible, false);
  pain.enter({ zeit: '2026-02-01T10:00', ruhe: 5, akzeptabel: 3, massnahme: 'at1901', kontrolle: '2026-02-01T09:00', danach: 2 });
  assert.equal(pain.state.danach.visible, true);
  assert.match(pain.state.akzeptabel.help, /über der akzeptablen/);
  assert.match(pain.problems()[0], /liegt vor der Erfassung/);
  pain.enter({ massnahme: 'at1900' });
  assert.equal(pain.values.danach, null, 'no effect without a measure');
  const smoking = openScript(section('sozialanamnese', 'Tabak und Alkohol'));
  smoking.enter({ rauchen: 'at0302', zigaretten: 30, raucherjahre: q(10, 'a') });
  assert.equal(smoking.values.packungsjahre.magnitude, 15);
  smoking.enter({ rauchen: 'at0300' });
  assert.equal(smoking.values.packungsjahre?.magnitude ?? null, null);
});
