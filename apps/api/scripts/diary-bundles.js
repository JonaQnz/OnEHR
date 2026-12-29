const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { exportFormBundle } = require('../dist/services/formBundleService');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');
const { compileFormScript } = require('../dist/scripting/formScriptCompiler');

const diaries = {
  trinken: {
    title: 'Trinkprotokoll', section: 'Trinkeintrag', category: 'Pflege', measure: 'Trinkmenge je Eintrag (mL)',
    description: 'Getränk aus der eigenen Codeliste auswählen, Portionen erfassen und die Gesamtmenge automatisch berechnen. Bei Besonderheiten öffnet sich ein Pflichtfeld.',
    label: 'Getränke', family: 'onehr-getraenke',
    codes: { WATER:'Wasser', TEA:'Tee', COFFEE:'Kaffee', JUICE:'Saft', MILK:'Milch', OTHER:'Sonstiges Getränk' },
  },
  schlaf: {
    title: 'Schlafprotokoll', section: 'Schlafeintrag', category: 'Verlauf', measure: 'Schlafdauer je Nacht (min)',
    description: 'Schlaf über Mitternacht dokumentieren, Wachphasen abziehen und die Erholung vergleichen. Eine eigene Codeliste erfasst Einflussfaktoren.',
    label: 'Einflussfaktoren', family: 'onehr-schlaffaktoren',
    codes: { NONE:'Kein bekannter Einfluss', NOISE:'Geräusche', LIGHT:'Licht', TEMP:'Raumtemperatur', INTERRUPTION:'Unterbrechung', OTHER:'Sonstiger Einfluss' },
  },
};
const version = '1.0.0';
const row = (...fields) => ({ type:'row', children:fields.map(child => ({ type:'column', spanLarge:12/fields.length,
  spanMedium:12/fields.length, spanSmall:12, children:[child] })) });
async function buildDiary(slug) {
  const d = diaries[slug], drinking = slug === 'trinken';
  const dir = join(__dirname, '../../../examples/bundles', slug);
  const template = 'onehr_' + slug + '.v1';
  const wt = JSON.parse(readFileSync(join(dir, template+'.webtemplate.json')));
  const { fields } = parseWebTemplate(wt);
  const [host, section, trend, history, measurements, notes, bundleId] =
    [1,2,3,4,5,6,7].map(n => '8d52e984-87c3-4783-9242-b39c7d130' + (drinking?'1':'2') + 'f' + n);
  const terminology = { terminologyId:d.family, label:d.label, bindingVersion:'1', status:'published',
    bindingId:'urn:onehr:valueset:'+d.family, namespace:'urn:onehr:codesystem:'+d.family };
  const concepts = Object.entries(d.codes).map(([code, display]) => ({ code, display, namespace:terminology.namespace }));
  function field(code, id, type, label, extra = {}) {
    const f = fields.find(f => f.openehrPath.includes('[at'+String(code).padStart(4,'0')+']'));
    if (!f) throw Error('Missing binding ' + code);
    const unitOptions = f.constraints?.unitOptions;
    return { type, id, name:id, label, required:f.required,
      binding:{ path:f.openehrPath, flatPath:f.flatPath, rmType:f.rmType, templateAlias:slug },
      ...(f.rmType==='DV_CODED_TEXT' && {options:f.options}),
      ...(unitOptions && { unitOptions, defaultValue:{ magnitude:null, unit:unitOptions[0].unit } }), ...extra };
  }
  const coded = field(2, drinking?'getraenk':'faktor', 'input-text', drinking?'Getränk':'Einflussfaktor', {
    codeMappings:{ enabled:true, allowMultiple:false, terminologies:[{ id:d.family, label:d.label,
      providerId:'hapi-terminology', bindingId:terminology.bindingId, bindingVersion:'1', namespace:terminology.namespace, match:'=' }] },
  });
  const note = field(15,'notiz','input-textarea','Notiz',{uiElement:'TextArea'});
  const layout = drinking ? [
    row(field(3,'zeit','input-date-time','Zeitpunkt'),coded),
    row(field(8,'portion','input-quantity','Je Portion',{required:true}),field(14,'anzahl','input-number','Portionen',{required:true,defaultValue:1})),
    row(field(16,'gesamt','input-quantity','Gesamtmenge',{readOnly:true}),field(4,'art','input-select','Trinkweise')),
    row(field(13,'besonderheit','input-boolean','Besonderheit')),row(note),
  ] : [
    row(field(3,'beginn','input-date-time','Eingeschlafen'),field(8,'ende','input-date-time','Aufgewacht')),
    row(field(13,'unterbrochen','input-boolean','Unterbrochen'),field(14,'wach','input-quantity','Wachzeit')),
    row(field(16,'dauer','input-quantity','Schlafdauer',{readOnly:true}),field(4,'erholung','input-select','Erholung')),
    row(coded),row(note),
  ];
  const archetype = wt.tree.children.find(c => c.rmType === 'EVALUATION').nodeId;
  const path = 'm/data[at0001]/items';
  const time = path+'[at0003]/value/value', value = path+'[at0016]/value/magnitude';
  const query = (id,name,columns,limit) => ({ id, packageName:'onehr_'+slug, name, description:d.title,
    query:`SELECT ${columns} FROM EHR e CONTAINS COMPOSITION c CONTAINS EVALUATION m[${archetype}] WHERE e/ehr_id/value = $ehr_id AND c/archetype_details/template_id/value = '${template}' ORDER BY ${time} DESC LIMIT ${limit}`,
    ehrbaseVersion:version, parameters:{ ehr_id:{ type:'string', required:true } }, autoload:false, enabled:true });
  const column = drinking?'Milliliter':'Minuten';
  const queries = [
    query(measurements,'verlauf',`${time} AS Zeitpunkt, ${value} AS ${column}`,100),
    query(notes,'eintraege',`c/uid/value AS uid, ${time} AS Zeitpunkt, ${path}[at0002]/value/value AS ${drinking?'Getraenk':'Faktor'}, ${value} AS ${column}, ${path}[at0004]/value/value AS ${drinking?'Trinkweise':'Erholung'}, ${path}[at0015]/value/value AS Notiz`,20),
  ];
  const widgets = [
    { id:trend,name:d.measure,enabled:true,aqlFunctionId:measurements,configuration:{display:'area',timeColumn:'Zeitpunkt',valueColumn:column,limit:100} },
    { id:history,name:d.title+' · Einträge',enabled:true,aqlFunctionId:notes,configuration:{display:'table',valueColumn:column,limit:20,
      actions:{formId:section,referenceColumn:'uid',open:true,edit:true}} },
  ];
  const blocks = [
    {id:'verlauf',type:'data',widgetId:trend,title:d.measure,display:'trend',chartType:'area',valueColumn:column,timeColumn:'Zeitpunkt',limit:100},
    {id:'eintrag',type:'form',formId:section,title:d.section,mode:'create',load:'never'},
    {id:'liste',type:'data',widgetId:history,title:widgets[1].name,display:'list',valueColumn:column,limit:20},
  ];
  const form = (id,name,children,extensions={}) => ({ id,parent_id:id,name,version,status:'published',
    canonical_json:{id,name,version,schemaVersion:'1.0',revision:0,bindings:{},locales:{},settings:{description:d.description},extensions,
      layout:{type:'form',children},sourceTemplates:children.length?[{alias:slug,id:template,version,type:'openEhrWebTemplate'}]:[]} });
  const entry = form(section,d.section,layout);
  const script = compileFormScript(entry.canonical_json,readFileSync(join(dir,slug+'.script.ts'),'utf8'));
  if (script.document.diagnostics.length) throw Error(JSON.stringify(script.document.diagnostics));
  // A rebuild of the same version must not change its item checksum.
  entry.canonical_json.formScript = { ...script.document, compiledAt:'2026-12-23T00:00:00.000Z' };
  const forms = [entry,form(host,d.title,[],{'watehr.composition':{schemaVersion:'1.0',pages:[{
    id:slug,title:d.title,blocks,layout:blocks.map(b=>({id:'layout-'+b.id,element:'block',blockId:b.id})),
  }]}})];
  const find = list => async id => list.find(item=>item.id===id) || null;
  return exportFormBundle(host,{
    sourceInstance:()=> 'onEHR', newId:()=>bundleId, now:()=>new Date('2026-12-23T00:00:00Z'),
    findForm:find(forms),findWidgetForm:find(forms),findWidget:find(widgets),findAqlFunction:find(queries),
    listStoredQueries:async()=>queries.map(q=>({name:q.packageName+'::'+q.name,q:q.query,version})),
    listCodeFunctionsInPackages:async()=>[],getWebTemplate:async()=>wt,getTemplateOpt:async()=>readFileSync(join(dir,template+'.opt.xml'),'utf8'),
    getTerminologyProvider:()=>({manage:{listTerminologies:async()=>[terminology],listConcepts:async()=>concepts}}),
    getScriptConnector:()=>undefined,
  });
}
module.exports = { diaries, buildDiary };
if (require.main === module) (async()=>{
  for (const [slug,d] of Object.entries(diaries)) {
    const bundle = await buildDiary(slug);
    const dir = join(__dirname,'../../../examples/bundles',slug);
    const raw = JSON.stringify(bundle,null,2)+'\n';
    writeFileSync(join(dir,slug+'.json'),raw);
    const a = bundle.manifest;
    const card = { source:'Mitgeliefert',packageId:'org.onehr.'+slug,name:a.name,description:a.description,category:d.category,
      language:'DE',license:'MIT; internationale openEHR-Archetypen CC BY-SA',author:'onEHR',version:a.version,lineage:a.source.lineageId,
      rootHash:a.items.find(i=>i.key===a.root).checksum,sha256:createHash('sha256').update(raw).digest('hex'),file:'' };
    writeFileSync(join(dir,'card.json'),JSON.stringify(card,null,2)+'\n');
    console.log(slug,a.items.length,bundle.warnings);
  }
})();
