'use strict';

/**
 * Plays the clinical example (examples/bundles/aufnahme) against disposable systems: import,
 * enter the case, save everything at once, and then look at the CDR itself instead of at what
 * onEHR says about it. This is the evidence behind docs/testing/contributions.md.
 *
 *   ADMISSION_PACKAGE=1 EHRBASE_TEST_URL=… FORMS_TEST_DATABASE_URL=… TERMINOLOGY_TEST_URL=… \
 *   node --test tests/integration/admission-package.test.js
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const { openScript } = require('../deploy/basis-script-runner');
const { readFormInstance } = require('../../packages/openehr-engine');

const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const database = process.env.FORMS_TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:15482/hub_test';
const terminology = process.env.TERMINOLOGY_TEST_URL || 'http://127.0.0.1:18083/fhir';
const login = `${process.env.EHRBASE_TEST_USER || 'ehrbase-user'}:${process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword'}`;
const headers = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(login).toString('base64') };
const service = (name) => require('../../apps/api/dist/services/' + name);
const bundle = require('../../examples/bundles/aufnahme/aufnahme.json');
const example = require('../../examples/bundles/aufnahme/beispielfall.json');

test('the admission example ends up in the CDR as one contribution', { skip: process.env.ADMISSION_PACKAGE !== '1' }, async (t) => {
  for (const address of [base, database, terminology]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(address).hostname), 'only local test systems');
  process.env.DATABASE_URL = database;
  process.env.TERMINOLOGY_SERVER_URL = terminology;
  service('ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({ ehrbaseUrl: base, headers: { ...headers } });
  const prisma = require('../../apps/api/dist/db/prisma').default;
  t.after(() => prisma.$disconnect());
  await require('../../apps/api/dist/plugins/pluginRegistry').loadPluginPackage('formbuilder-plugin-hapi-terminology');
  const bundles = service('formBundleService');
  const forms = service('formSessionService');
  const compositions = service('compositionSessionService');
  const transactions = service('clinicalTransactionService');
  const widgets = service('dataWidgetService');
  const { launchForm } = service('formLaunchService');
  const actor = { userId: 'dr.beispiel', authMode: 'local' };

  const cdr = async (path) => {
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, 200, `${path}: ${response.status}`);
    return response.json();
  };
  const versions = async () => (await (await fetch(base + '/query/aql', { method: 'POST', headers, body: JSON.stringify({
    q: 'SELECT c/uid/value FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr_id', query_parameters: { ehr_id: context.ehrId },
  }) })).json()).rows.map(([uid]) => uid).sort();
  /** The version as the CDR keeps it, with its own audit. */
  const versionOf = (uid) => cdr(`/ehr/${context.ehrId}/versioned_composition/${uid.split('::')[0]}/version/${encodeURIComponent(uid)}`);

  const created = await fetch(base + '/ehr', { method: 'POST', headers: { ...headers, Prefer: 'return=representation' } });
  const context = { ehrId: (await created.json()).ehr_id.value, patientNamespace: 'default' };
  context.patientId = 'aufnahme-' + context.ehrId;
  await prisma.patient.create({ data: { ...context, firstName: example.patient.firstName, lastName: example.patient.lastName } });

  const imported = await bundles.importFormBundle(bundle);
  const publication = await bundles.publishImportedForms(imported);
  assert.equal(publication.failed, undefined, JSON.stringify(publication.failed));
  assert.deepEqual((await bundles.importFormBundle(bundle)).created, [], 'a second import reuses everything');
  const { content } = await bundles.exportFormBundle(imported.rootFormId);
  const host = content.forms.find((form) => form.isComposition);
  const blocks = host.definition.extensions['watehr.composition'].pages.flatMap((page) => page.blocks);
  const coded = (key, code) => {
    const terms = content.terminologies.find((entry) => entry.concepts.some((concept) => concept.code === code) && entry.label === (key === 'gruppe' ? 'Auslösergruppen' : 'Einnahme- und Anwendungswege'));
    const { display } = terms.concepts.find((concept) => concept.code === code);
    return { value: display, mappings: [{ terminologyId: terms.namespace, code, display, match: '=' }] };
  };
  const withCodes = (values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value?.code ? coded(key, value.code) : value]));

  const begin = () => compositions.startCompositionSession({ compositionFormId: imported.rootFormId, ...context, mode: 'create', forceNew: true }, actor);
  async function fill(session, name, entries) {
    const current = await forms.getFormSession(session.id, actor);
    const script = openScript(content.forms.find((form) => form.name === name).definition);
    script.enter({ ...current.values, ...withCodes(entries) });
    await forms.patchFormSession(session.id, { values: { ...current.values, ...script.values }, expectedRevision: current.revision }, actor);
  }
  async function enter(parent, name, entries) {
    const section = content.forms.find((form) => form.name === name);
    const block = blocks.find((entry) => entry.type === 'form' && entry.formId === section.id);
    const session = await forms.createFormSession({ formId: section.id, ...context, mode: 'create', forceNew: true, compositionContext: { compositionSessionId: parent.id, blockId: block.id } }, actor);
    await compositions.attachCompositionChild(parent.id, block.id, session.id, actor, { asNewInstance: Boolean(block.manualAdd) });
    await fill(session, name, entries);
  }
  /** "Bearbeiten" in the row of a widget. */
  async function correct(parent, widgetName, reference, name, entries) {
    const widget = content.widgets.find((entry) => entry.name === widgetName);
    const block = blocks.find((entry) => entry.widgetId === widget.id);
    const { session } = await launchForm({ formId: widget.configuration.actions.formId, patient: { id: context.patientId, namespace: 'default' }, mode: 'edit', load: 'provider', forceNew: true,
      providerReference: reference, compositionContext: { compositionSessionId: parent.id, blockId: block.id } }, actor);
    await compositions.attachCompositionChild(parent.id, block.id, session.id, actor, { asNewInstance: true });
    await fill(session, name, entries);
  }
  const commit = async (parent) => transactions.commitClinicalTransaction((await transactions.prepareClinicalTransaction(parent.id, actor)).id, actor);

  let first;
  await t.test('nine documents of six templates share one contribution', async () => {
    const parent = await begin();
    for (const { formular, werte } of example.aufnahme) await enter(parent, formular, werte);
    first = await commit(parent);
    assert.equal(first.status, 'committed', JSON.stringify(first.operations));
    const documents = first.operations.map((operation) => operation.resultVersionUid);
    assert.equal(documents.length, example.aufnahme.length);
    const uids = [...documents, first.instanceVersionUid];

    const contribution = await cdr(`/ehr/${context.ehrId}/contribution/${first.contributionUid}`);
    assert.equal(contribution.uid.value, first.contributionUid);
    assert.deepEqual(contribution.versions.map((entry) => entry.id.value).sort(), [...uids].sort(), 'exactly these versions, no more');
    assert.equal(contribution.audit.committer.name, actor.userId);
    assert.ok(!Number.isNaN(Date.parse(contribution.audit.time_committed.value)));
    assert.deepEqual(await versions(), [...uids].sort());

    const templates = new Set();
    for (const uid of uids) {
      const version = await versionOf(uid);
      assert.equal(version.contribution.id.value, first.contributionUid, 'the version points back to its contribution');
      assert.equal(version.commit_audit.change_type.defining_code.code_string, '249', 'creation');
      assert.equal(version.lifecycle_state.defining_code.code_string, '532', 'complete');
      assert.equal(version.preceding_version_uid, undefined);
      templates.add(version.data.archetype_details.template_id.value);
    }
    assert.ok(templates.delete('onehr_form_instance.v1'), 'the form itself is one more document');
    assert.equal(templates.size, 6);
    const form = readFormInstance(await cdr(`/ehr/${context.ehrId}/composition/${encodeURIComponent(first.instanceVersionUid)}`));
    assert.deepEqual([form.formId, form.formName, form.checksum], [host.lineageId, host.name, host.contentChecksum]);
    assert.deepEqual(form.parts.flatMap((part) => part.document?.versionUid ?? []).sort(), [...documents].sort(), 'it names every one of them');
  });

  await t.test('the widgets show what was stored', async () => {
    const rows = async (name) => (await widgets.executeDataWidget(content.widgets.find((entry) => entry.name === name).id, context)).rows;
    assert.deepEqual((await rows('NEWS2-Verlauf')).map((row) => row.NEWS2), [example.berechnet.NEWS2]);
    assert.deepEqual((await rows('Barthel-Index · Verlauf')).map((row) => row.Punkte), [example.berechnet['Barthel-Index']]);
    assert.deepEqual((await rows('Medikationsanamnese · Verlauf')).map((row) => row.Eintrag), ['Tiotropium', 'Ramipril']);
  });

  await t.test('a correction and a new entry are the second contribution, everything else stays', async () => {
    const before = await versions();
    const [{ uid }] = (await widgets.executeDataWidget(content.widgets.find((entry) => entry.name === 'Vitalzeichen · Messungen').id, context)).rows;
    const original = await versionOf(uid);
    const parent = await begin();
    await correct(parent, 'Vitalzeichen · Messungen', uid, 'Vitalzeichen mit NEWS2', { af: { magnitude: 26, unit: '/min' } });
    await enter(parent, 'Schmerzen im Detail', { zeit: '2026-03-01T14:00', ruhe: 1 });
    const second = await commit(parent);
    assert.equal(second.status, 'committed', JSON.stringify(second.operations));
    assert.notEqual(second.contributionUid, first.contributionUid);

    const contribution = await cdr(`/ehr/${context.ehrId}/contribution/${second.contributionUid}`);
    const stored = await Promise.all(contribution.versions.map((entry) => versionOf(entry.id.value)));
    assert.equal(stored.length, 3);
    const form = stored.find((version) => version.uid.value === second.instanceVersionUid);
    const changed = stored.find((version) => version.preceding_version_uid);
    const added = stored.find((version) => version !== form && !version.preceding_version_uid);
    assert.deepEqual(readFormInstance(form.data).parts.flatMap((part) => (part.document ? [[part.outcome, part.document.versionUid]] : [])).sort(),
      [['changed', changed.uid.value], ['created', added.uid.value]]);
    assert.equal(changed.uid.value, uid.replace(/::1$/, '::2'));
    assert.equal(changed.preceding_version_uid.value, uid);
    assert.equal(changed.commit_audit.change_type.defining_code.code_string, '251', 'modification');
    assert.equal(added.commit_audit.change_type.defining_code.code_string, '249', 'creation');
    const score = changed.data.content.find((entry) => entry.archetype_node_id.includes('onehr_news2')).data.events[0].data.items.find((item) => item.archetype_node_id === 'at0004');
    assert.equal(score.value.magnitude, example.berechnet.NEWS2 + 1, 'the score follows the corrected value');

    assert.deepEqual(await versions(), [...before.filter((entry) => entry !== uid), changed.uid.value, added.uid.value, second.instanceVersionUid].sort());
    assert.deepEqual(await versionOf(uid), original, 'the first version is still there, unchanged');
    assert.equal((await cdr(`/ehr/${context.ehrId}/contribution/${first.contributionUid}`)).versions.length, example.aufnahme.length + 1);
  });

  await t.test('opening a document without changing it stores nothing', async () => {
    const before = await versions();
    const [{ uid }] = (await widgets.executeDataWidget(content.widgets.find((entry) => entry.name === 'Vitalzeichen · Messungen').id, context)).rows;
    const parent = await begin();
    await correct(parent, 'Vitalzeichen · Messungen', uid, 'Vitalzeichen mit NEWS2', {});
    const third = await commit(parent);
    assert.deepEqual([third.status, third.contributionUid, third.operations.length], ['committed', undefined, 0]);
    assert.deepEqual(await versions(), before);
  });
});
