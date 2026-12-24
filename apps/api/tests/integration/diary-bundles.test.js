const assert = require('node:assert/strict');
const test = require('node:test');
const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:18082/ehrbase/rest/openehr/v1').replace(/\/$/, '');

test('Hub diaries on disposable EHRbase, PostgreSQL and HAPI', {skip:process.env.HUB_DIARIES !== '1'}, async t => {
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
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(__dirname,'diary-hub-'));
  process.env.DATA_DIR = dir;
  const server = await require('../support/httpServer').startTestServer();
  const auth = require('../support/testAuth').installTestAuth();
  auth.asUser(['form.execute','form.design','system.configure']);
  t.after(async () => { auth.restore(); await server.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const request = async (path,body) => {
    const response = await fetch(server.baseUrl+'/api/hub'+path,body ? {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    } : {});
    const data = await response.json();
    assert.ok(response.ok,data.error);
    return data;
  };
  const actor = { userId:'diary-test',authMode:'local' };
  const response = await fetch(base+'/ehr',{method:'POST',headers:{Accept:'application/json',Prefer:'return=representation'}});
  assert.equal(response.status,201);
  const ehrId = (await response.json()).ehr_id.value;
  const context = { ehrId, patientNamespace:'default', patientId:'diary-'+ehrId };
  await prisma.patient.create({data:{...context, firstName:'Demo',lastName:'Protokolle'}});
  for (const slug of ['trinken','schlaf']) await t.test(slug, async () => {
    const bundle = require('../../../../examples/bundles/'+slug+'/'+slug+'.json');
    const result = await bundles.importFormBundle(bundle);
    const publication = await bundles.publishImportedForms(result);
    assert.equal(publication.failed,undefined,JSON.stringify(publication.failed));
    const again = await bundles.importFormBundle(bundle);
    assert.equal(again.plan.summary.reuse,8,JSON.stringify(again.plan.entries.filter(e=>e.action!=='reuse')));
    const exported = await bundles.exportFormBundle(result.rootFormId);
    assert.deepEqual(exported.warnings,[]);
    const metadata = require('../../../../examples/bundles/'+slug+'/card.json');
    const submitted = await request('',{formId:result.rootFormId,items:exported.manifest.items,metadata});
    assert.equal(submitted.status,'pending');
    await request('/'+submitted.id+'/decision',{status:'approved',reason:''});
    const snapshot = await request('/'+submitted.id);
    assert.deepEqual(snapshot.bundle.manifest.items,exported.manifest.items);
    assert.equal((await bundles.planFormBundleImport(snapshot.bundle)).valid,true);
    const [terms] = exported.content.terminologies;
    assert.equal(terms.concepts.length,6);
    const section = exported.content.forms.find(f=>!f.isComposition);
    assert.ok(section.definition.formScript.source.includes('form.computed'));
    const drink = slug==='trinken';
    const concept = terms.concepts.find(c=>c.code===(drink?'WATER':'NOISE'));
    const coded = {value:concept.display,mappings:[{terminologyId:terms.namespace,code:concept.code,display:concept.display,match:'='}]};
    const values = drink
      ? {zeit:'2026-12-03T08:00',getraenk:coded,portion:{magnitude:150,unit:'mL'},anzahl:2,gesamt:{magnitude:300,unit:'mL'},art:'at0005',besonderheit:true,notiz:'Test'}
      : {beginn:'2026-12-02T22:00',ende:'2026-12-03T06:00',unterbrochen:true,wach:{magnitude:30,unit:'min'},dauer:{magnitude:450,unit:'min'},erholung:'at0006',faktor:coded,notiz:'Test'};
    const parent = await compositions.startCompositionSession({compositionFormId:result.rootFormId,...context,mode:'create'},actor);
    const session = await forms.createFormSession({formId:section.id,...context,mode:'create',forceNew:true,
      compositionContext:{compositionSessionId:parent.id,blockId:'eintrag'}},actor);
    await compositions.attachCompositionChild(parent.id,'eintrag',session.id,actor);
    const current = await forms.getFormSession(session.id,actor);
    await forms.patchFormSession(session.id,{values:{...current.values,...values},expectedRevision:current.revision},actor);
    const committed = await tx.commitClinicalTransaction((await tx.prepareClinicalTransaction(parent.id,actor)).id,actor);
    assert.equal(committed.status,'committed');
    const uid = committed.operations[0].resultVersionUid;
    const saved = await (await fetch(base+'/ehr/'+ehrId+'/composition/'+uid,{headers:{Accept:'application/json'}})).json();
    t.diagnostic(JSON.stringify({uid, template:saved.archetype_details?.template_id, content:saved.content?.map(c=>c.archetype_node_id)}));
    const items = saved.content[0].data.items;
    const value = code => items.find(i=>i.archetype_node_id===code).value;
    assert.equal(value('at0016').units,drink?'mL':'min');
    assert.equal(value('at0002').mappings[0].target.code_string,concept.code);
    assert.equal(value('at0002').mappings[0].target.terminology_id.value,terms.namespace);
    for (const widget of exported.content.widgets) {
      const {rows} = await widgets.executeDataWidget(widget.id,context);
      assert.equal(rows.length,1);
      assert.equal(rows[0][drink?'Milliliter':'Minuten'],drink?300:450);
      if (widget.configuration.display==='table') assert.equal(rows[0][drink?'Getraenk':'Faktor'],concept.display);
    }
  });
});
