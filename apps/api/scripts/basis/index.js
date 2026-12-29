const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseWebTemplate } = require('../../dist/parsers/webTemplateParser');
const { exportFormBundle } = require('../../dist/services/formBundleService');
const { compileFormScript } = require('../../dist/scripting/formScriptCompiler');
const catalogue = require('./catalogue.json');
const version = '1.0.0';
const stamp = '2026-12-24T00:00:00.000Z';
const root = join(__dirname, '../../../../examples/bundles');
const columns = {
  allergien: { Reaktion:6, Stand:5, Status:8 },
  medikation: { Status:4, Staerke:6, Schema:9 },
  eingriffe: { Zeitraum:7, Region:5, Seite:6 },
  familie: { Verwandtschaft:4, Zweig:5, Erkrankungsalter:6 },
};
const icd = {
  id:'http://fhir.de/CodeSystem/bfarm/icd-10-gm', label:'ICD-10-GM', match:'=', providerId:'hapi-terminology',
  bindingId:'http://fhir.de/ValueSet/bfarm/icd-10-gm', namespace:'http://fhir.de/CodeSystem/bfarm/icd-10-gm', validationPolicy:'best-effort',
};

function withChronology(form) {
  const script = compileFormScript(form, readFileSync(join(__dirname,'chronology.ts'),'utf8'));
  if (script.document.diagnostics.length) throw Error(JSON.stringify(script.document.diagnostics));
  form.formScript = { ...script.document, compiledAt: stamp };
}

function stableId(slug, role) {
  const hash = createHash('sha256').update('org.onehr.'+slug+'.'+role).digest('hex');
  return [hash.slice(0,8),hash.slice(8,12),'4'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-');
}

async function build(slug) {
  const spec = catalogue[slug];
  const dir = join(root, slug);
  const template = 'onehr_'+slug+'.v1';
  const wt = JSON.parse(readFileSync(join(dir,template+'.webtemplate.json')));
  const { fields } = parseWebTemplate(wt);
  const [host, section, widgetId, queryId, bundleId] = ['host','section','list','aql','bundle'].map(role=>stableId(slug,role));
  const family = 'onehr-'+slug;
  const terms = { terminologyId:family, label:spec.list, bindingVersion:'1', status:'published',
    bindingId:'urn:onehr:valueset:'+family, namespace:'urn:onehr:codesystem:'+family };
  const concepts = Object.entries(spec.codes).map(([code, display])=>({code,display,namespace:terms.namespace}));
  const local = { id:family,label:spec.list,providerId:'hapi-terminology',match:'=',bindingId:terms.bindingId,
    namespace:terms.namespace,bindingVersion:'1' };
  const at = n => 'at'+String(n).padStart(4,'0');
  function field([number,id,label,kind,required=false]) {
    const f = fields.find(f=>f.openehrPath.endsWith('/items['+at(number)+']/value'));
    if (!f || f.label !== label || f.required !== required) throw Error('Template mismatch: '+slug+'/'+id);
    const type = Array.isArray(kind) ? 'input-select' : kind==='date' ? 'input-date-time' : kind==='memo' ? 'input-textarea' : 'input-text';
    return { type,id,name:id,label,required,
      binding:{ path:f.openehrPath,flatPath:f.flatPath,rmType:f.rmType,templateAlias:slug },
      ...(Array.isArray(kind) && {options:f.options}),
      ...(kind==='memo' && {uiElement:'TextArea'}),
      ...(['mapping','icd'].includes(kind) && { codeMappings:{enabled:true,allowMultiple:false,terminologies:[kind==='icd'?icd:local]} }),
    };
  }
  const row = cells => ({type:'row',children:cells.map(cell=>({type:'column',spanLarge:12/cells.length,
    spanMedium:12/cells.length,spanSmall:12,children:[field(cell)]}))});
  const layout = [...spec.rows.map(row), ...Object.entries(spec.details).map(([label,rows],i)=>({
    type:'container',id:'details_'+i,label,collapsible:true,initiallyCollapsed:true,children:rows.map(row),
  }))];
  const form = (id,name,children,extensions={}) => ({id,parent_id:id,name,version,status:'published',
    canonical_json:{id,name,version,schemaVersion:'1.0',revision:0,bindings:{},locales:{},settings:{description:spec.description},
      extensions,layout:{type:'form',children},sourceTemplates:children.length?[{id:template,alias:slug,version,type:'openEhrWebTemplate'}]:[]}});
  const entry = form(section,spec.section,layout);
  withChronology(entry.canonical_json);
  const path = n => 'm/data[at0001]/items['+at(n)+']/value/value';
  const select = Object.entries({Erfasst:3,Eintrag:2,...columns[slug]}).map(([label,n])=>path(n)+' AS '+label);
  const aql = 'SELECT c/uid/value AS uid, '+select.join(', ')+' FROM EHR e CONTAINS COMPOSITION c CONTAINS EVALUATION m[openEHR-EHR-EVALUATION.onehr_'+slug+
    ".v0] WHERE e/ehr_id/value = $ehr_id AND c/archetype_details/template_id/value = '"+template+"' ORDER BY "+path(3)+' DESC LIMIT 100';
  const query = {id:queryId,packageName:'onehr_'+slug,name:'verlauf',description:spec.title,query:aql,
    ehrbaseVersion:version,parameters:{ehr_id:{type:'string',required:true}},autoload:false,enabled:true};
  const widget = {id:widgetId,name:spec.title+' · Verlauf',enabled:true,aqlFunctionId:queryId,
    configuration:{display:'table',valueColumn:'Eintrag',limit:100,actions:{formId:section,referenceColumn:'uid',open:true,edit:true}}};
  const blocks = [
    {id:'liste',type:'data',widgetId,title:widget.name,display:'list',valueColumn:'Eintrag',limit:100},
    {id:'eintrag',type:'form',formId:section,title:spec.section,mode:'create',manualAdd:true,load:'never'},
  ];
  const forms = [entry,form(host,spec.title,[],{'watehr.composition':{schemaVersion:'1.0',pages:[{
    id:slug,title:spec.title,blocks,layout:blocks.map(b=>({id:'layout-'+b.id,element:'block',blockId:b.id})),
  }]}})];
  const find = async id => forms.find(f=>f.id===id) || null;
  return exportFormBundle(host,{
    sourceInstance:()=> 'onEHR',newId:()=>bundleId,now:()=>new Date(stamp),
    findForm:find,findWidgetForm:find,findWidget:async id=>id===widgetId?widget:null,
    findAqlFunction:async id=>id===queryId?query:null,
    listStoredQueries:async()=>[{name:query.packageName+'::'+query.name,q:aql,version}],
    listCodeFunctionsInPackages:async()=>[],getWebTemplate:async()=>wt,
    getTemplateOpt:async()=>readFileSync(join(dir,template+'.opt.xml'),'utf8'),
    getTerminologyProvider:()=>({manage:{listTerminologies:async()=>[terms],listConcepts:async()=>concepts}}),
    getScriptConnector:()=>undefined,
  });
}

function card(slug,bundle,raw) {
  const {manifest:m}=bundle;
  return {source:'Mitgeliefert',packageId:'org.onehr.'+slug,name:m.name,description:m.description,
    category:catalogue[slug].category,language:'DE',license:'MIT; internationale openEHR-Archetypen CC BY-SA',author:'onEHR',
    version:m.version,lineage:m.source.lineageId,rootHash:m.items.find(i=>i.key===m.root).checksum,
    sha256:createHash('sha256').update(raw).digest('hex'),file:'',example:catalogue[slug].example};
}
module.exports = { catalogue, build, card, withChronology };
if (require.main===module) (async()=>{
  for (const slug of Object.keys(catalogue)) {
    const bundle=await build(slug);
    const raw=JSON.stringify(bundle,null,2)+'\n';
    writeFileSync(join(root,slug,slug+'.json'),raw);
    writeFileSync(join(root,slug,'card.json'),JSON.stringify(card(slug,bundle,raw),null,2)+'\n');
  }
})();
