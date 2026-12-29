'use strict';

/**
 * Imports the basic packages into a disposable onEHR database and saves real
 * documents in a disposable EHRbase. Never point this at a shared system.
 *
 *   BASIS_PACKAGES=1 EHRBASE_TEST_URL=http://127.0.0.1:58182/ehrbase/rest/openehr/v1 \
 *   FORMS_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:58432/basis_test \
 *   node --test tests/integration/basis-packages.test.js
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { openScript } = require('../deploy/basis-script-runner');

const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:58182/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const database = process.env.FORMS_TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:58432/basis_test';
const service = (name) => require('../../apps/api/dist/services/' + name);
const bundleOf = (slug) => require(`../../examples/bundles/${slug}/${slug}.json`);
const json = { Accept: 'application/json', 'Content-Type': 'application/json' };

test('basic packages on a disposable EHRbase and PostgreSQL', { skip: process.env.BASIS_PACKAGES !== '1', concurrency: true }, async (t) => {
  for (const address of [base, database]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(address).hostname), 'only local test systems');
  process.env.DATABASE_URL = database;
  // A fresh object each time: the template upload changes its headers.
  service('ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({ ehrbaseUrl: base, headers: { ...json } });
  const prisma = require('../../apps/api/dist/db/prisma').default;
  t.after(() => prisma.$disconnect());
  const bundles = service('formBundleService');
  const widgets = service('dataWidgetService');
  const forms = service('formSessionService');
  const compositions = service('compositionSessionService');
  const transactions = service('clinicalTransactionService');
  const actor = { userId: 'basis-test', authMode: 'local' };

  async function newPatient() {
    const response = await fetch(base + '/ehr', { method: 'POST', headers: { ...json, Prefer: 'return=representation' } });
    assert.equal(response.status, 201);
    const ehrId = (await response.json()).ehr_id.value;
    const context = { ehrId, patientNamespace: 'default', patientId: 'basis-' + ehrId };
    await prisma.patient.create({ data: { ...context, firstName: 'Demo', lastName: 'Basispakete' } });
    return context;
  }
  async function install(slug) {
    const result = await bundles.importFormBundle(bundleOf(slug));
    const publication = await bundles.publishImportedForms(result);
    assert.equal(publication.failed, undefined, JSON.stringify(publication.failed));
    const again = await bundles.importFormBundle(bundleOf(slug));
    assert.deepEqual(again.created, [], 'a second import must reuse everything');
    const exported = await bundles.exportFormBundle(result.rootFormId);
    assert.deepEqual(exported.warnings, []);
    return { rootFormId: result.rootFormId, content: exported.content };
  }
  const load = async (context, uid) => (await fetch(`${base}/ehr/${context.ehrId}/composition/${uid}`, { headers: json })).json();

  /** Fills in one section the way the browser does, script included. */
  async function save(pack, context, sectionName, entries) {
    const section = pack.content.forms.find((form) => form.name === sectionName);
    const host = pack.content.forms.find((form) => form.isComposition);
    const block = host.definition.extensions['watehr.composition'].pages.flatMap((page) => page.blocks).find((entry) => entry.type === 'form' && entry.formId === section.id);
    const script = openScript(section.definition);
    script.enter(entries);
    assert.deepEqual(script.problems(), []);
    const parent = await compositions.startCompositionSession({ compositionFormId: pack.rootFormId, ...context, mode: 'create' }, actor);
    const session = await forms.createFormSession({ formId: section.id, ...context, mode: 'create', forceNew: true, compositionContext: { compositionSessionId: parent.id, blockId: block.id } }, actor);
    await compositions.attachCompositionChild(parent.id, block.id, session.id, actor, { asNewInstance: Boolean(block.manualAdd) });
    const current = await forms.getFormSession(session.id, actor);
    await forms.patchFormSession(session.id, { values: { ...current.values, ...script.values }, expectedRevision: current.revision }, actor);
    const committed = await transactions.commitClinicalTransaction((await transactions.prepareClinicalTransaction(parent.id, actor)).id, actor);
    assert.equal(committed.status, 'committed', JSON.stringify(committed.operations));
    return committed.operations[0].resultVersionUid;
  }
  async function rows(pack, context, name) {
    const widget = pack.content.widgets.find((entry) => entry.name === name);
    assert.ok(widget, name);
    return (await widgets.executeDataWidget(widget.id, context)).rows;
  }
  /** Opens a stored document from the row of a widget, as "Bearbeiten" does. */
  async function reopen(pack, context, widgetName, uid) {
    const host = pack.content.forms.find((form) => form.isComposition);
    const widget = pack.content.widgets.find((entry) => entry.name === widgetName);
    const block = host.definition.extensions['watehr.composition'].pages.flatMap((page) => page.blocks).find((entry) => entry.widgetId === widget.id);
    const parent = await compositions.startCompositionSession({ compositionFormId: pack.rootFormId, ...context, mode: 'create' }, actor);
    const session = await forms.createFormSession({ formId: widget.configuration.actions.formId, ...context, mode: 'edit', forceNew: true, providerReference: uid, compositionContext: { compositionSessionId: parent.id, blockId: block.id } }, actor);
    const loaded = await forms.loadFormSessionFromProvider(session.id, 'ehrbase', actor);
    return loaded.session.values;
  }
  const entryOf = (document, archetype) => document.content.find((entry) => entry.archetype_node_id.includes('.' + archetype + '.'));

  const vitalzeichen = t.test('vitalzeichen', async (tt) => {
    const pack = await install('vitalzeichen');
    const context = await newPatient();
    const q = (magnitude, unit) => ({ magnitude, unit });
    const uid = await save(pack, context, 'Vitalzeichen mit NEWS2', {
      zeit: '2026-02-01T10:00', bewusstsein: 'at0005', rr_sys: q(105, 'mm[Hg]'), rr_dia: q(70, 'mm[Hg]'), puls: q(95, '/min'), af: q(22, '/min'),
      spo2: { numerator: 95 }, temp: q(38.4, 'Cel'), raumluft: 'false', o2_fluss: q(2, 'l/min'), groesse: q(180, 'cm'), gewicht: q(80, 'kg'), rr_ort: 'at0026', rhythmus: 'at0006',
    });
    const saved = await load(context, uid);
    const event = (name) => entryOf(saved, name).data.events[0];
    for (const entry of saved.content) assert.equal(entry.data.events[0].time.value.slice(0, 16), '2026-02-01T10:00', entry.archetype_node_id);
    assert.equal(saved.context.start_time.value.slice(0, 16), '2026-02-01T10:00');
    // 22/min 2, 95 % 1, oxygen 2, 105 mmHg 1, 95/min 1, awake 0, 38.4 °C 1
    assert.equal(event('onehr_news2').data.items.find((item) => item.archetype_node_id === 'at0004').value.magnitude, 8);
    assert.equal(event('body_mass_index').data.items[0].value.magnitude, 24.7);
    assert.equal(event('pulse_oximetry').data.items[0].value.denominator, 100);
    const inspired = event('pulse_oximetry').state.items[0];
    assert.equal(inspired.archetype_node_id, 'openEHR-EHR-CLUSTER.inspired_oxygen.v1');
    assert.equal(inspired.items.find((item) => item.archetype_node_id === 'at0057').value.value, false);

    const single = await save(pack, context, 'Blutdruck', { zeit: '2026-02-02T08:00', rr_sys: q(130, 'mm[Hg]'), rr_dia: q(85, 'mm[Hg]') });
    assert.deepEqual((await load(context, single)).content.map((entry) => entry.archetype_node_id), ['openEHR-EHR-OBSERVATION.blood_pressure.v2']);
    await save(pack, context, 'Körpertemperatur', { zeit: '2026-02-02T08:05', temp: q(37.1, 'Cel') });
    await save(pack, context, 'Atmung und Sauerstoff', { zeit: '2026-02-02T08:10', spo2: { numerator: 97 } });
    await save(pack, context, 'Puls', { zeit: '2026-02-02T08:15', puls: q(72, '/min') });
    await save(pack, context, 'Bewusstsein', { zeit: '2026-02-02T08:20', bewusstsein: 'at0006' });
    await save(pack, context, 'Größe und Gewicht', { zeit: '2026-02-02T08:25', gewicht: q(79.5, 'kg') });

    const list = await rows(pack, context, 'Vitalzeichen · Messungen');
    assert.equal(list.length, 7);
    const full = list.find((entry) => entry.uid === uid);
    tt.diagnostic(JSON.stringify(full));
    assert.deepEqual([full.RR_syst, full.RR_diast, full.Puls, full.AF, full.SpO2, full.Temperatur, full.Bewusstsein, full.NEWS2, full.Gewicht], [105, 70, 95, 22, 95, 38.4, 'Wach', 8, 80]);
    const curve = async (name, column) => (await rows(pack, context, name)).map((entry) => entry[column]);
    assert.deepEqual(await curve('Blutdruck systolisch (mmHg)', 'Systolisch'), [130, 105]);
    assert.deepEqual(await curve('Blutdruck diastolisch (mmHg)', 'Diastolisch'), [85, 70]);
    assert.deepEqual(await curve('Puls (pro Minute)', 'Puls'), [72, 95]);
    assert.deepEqual(await curve('Temperatur (°C)', 'Temperatur'), [37.1, 38.4]);
    assert.deepEqual(await curve('Atemfrequenz (pro Minute)', 'Atemfrequenz'), [22]);
    assert.deepEqual(await curve('Sauerstoffsättigung (%)', 'SpO2'), [97, 95]);
    assert.deepEqual(await curve('Gewicht (kg)', 'Gewicht'), [79.5, 80]);
    assert.deepEqual(await curve('NEWS2-Verlauf', 'NEWS2'), [8]);

    const again = await reopen(pack, context, 'Vitalzeichen · Messungen', uid);
    assert.equal(again.rr_sys.magnitude, 105);
    assert.equal(again.news2, 8);
    assert.equal(String(again.raumluft), 'false');
    assert.equal(again.spo2.numerator, 95);
  });

  const schmerz = t.test('schmerz', async () => {
    const pack = await install('schmerz');
    const context = await newPatient();
    const uid = await save(pack, context, 'Schmerzen im Detail', { zeit: '2026-02-01T10:00', ruhe: 3, belastung: 6, akzeptabel: 3, quelle: 'at1300', ort: 'Rechtes Knie', art: 'at1501',
      massnahme: 'at1901', massnahme_text: 'Bedarfsmedikation laut Plan', kontrolle: '2026-02-01T10:30', danach: 2 });
    await save(pack, context, 'Schmerzstärke kurz', { zeit: '2026-02-01T18:00', ruhe: 0 });
    assert.equal(entryOf(await load(context, uid), 'onehr_schmerz').data.events[0].time.value.slice(0, 16), '2026-02-01T10:00');
    const list = await rows(pack, context, 'Schmerz · Einträge');
    assert.deepEqual(list.map((entry) => [entry.Ruhe, entry.Belastung, entry.Ort, entry.Behandlung, entry.Danach]), [[0, null, null, null, null], [3, 6, 'Rechtes Knie', 'Medikament', 2]]);
    assert.deepEqual((await rows(pack, context, 'Schmerz in Ruhe')).map((entry) => entry.Ruhe), [0, 3]);
    assert.deepEqual((await rows(pack, context, 'Schmerz bei Belastung')).map((entry) => entry.Belastung), [6]);
    assert.equal((await reopen(pack, context, 'Schmerz · Einträge', uid)).belastung, 6);
  });

  const pflegeassessment = t.test('pflegeassessment', async (tt) => {
    const pack = await install('pflegeassessment');
    const context = await newPatient();
    const admission = { anlass: 'at0005', essen: 'at1005', transfer: 'at1105', waschen: 'at1200', toilette: 'at1305', baden: 'at1400', gehen: 'at1505', treppe: 'at1600', ankleiden: 'at1705', stuhl: 'at1810', harn: 'at1905' };
    const uid = await save(pack, context, 'Barthel-Index', { zeit: '2026-02-01T10:00', ...admission });
    await save(pack, context, 'Barthel-Index', { zeit: '2026-02-08T10:00', ...admission, anlass: 'at0007', gehen: 'at1515', transfer: 'at1115' });
    const items = entryOf(await load(context, uid), 'onehr_barthel').data.events[0].data.items;
    assert.deepEqual([items.find((item) => item.archetype_node_id === 'at0010').value.value, items.find((item) => item.archetype_node_id === 'at0010').value.symbol.value], [5, 'Braucht etwas Hilfe']);
    assert.deepEqual((await rows(pack, context, 'Barthel-Index · Einträge')).map((entry) => [entry.Anlass, entry.Punkte]), [['Entlassung', 60], ['Aufnahme', 40]]);
    const areas = await rows(pack, context, 'Barthel-Index · Bereiche im Vergleich');
    tt.diagnostic(JSON.stringify(areas.slice(0, 3)));
    assert.equal(areas.length, 20);
    assert.deepEqual(areas.filter((entry) => entry.Bereich === 'Gehen auf der Ebene').map((entry) => entry.Punkte), [15, 5]);
    assert.equal((await reopen(pack, context, 'Barthel-Index · Einträge', uid)).essen, 'at1005');

    const fallUid = await save(pack, context, 'Sturzrisiko', { sturz_zeit: '2026-02-01T11:00', einschaetzung: 'at1101', gestuerzt: 'true', schwindel: 'false', sturz_massnahmen: 'Begleitung beim Gehen' });
    const stored = entryOf(await load(context, fallUid), 'onehr_sturzrisiko').data.items;
    const answer = (at) => stored.find((item) => item.archetype_node_id === at)?.value.value;
    assert.deepEqual([answer('at0003'), answer('at0005'), answer('at0006')], [true, false, undefined], 'no is not the same as not asked');
    const [fall] = await rows(pack, context, 'Sturzrisiko · Einträge');
    assert.deepEqual([fall.Risiko, fall.Sturz_im_Vorjahr, fall.Vereinbart], ['Erhöhtes Risiko', true, 'Begleitung beim Gehen']);
    await save(pack, context, 'Hilfsmittel', { hilfsmittel_zeit: '2026-02-01T11:00', rollator: true, weitere: 'Greifhilfe' });
    const [aid] = await rows(pack, context, 'Hilfsmittel · Einträge');
    assert.deepEqual([aid.Rollator, aid.Weitere], [true, 'Greifhilfe']);
  });

  const sozialanamnese = t.test('sozialanamnese', async () => {
    const pack = await install('sozialanamnese');
    const context = await newPatient();
    await save(pack, context, 'Wohnen und Versorgung', { wohnen_zeit: '2026-02-01T10:00', wohnen: 'at0300', versorgung: 'at0402', pflegegrad: 'at0502', zugang: '2. Stock ohne Aufzug' });
    const uid = await save(pack, context, 'Tabak und Alkohol', { genuss_zeit: '2026-02-01T10:00', rauchen: 'at0301', zigaretten: 20, raucherjahre: { magnitude: 15, unit: 'a' }, rauchfrei: '2015', alkohol: 'at0802' });
    await save(pack, context, 'Beruf und Alltag', { beruf_zeit: '2026-02-01T10:00', erwerb: 'at0303', beruf: 'Schreiner', dolmetschen: 'false' });
    const [living] = await rows(pack, context, 'Wohnen und Versorgung · Stand');
    assert.deepEqual([living.Wohnsituation, living.Versorgung, living.Pflegegrad], ['Allein', 'Durch einen Pflegedienst', 'Pflegegrad 2']);
    const [smoking] = await rows(pack, context, 'Tabak und Alkohol · Stand');
    assert.deepEqual([smoking.Rauchen, smoking.Packungsjahre, smoking.Alkohol], ['Früher', 15, 'Mehrmals im Monat']);
    const [work] = await rows(pack, context, 'Beruf und Alltag · Stand');
    assert.deepEqual([work.Beruf, work.Dolmetschen], ['Schreiner', false]);
    assert.equal((await reopen(pack, context, 'Tabak und Alkohol · Stand', uid)).packungsjahre.magnitude, 15);
  });

  const kurzuebersicht = t.test('kurzuebersicht', async () => {
    const pack = await install('kurzuebersicht');
    const context = await newPatient();
    assert.deepEqual(await rows(pack, context, 'Allergien und Unverträglichkeiten'), [], 'works without the other packages');
    const started = await compositions.startCompositionSession({ compositionFormId: pack.rootFormId, ...context, mode: 'view' }, actor);
    assert.ok(started.id);
    // Documents as three existing packages write them, and a diagnosis from a form of its own.
    const fixtures = path.join(__dirname, '../../packages/openehr-engine/tests/fixtures');
    const diagnosis = { content: {
      templates: [{ id: 'test_Diagnosis.v1.1.1', opt: readFileSync(path.join(fixtures, 'test_Diagnosis.v1.1.1.opt.xml'), 'utf8'), webTemplate: require(path.join(fixtures, 'test_Diagnosis.v1.1.1.webtemplate.json')) }],
      forms: [{ name: 'Diagnose', definition: require('../fixtures/test-forms/diagnose.form.json') }],
    } };
    for (const slug of ['allergien', 'medikation', 'eingriffe', 'diagnose']) {
      const source = slug === 'diagnose' ? diagnosis : bundleOf(slug);
      const { opt, id } = source.content.templates[0];
      const upload = await fetch(base + '/definition/template/adl1.4', { method: 'POST', headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' }, body: opt });
      assert.ok(upload.ok || upload.status === 409, `${slug}: ${upload.status}`);
      const section = source.content.forms.find((form) => form.name === { allergien: 'Reaktionsanamnese', medikation: 'Medikationseintrag', eingriffe: 'Eingriffsanamnese', diagnose: 'Diagnose' }[slug]);
      const values = slug === 'diagnose' ? { diagnose: { value: 'Testdiagnose', mappings: [] } } : { eintrag: 'Test ' + slug, zeit: '2026-02-01T10:00', reaktion: 'Hautrötung', ...(slug === 'medikation' && { status: 'at0400' }) };
      const { buildCanonicalComposition } = require('openehr-engine');
      const definition = { ...section.definition, formScript: undefined };
      const known = new Set(require('../deploy/basis-script-runner').fieldsOf(definition).map((field) => field.id));
      const body = buildCanonicalComposition(definition, Object.fromEntries(Object.entries(values).filter(([key]) => known.has(key))), source.content.templates[0].webTemplate.tree, { composerName: 'basis-test' });
      const stored = await fetch(`${base}/ehr/${context.ehrId}/composition`, { method: 'POST', headers: json, body: JSON.stringify(body) });
      assert.ok(stored.ok, `${slug} ${id}: ${stored.status} ${await stored.text()}`);
    }
    assert.equal((await rows(pack, context, 'Allergien und Unverträglichkeiten'))[0].Eintrag, 'Test allergien');
    assert.equal((await rows(pack, context, 'Medikation'))[0].Eintrag, 'Test medikation');
    assert.equal((await rows(pack, context, 'Operationen und Eingriffe'))[0].Eintrag, 'Test eingriffe');
    assert.equal((await rows(pack, context, 'Diagnosen'))[0].Diagnose, 'Testdiagnose');
  });
  await Promise.all([vitalzeichen, schmerz, pflegeassessment, sozialanamnese, kurzuebersicht]);
});
