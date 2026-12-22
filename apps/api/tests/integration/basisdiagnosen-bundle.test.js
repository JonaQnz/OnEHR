const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');

// The shipped bundle "Basisdiagnosen" from the file to the stored documents,
// on a real database and a real EHRbase. Both must be disposable.
const databaseUrl = process.env.FORMS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : 'FORMS_TEST_DATABASE_URL is not set';
if (databaseUrl) process.env.DATABASE_URL = databaseUrl;
const baseUrl = (process.env.EHRBASE_TEST_URL || 'http://localhost:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const auth = { username: process.env.EHRBASE_TEST_USER || 'ehrbase-user', password: process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword' };
const actor = { userId: 'bundle-test', authMode: 'local' };
const CASE = 'F-2026-17';
let services;
let bundle;

const cdr = async (method, path) => (await fetch(`${baseUrl}${path}`, {
  method, headers: { Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`, Accept: 'application/json', Prefer: 'return=representation' },
})).json();

test.before(async () => {
  if (skip) return;
  require('../../dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({
    ehrbaseUrl: baseUrl, auth, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  services = {
    prisma: require('../../dist/db/prisma').default,
    bundles: require('../../dist/services/formBundleService'),
    lifecycle: require('../../dist/services/formLifecycleService'),
    widgets: require('../../dist/services/dataWidgetService'),
    launch: require('../../dist/services/formLaunchService').launchForm,
    forms: require('../../dist/services/formSessionService'),
    compositions: require('../../dist/services/compositionSessionService'),
    transactions: require('../../dist/services/clinicalTransactionService'),
  };
  bundle = JSON.parse(readFileSync(require('../../scripts/basisdiagnosen-bundle').target, 'utf8'));
  // What an earlier run of this test imported.
  const { prisma } = services;
  for (const { lineageId } of bundle.content.forms) await prisma.form.deleteMany({ where: { canonical_json: { path: ['extensions', services.bundles.BUNDLE_ORIGIN_EXTENSION_KEY, 'sourceLineageId'], equals: lineageId } } });
  await prisma.dataWidget.deleteMany({ where: { name: 'Basisdiagnosen' } });
  await prisma.aqlFunction.deleteMany({ where: { packageName: 'basisdiagnosen' } });
});
test.after(() => services?.prisma.$disconnect());

test('the shipped bundle works from import to the stored documents', { skip }, async (t) => {
  const { prisma, bundles, lifecycle, widgets, launch, forms, compositions, transactions } = services;
  const actions = (plan) => Object.fromEntries(plan.entries.filter((entry) => ['form', 'composition', 'widget'].includes(entry.type)).map((entry) => [entry.name, entry.action]));
  let result;
  const idOf = (name) => [...result.created, ...result.reused].find((entry) => entry.key === bundle.manifest.items.find((item) => item.name === name && item.type !== 'stored-query').key).targetId;

  await t.test('imports and publishes the sections before the form around them', async () => {
    result = await bundles.importFormBundle(bundle);
    assert.deepEqual(actions(result.plan), { Basisdiagnose: 'create', Aufnahmediagnose: 'create', Basisdiagnosen: 'create', 'Aufnahme mit Basisdiagnosen': 'create' });
    const publication = await bundles.publishImportedForms(result);
    assert.equal(publication.failed, undefined, JSON.stringify(publication.failed));
    assert.equal(publication.published.length, 3);
    assert.equal(publication.published.at(-1).name, 'Aufnahme mit Basisdiagnosen');
  });

  await t.test('importing it again changes nothing, even after a section got a new version', async () => {
    const reuse = { Basisdiagnose: 'reuse', Aufnahmediagnose: 'reuse', Basisdiagnosen: 'reuse', 'Aufnahme mit Basisdiagnosen': 'reuse' };
    assert.deepEqual(actions(await bundles.planFormBundleImport(bundle)), reuse);
    const draft = await lifecycle.createDraftFromVersion(idOf('Basisdiagnose'));
    assert.equal((await bundles.planFormBundleImport(bundle)).entries.find((entry) => entry.name === 'Basisdiagnose').targetId, idOf('Basisdiagnose'));
    await lifecycle.publishFormVersion(draft.id);
    assert.deepEqual(actions(await bundles.planFormBundleImport(bundle)), reuse);
  });

  const ehrId = (await cdr('POST', '/ehr')).ehr_id.value;
  const patientId = `B-${ehrId}`;
  await prisma.patient.create({ data: { patientId, patientNamespace: 'default', ehrId, firstName: 'Test', lastName: 'Test' } });
  const list = (encounterId) => widgets.executeDataWidget(idOf('Basisdiagnosen'), { patientId, patientNamespace: 'default', ehrId, ...(encounterId ? { encounterId } : {}) });
  const open = async () => {
    const { id } = await compositions.startCompositionSession({ compositionFormId: idOf('Aufnahme mit Basisdiagnosen'), patientId, patientNamespace: 'default', mode: 'create' }, actor);
    const start = async (blockId, request, values) => {
      const { session } = await launch({ patient: { id: patientId, namespace: 'default' }, load: 'never', forceNew: true, compositionContext: { compositionSessionId: id, blockId }, ...request }, actor);
      await compositions.attachCompositionChild(id, blockId, session.id, actor, { asNewInstance: true });
      if (!values) return session;
      const current = await forms.getFormSession(session.id, actor);
      return forms.patchFormSession(session.id, { values: { ...current.values, ...values }, expectedRevision: current.revision }, actor);
    };
    return { start, save: async () => transactions.commitClinicalTransaction((await transactions.prepareClinicalTransaction(id, actor)).id, actor) };
  };
  const formOf = async (action) => { const { actions: offered } = await list(CASE); return action === 'take' ? offered.take.formId : offered.formId; };

  await t.test('two known diagnoses are entered from the widget', async () => {
    const form = await open();
    await form.start('basisdiagnosen', { formId: await formOf('create'), mode: 'create' }, { diagnose: 'Diabetes mellitus Typ 2', status: 'at0026', sicherheit: 'at0076', beginn: '2015-04-01T00:00' });
    await form.start('basisdiagnosen', { formId: await formOf('create'), mode: 'create' }, { diagnose: 'Asthma bronchiale', status: 'at0027' });
    assert.deepEqual((await form.save()).operations.map((op) => op.type), ['create', 'create']);
    const { rows } = await list();
    assert.deepEqual(rows.map((row) => [row.Diagnose, row.Status, row.Sicherheit, row.Aufnahmediagnose, row.Fall]), [
      ['Asthma bronchiale', 'Inactive', null, null, null], ['Diabetes mellitus Typ 2', 'Active', 'Confirmed', null, null],
    ]);
    assert.match(rows[1].Beginn, /^2015-04-01T00:00/);
  });

  await t.test('without a case taking over is locked, everything else is not', async () => {
    assert.match((await list()).actions.takeUnavailable, /Fall ausgewählt/);
    assert.equal((await list()).actions.unavailable, undefined);
    assert.equal((await list(CASE)).actions.takeUnavailable, undefined);
  });

  await t.test('one diagnosis is changed, one taken over and one entered anew in a single contribution', async () => {
    const [asthma, diabetes] = (await list()).rows;
    const form = await open();
    await form.start('basisdiagnosen', { formId: await formOf('edit'), mode: 'edit', load: 'provider', providerReference: asthma.uid }, { status: 'at0026' });
    const taken = await form.start('basisdiagnosen', { formId: await formOf('take'), mode: 'create', takeFrom: diabetes.uid, encounterId: CASE });
    assert.deepEqual(taken.values, { diagnose: 'Diabetes mellitus Typ 2', sicherheit: 'at0076', aufnahmediagnose: 'at0108', fallnummer: CASE });
    await form.start('aufnahmediagnose', { formId: await formOf('take'), mode: 'create' }, { diagnose: 'Pneumonie', aufnahmediagnose: 'at0108', fallnummer: CASE });
    const saved = await form.save();
    assert.equal(saved.status, 'committed');
    assert.deepEqual(saved.operations.map((op) => op.type).sort(), ['create', 'create', 'modification']);
    assert.ok(saved.contributionUid);
    const { rows } = await list();
    assert.deepEqual(rows.map((row) => [row.Diagnose, row.Status, row.Aufnahmediagnose, row.Fall, row.uid.split('::').at(-1)]).sort(), [
      ['Asthma bronchiale', 'Active', null, null, '2'],
      ['Diabetes mellitus Typ 2', 'Active', null, null, '1'],
      ['Diabetes mellitus Typ 2', null, 'Yes', CASE, '1'],
      ['Pneumonie', null, 'Yes', CASE, '1'],
    ].sort());
  });

  await t.test('a newer package updates the section in place and the widget opens it', async () => {
    const { id, lineageId } = bundle.content.forms.find((form) => form.name === 'Basisdiagnose');
    // On the source, a new version is a row of its own in the same lineage.
    const newer = JSON.parse(JSON.stringify(bundle).replaceAll(id, `${id}-2`));
    Object.assign(newer.content.forms.find((form) => form.name === 'Basisdiagnose'), { lineageId, version: '1.1.0' });
    const entries = new Map(Object.values(newer.content).flat().map((entry) => [entry.key, entry]));
    for (const item of newer.manifest.items) item.checksum = bundles.checksumOf(entries.get(item.key));

    const before = await prisma.form.findUnique({ where: { id: idOf('Basisdiagnose') } });
    const update = await bundles.importFormBundle(newer);
    assert.deepEqual(actions(update.plan), { Basisdiagnose: 'create', Aufnahmediagnose: 'reuse', Basisdiagnosen: 'reuse', 'Aufnahme mit Basisdiagnosen': 'reuse' });
    assert.equal((await bundles.publishImportedForms(update)).failed, undefined);
    const [created] = update.created;
    assert.equal((await prisma.form.findUnique({ where: { id: created.targetId } })).parent_id, before.parent_id);
    assert.equal(await formOf('edit'), created.targetId);
    assert.equal(await prisma.dataWidget.count({ where: { name: 'Basisdiagnosen' } }), 1);
  });
});
