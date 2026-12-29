const assert = require('node:assert/strict');
const test = require('node:test');
const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:18082/ehrbase/rest/openehr/v1').replace(/\/$/, '');

test('Clinical history packages on disposable EHRbase, PostgreSQL and HAPI', {skip:process.env.HUB_BASICS !== '1'}, async t => {
  process.env.DATABASE_URL = process.env.FORMS_TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:15482/hub_test';
  process.env.TERMINOLOGY_SERVER_URL = process.env.TERMINOLOGY_TEST_URL || 'http://127.0.0.1:18083/fhir';
  require('../../dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({
    ehrbaseUrl:base, headers:{Accept:'application/json','Content-Type':'application/json'},
  });
  const prisma = require('../../dist/db/prisma').default;
  t.after(() => prisma.$disconnect());
  const bundles = require('../../dist/services/formBundleService');
  const widgets = require('../../dist/services/dataWidgetService');
  const forms = require('../../dist/services/formSessionService');
  const compositions = require('../../dist/services/compositionSessionService');
  const tx = require('../../dist/services/clinicalTransactionService');
  await require('../../dist/plugins/pluginRegistry').loadPluginPackage('formbuilder-plugin-hapi-terminology');
  const actor = { userId:'basis-test',authMode:'local' };
  const response = await fetch(base+'/ehr',{method:'POST',headers:{Accept:'application/json',Prefer:'return=representation'}});
  assert.equal(response.status,201);
  const ehrId = (await response.json()).ehr_id.value;
  const context = { ehrId, patientNamespace:'default', patientId:'basis-'+ehrId };
  await prisma.patient.create({data:{...context, firstName:'Demo',lastName:'Protokolle'}});

  const cases = {
    allergien: ['Latex','gruppe','at0007',{reaktion:'Hautrötung',stand:'at0500'}],
    medikation: ['Testpräparat','weg','at0008',{status:'at0400',schema:'Laut Testplan'}],
    eingriffe: ['Testeingriff','gruppe','at0004',{seite:'at0601',zeitraum:'2021'}],
    familie: ['Anamnestischer Befund','beziehung','at0004',{zweig:'at0500',alter:'circa 50'}],
  };
  for (const [slug,[name,field,node,extra]] of Object.entries(cases)) await t.test(slug, async () => {
    const bundle = require('../../../../examples/bundles/'+slug+'/'+slug+'.json');
    const result = await bundles.importFormBundle(bundle);
    const publication = await bundles.publishImportedForms(result);
    assert.equal(publication.failed,undefined,JSON.stringify(publication.failed));
    const again = await bundles.importFormBundle(bundle);
    assert.equal(again.created.length,0);
    const exported = await bundles.exportFormBundle(result.rootFormId);
    assert.deepEqual(exported.warnings,[]);
    const [terms] = exported.content.terminologies;
    const concept = terms.concepts[0];
    const section = exported.content.forms.find(f=>!f.isComposition);
    const coded = {value:concept.display,mappings:[{terminologyId:terms.namespace,code:concept.code,display:concept.display,match:'='}]};
    const values = {eintrag:slug==='familie'?{value:name,mappings:[]}:name,zeit:'2026-02-01T10:00', [field]:coded,
      beginn:'2025-01-01T11:00',ende:'2025-02-01T11:00',notiz:'Detailfeld',...extra};
    const parent = await compositions.startCompositionSession({compositionFormId:result.rootFormId,...context,mode:'create'},actor);
    const session = await forms.createFormSession({formId:section.id,...context,mode:'create',forceNew:true,
      compositionContext:{compositionSessionId:parent.id,blockId:'eintrag'}},actor);
    await compositions.attachCompositionChild(parent.id,'eintrag',session.id,actor,{asNewInstance:true});
    const current = await forms.getFormSession(session.id,actor);
    await forms.patchFormSession(session.id,{values:{...current.values,...values},expectedRevision:current.revision},actor);
    const committed = await tx.commitClinicalTransaction((await tx.prepareClinicalTransaction(parent.id,actor)).id,actor);
    assert.equal(committed.status,'committed');
    const uid = committed.operations[0].resultVersionUid;
    const saved = await (await fetch(base+'/ehr/'+ehrId+'/composition/'+uid,{headers:{Accept:'application/json'}})).json();
    const items = saved.content[0].data.items;
    const value = code => items.find(i=>i.archetype_node_id===code).value;

    assert.equal(value(node).mappings[0].target.code_string,concept.code);
    assert.equal(value(node).mappings[0].target.terminology_id.value,terms.namespace);
    assert.equal(value('at0002').value,name);
    assert.ok(items.some(i=>i.value?.value==='Detailfeld'));
    const {rows} = await widgets.executeDataWidget(exported.content.widgets[0].id,context);
    assert.equal(rows.length,1);
    assert.equal(rows[0].Eintrag,name);
    assert.equal(rows[0].uid,uid);
  });
});
