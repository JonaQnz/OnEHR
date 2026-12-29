const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

// Never use an installation's configured connections for this test.
test('Mobility starter: install, export, reimport, save and query two encounters', { skip: process.env.HUB_TEST !== '1' }, async t => {
  process.env.DATABASE_URL = process.env.FORMS_TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:15482/hub_test';
  const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:18082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
  require('../../dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({
    ehrbaseUrl: base, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  const prisma = require('../../dist/db/prisma').default;
  t.after(() => prisma.$disconnect());
  const bundles = require('../../dist/services/formBundleService');
  const widgets = require('../../dist/services/dataWidgetService');
  const forms = require('../../dist/services/formSessionService');
  const compositions = require('../../dist/services/compositionSessionService');
  const tx = require('../../dist/services/clinicalTransactionService');
  const { buildMobilityBundle, target } = require('../../scripts/mobilitaet-bundle');
  const transfer = require('node:path').resolve(__dirname, '../../../../node_modules/.cache/mobility-transfer.json');
  const fromExport = process.env.HUB_TRANSFER === 'read';
  const bundle = JSON.parse(fs.readFileSync(fromExport ? transfer : target));
  if (fromExport) {
    const { validate } = await import('../../../../registry-kit/build.mjs');
    const entry = validate({ metadata: { packageId:'org.onehr.mobilitaet', author:'onEHR', description:bundle.manifest.description,
      category:'Rehabilitation', license:'Test', language:'DE' }, bundle });
    assert.equal(entry.name, 'Mobilitätsverlauf');
  }
  if (!fromExport) assert.deepEqual(JSON.parse(JSON.stringify(await buildMobilityBundle())), bundle);
  assert.doesNotMatch(JSON.stringify(bundle), /test_/i);
  const plan = await bundles.planFormBundleImport(bundle);
  assert.equal(plan.valid, true, JSON.stringify(plan.errors));
  t.diagnostic('Import: ' + JSON.stringify(plan.summary));
  if (process.env.HUB_FRESH === '1') assert.equal(plan.summary.create, 7);
  const result = await bundles.importFormBundle(bundle);
  const id = name => [...result.created, ...result.reused].find(r => r.key === bundle.manifest.items.find(i => i.name === name).key).targetId;
  const publication = await bundles.publishImportedForms(result);
  assert.equal(publication.failed, undefined, JSON.stringify(publication.failed));
  const again = await bundles.importFormBundle(bundle);
  assert.equal(again.created.length, 0, JSON.stringify(again.created));
  assert.equal(again.rootFormId, result.rootFormId);
  assert.equal(again.plan.summary.conflict, 0, JSON.stringify(again.plan.entries.filter(e => e.action === 'conflict')));
  const exported = await bundles.exportFormBundle(result.rootFormId);
  assert.deepEqual(exported.warnings, []);
  assert.equal(exported.content.templates.length, 1);
  assert.match(exported.content.templates[0].opt, /onehr_mobilitaet.v1/);
  assert.equal(exported.content.storedQueries.length, 2);
  assert.equal(exported.content.widgets.length, 2);
  assert.equal(exported.content.forms.length, 2);
  assert.equal((await bundles.planFormBundleImport(exported)).valid, true);
  if (process.env.HUB_TRANSFER === 'write') {
    fs.mkdirSync(require('node:path').dirname(transfer), {recursive:true});
    fs.writeFileSync(transfer, JSON.stringify(exported));
  }
  t.diagnostic('Export and duplicate import passed');
  const actor = { userId: 'hub-test', authMode: 'local' };
  async function patient() {
    const response = await fetch(base + '/ehr', { method:'POST', headers:{ Accept:'application/json', Prefer:'return=representation' } });
    assert.equal(response.status, 201);
    const ehrId = (await response.json()).ehr_id.value;
    const context = { ehrId, patientNamespace:'default', patientId:'hub-' + ehrId };
    await prisma.patient.create({ data:{ ...context, firstName:'Demo', lastName:'Mobilität' } });
    return context;
  }
  const context = await patient();
  const run = (name, who = context) => widgets.executeDataWidget(id(name), who);
  const chart = 'Gehstrecke in Metern', table = 'Bisherige Mobilisationen';
  assert.deepEqual((await run(chart)).rows, []);
  for (const [day, magnitude, hilfsmittel, pausen, hilfe] of [[1,35,true,2,'at0006'],[2,80,false,0,'at0005']]) {
    const parent = await compositions.startCompositionSession({ compositionFormId:result.rootFormId, ...context, mode:'create' }, actor);
    const session = await forms.createFormSession({ formId:id('Mobilisation'), ...context, mode:'create', forceNew:true,
      compositionContext:{ compositionSessionId:parent.id, blockId:'einheit' } }, actor);
    await compositions.attachCompositionChild(parent.id, 'einheit', session.id, actor);
    const current = await forms.getFormSession(session.id, actor);
    const values = { ...current.values, zeit:'2026-12-0' + day + 'T09:00', strecke:{magnitude,unit:'m'}, hilfe, pausen,
      hilfsmittel, ziel:'Ziel ' + day, notiz:'Einheit ' + day };
    await forms.patchFormSession(session.id, { values, expectedRevision:current.revision }, actor);
    const committed = await tx.commitClinicalTransaction((await tx.prepareClinicalTransaction(parent.id, actor)).id, actor);
    assert.deepEqual(committed.operations.map(o=>o.type), ['create']);
  }
  assert.deepEqual((await run(chart)).rows.map(r=>r.Meter), [80,35]);
  const history = await run(table);
  assert.equal(history.actions.formId, id('Mobilisation'));
  assert.ok(history.actions.open && history.actions.edit);
  assert.deepEqual(history.rows.map(r=>[r.Meter,r.Hilfe,r.Pausen,r.Hilfsmittel,r.Ziel,r.Notiz]), [
    [80,'Selbstständig',0,false,'Ziel 2','Einheit 2'], [35,'Mit Begleitung',2,true,'Ziel 1','Einheit 1'],
  ]);
  assert.equal(new Set(history.rows.map(r=>r.uid)).size,2);
  const latest = history.rows[0].uid;
  const parent = await compositions.startCompositionSession({ compositionFormId:result.rootFormId, ...context, mode:'create' }, actor);
  const { session: reopened } = await require('../../dist/services/formLaunchService').launchForm({
    formId:history.actions.formId, patient:{ id:context.patientId, namespace:context.patientNamespace },
    mode:'edit', load:'provider', forceNew:true, providerReference:latest,
    compositionContext:{ compositionSessionId:parent.id, blockId:'verlauf' },
  }, actor);
  assert.equal(reopened.values.strecke.unit, 'm');
  assert.equal(reopened.values.strecke.magnitude, 80);
  assert.equal(reopened.values.hilfe, 'at0005');
  assert.equal(reopened.values.hilfsmittel, false);
  assert.equal(reopened.values.pausen, 0);
  assert.equal(reopened.values.ziel, 'Ziel 2');
  const other = await patient();
  for (const name of [chart,table]) assert.deepEqual((await run(name, other)).rows, []);
});
