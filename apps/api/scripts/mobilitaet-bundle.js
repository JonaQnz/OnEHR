// Rebuild with the normal OnEHR exporter after building the API.
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { exportFormBundle } = require('../dist/services/formBundleService');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');

const dir = join(__dirname, '../../../examples/bundles/mobilitaet');
const target = join(dir, 'mobilitaet.json');
const template = 'onehr_mobilitaet.v1';
const version = '1.0.0';
const [host, section, trend, history, distances, notes, bundleId] =
  [1,2,3,4,5,6,7].map(n => '8d52e984-87c3-4783-9242-b39c7d1300f' + n);
const description = 'Gehstrecke in Metern, Unterstützung und Pausen dokumentieren. Frühere Einheiten vergleichen und das nächste Ziel festhalten.';

const path = 'm/data[at0001]/items';
const time = path + '[at0003]/value/value';
const metres = path + '[at0008]/value/magnitude';
const from = `FROM EHR e CONTAINS COMPOSITION c CONTAINS EVALUATION m[openEHR-EHR-EVALUATION.onehr_mobility.v0]
WHERE e/ehr_id/value = $ehr_id AND c/archetype_details/template_id/value = '${template}'`;
const query = (id, name, columns, limit) => ({
  id, packageName: 'onehr_mobilitaet', name, description: name,
  query: `SELECT ${columns} ${from} ORDER BY ${time} DESC LIMIT ${limit}`,
  ehrbaseVersion: version, parameters: { ehr_id: { type: 'string', required: true } }, autoload: false, enabled: true,
});
const queries = [
  query(distances, 'gehstrecke', `${time} AS Zeitpunkt, ${metres} AS Meter`, 100),
  query(notes, 'einheiten', `c/uid/value AS uid, ${time} AS Zeitpunkt, ${metres} AS Meter,
    ${path}[at0004]/value/value AS Hilfe, ${path}[at0014]/value/magnitude AS Pausen,
    ${path}[at0013]/value/value AS Hilfsmittel, ${path}[at0002]/value/value AS Ziel,
    ${path}[at0015]/value/value AS Notiz`, 20),
];
const widgets = [
  { id: trend, name: 'Gehstrecke in Metern', enabled: true, aqlFunctionId: distances,
    configuration: { display: 'line', valueColumn: 'Meter', timeColumn: 'Zeitpunkt', limit: 100 } },
  { id: history, name: 'Bisherige Mobilisationen', enabled: true, aqlFunctionId: notes,
    configuration: { display: 'table', valueColumn: 'Ziel', limit: 20,
      actions: { formId: section, referenceColumn: 'uid', open: true, edit: true, create: false } } },
];
function row(...fields) {
  return { type: 'row', children: fields.map(child => ({ type: 'column', spanLarge: 12 / fields.length,
    spanMedium: 12 / fields.length, spanSmall: 12, children: [child] })) };
}
async function buildMobilityBundle() {
  const wt = JSON.parse(readFileSync(join(dir, template + '.webtemplate.json'), 'utf8'));
  const { fields } = parseWebTemplate(wt);
  const field = (code, name, type, label, extra = {}) => {
    const f = fields.find(f => f.openehrPath.includes('[' + code + ']'));
    if (!f) throw Error('Missing binding ' + code);
    return { type, id: name, name, label, required: f.required,
      binding: { path: f.openehrPath, flatPath: f.flatPath, rmType: f.rmType, templateAlias: 'mobilitaet' },
      ...(f.rmType === 'DV_CODED_TEXT' && { options: f.options }),
      ...(f.constraints?.unitOptions && { unitOptions: f.constraints.unitOptions }), ...extra };
  };
  const blocks = [
    { id: 'strecke', type: 'data', widgetId: trend, title: widgets[0].name, display: 'trend', chartType: 'line', valueColumn: 'Meter', timeColumn: 'Zeitpunkt', limit: 100 },
    { id: 'einheit', type: 'form', formId: section, title: 'Neue Mobilisation', mode: 'create', load: 'never' },
    { id: 'verlauf', type: 'data', widgetId: history, title: widgets[1].name, display: 'list', valueColumn: 'Ziel', limit: 20 },
  ];
  const form = (id, name, children, extensions = {}) => ({
    id, parent_id: id, name, version, status: 'published',
    canonical_json: { name, version, schemaVersion: '1.0', revision: 0, bindings: {}, locales: {},
      settings: { description }, extensions, layout: { type: 'form', children },
      sourceTemplates: children.length ? [{ alias: 'mobilitaet', id: template, version, type: 'openEhrWebTemplate' }] : [] },
  });
  const forms = [
    form(section, 'Mobilisation', [
      row(field('at0003','zeit','input-date-time','Zeitpunkt'), field('at0008','strecke','input-quantity','Gehstrecke', { required: true, defaultValue: { magnitude: null, unit: 'm' } })),
      row(field('at0004','hilfe','input-select','Unterstützung'), field('at0014','pausen','input-number','Anzahl der Pausen')),
      row(field('at0013','hilfsmittel','input-boolean','Hilfsmittel genutzt')),
      row(field('at0015','notiz','input-textarea','Verlaufsnotiz', { uiElement: 'TextArea' })),
      row(field('at0002','ziel','input-text','Nächstes Ziel')),
    ]),
    form(host, 'Mobilitätsverlauf', [], { 'watehr.composition': { schemaVersion: '1.0', pages: [{
      id: 'mobilitaet', title: 'Mobilität', blocks, layout: blocks.map(b => ({ id: 'layout-' + b.id, element: 'block', blockId: b.id })),
    }] } }),
  ];
  const find = list => async id => list.find(item => item.id === id) || null;
  return exportFormBundle(host, {
    sourceInstance: () => 'onEHR', newId: () => bundleId, now: () => new Date('2026-12-23T00:00:00Z'),
    findForm: find(forms), findWidgetForm: find(forms), findWidget: find(widgets), findAqlFunction: find(queries),
    listStoredQueries: async () => queries.map(q => ({ name: q.packageName + '::' + q.name, q: q.query, version })),
    listCodeFunctionsInPackages: async () => [], getWebTemplate: async () => wt,
    getTemplateOpt: async () => readFileSync(join(dir, template + '.opt.xml'), 'utf8'),
    getTerminologyProvider: () => undefined, getScriptConnector: () => undefined,
  });
}
module.exports = { buildMobilityBundle, target };
if (require.main === module) buildMobilityBundle().then(bundle => {
  writeFileSync(target, JSON.stringify(bundle, null, 2) + '\n');
  console.log(bundle.manifest.items.map(item => item.name), bundle.warnings);
});
