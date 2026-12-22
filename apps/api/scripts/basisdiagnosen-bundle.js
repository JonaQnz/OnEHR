/**
 * Builds the shipped form bundle "Basisdiagnosen"
 * (examples/bundles/basisdiagnosen.json) with the regular exporter, from the
 * definitions below. Ids are fixed: a later edition of the bundle becomes a
 * new version of the forms somebody imported before.
 *
 *   npm run build --workspace=api && npm run bundle:basisdiagnosen --workspace=api
 */
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { exportFormBundle } = require('../dist/services/formBundleService');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');

const root = join(__dirname, '../../..');
const target = join(root, 'examples/bundles/basisdiagnosen.json');
const templates = join(root, 'packages/openehr-engine/tests/fixtures');
const VERSION = '1.0.0';
const TEMPLATE = 'vg_Diagnosis.v1.1.1';
const ALIAS = 'vg_diagnosis.v1.1.1';
const id = (part) => `ba515d1a-0000-4000-8000-00000000000${part}`;
const [BASE, ADMISSION, HOST, WIDGET, QUERY, BUNDLE] = [1, 2, 3, 4, 5, 6].map(id);

function definitions(webTemplate) {
  const fields = new Map(parseWebTemplate(webTemplate).fields.map((field) => [field.flatPath, field]));
  const field = (fieldId, path, type, label, extra = {}) => {
    const source = fields.get(`${ALIAS}/${path}`);
    if (!source) throw new Error(`${TEMPLATE} has no field ${path}`);
    return {
      type, id: fieldId, name: fieldId, label,
      ...(type === 'input-select' ? { options: source.options } : {}),
      binding: { path: source.openehrPath, flatPath: source.flatPath, rmType: source.rmType, templateAlias: ALIAS },
      ...extra,
    };
  };
  const row = (...children) => ({
    type: 'row',
    children: children.map((child) => ({ type: 'column', spanLarge: 12 / children.length, spanMedium: 12 / children.length, spanSmall: 12, children: [child] })),
  });
  const primary = 'primary_diagnosis';
  const name = () => field('diagnose', `${primary}/problem_diagnosis_name`, 'input-text', 'Diagnose', { required: true });
  const certainty = () => field('sicherheit', `${primary}/diagnostic_certainty`, 'input-select', 'Diagnosesicherheit');
  const comment = () => field('kommentar', `${primary}/comment`, 'input-textarea', 'Kommentar', { uiElement: 'TextArea' });
  const form = (formId, title, description, layout, extensions = {}) => ({
    id: formId, parent_id: formId, name: title, version: VERSION, status: 'published',
    canonical_json: {
      name: title, version: VERSION, schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: { description }, extensions,
      sourceTemplates: layout.length ? [{ alias: ALIAS, id: TEMPLATE, version: '1.1.1', type: 'openEhrWebTemplate' }] : [],
      layout: { type: 'form', children: layout },
    },
  });
  return [
    form(BASE, 'Basisdiagnose', 'Eine Diagnose der Problemliste. Jede Diagnose ist ein eigenes Dokument.', [
      row(name()),
      row(field('status', `${primary}/problem_diagnosis_qualifier/active_inactive`, 'input-select', 'Status'), certainty()),
      row(field('beginn', `${primary}/date_time_of_onset`, 'input-date-time', 'Beginn')),
      row(comment()),
    ]),
    form(ADMISSION, 'Aufnahmediagnose', 'Eine Diagnose dieses Falls, neu erfasst oder aus den Basisdiagnosen übernommen.', [
      row(name()),
      row(field('aufnahmediagnose', `${primary}/problem_diagnosis_qualifier/admission_diagnosis/coded_text_value`, 'input-select', 'Aufnahmediagnose', { required: true, defaultValue: 'at0108' }), certainty()),
      row(field('fallnummer', 'context/case_identification/case_identifier', 'input-text', 'Fallnummer')),
      row(comment()),
    ]),
    form(HOST, 'Aufnahme mit Basisdiagnosen', 'Basisdiagnosen ansehen, pflegen und als Aufnahmediagnose übernehmen. Alles wird gemeinsam gespeichert.', [], {
      'watehr.composition': {
        schemaVersion: '1.0',
        pages: [{
          id: 'diagnosen', title: 'Diagnosen',
          blocks: [
            { id: 'basisdiagnosen', type: 'data', title: 'Basisdiagnosen', widgetId: WIDGET, display: 'list' },
            { id: 'aufnahmediagnose', type: 'form', formId: ADMISSION, title: 'Aufnahmediagnose', mode: 'create', manualAdd: true },
          ],
          layout: ['basisdiagnosen', 'aufnahmediagnose'].map((blockId) => ({ id: `layout-${blockId}`, element: 'block', blockId })),
        }],
      },
    }),
  ];
}

// Admission diagnoses are listed as well, with their role and case: EHRbase
// cannot exclude documents by a field that may be missing (no EXISTS).
const DIAGNOSIS = 'd/data[at0001]';
const QUALIFIER = `${DIAGNOSIS}/items[openEHR-EHR-CLUSTER.problem_qualifier.v2]`;
const AQL = [
  'SELECT c/uid/value AS uid,',
  `${DIAGNOSIS}/items[at0002]/value/value AS Diagnose,`,
  `${QUALIFIER}/items[at0003]/value/value AS Status,`,
  `${DIAGNOSIS}/items[at0073]/value/value AS Sicherheit,`,
  `${DIAGNOSIS}/items[at0077]/value/value AS Beginn,`,
  `${QUALIFIER}/items[at0073]/value/value AS Aufnahmediagnose,`,
  'c/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case_identification.v0]/items[at0001]/value/value AS Fall',
  'FROM EHR e CONTAINS COMPOSITION c CONTAINS EVALUATION d[openEHR-EHR-EVALUATION.problem_diagnosis.v1]',
  `WHERE e/ehr_id/value = $ehr_id AND c/archetype_details/template_id/value = '${TEMPLATE}' AND d/name/value = 'primary diagnosis'`,
  `ORDER BY ${DIAGNOSIS}/items[at0002]/value/value`,
].join(' ');

const query = {
  id: QUERY, packageName: 'basisdiagnosen', name: 'liste', description: 'Alle Diagnosen einer Person, je Dokument die Hauptdiagnose.',
  query: AQL, ehrbaseVersion: VERSION, parameters: { ehr_id: { type: 'string', required: true } }, autoload: false, enabled: true,
};
const widget = {
  id: WIDGET, name: 'Basisdiagnosen', description: 'Diagnosen ansehen, ergänzen, bearbeiten und als Aufnahmediagnose übernehmen.', aqlFunctionId: QUERY, enabled: true,
  configuration: {
    display: 'table', valueColumn: 'Diagnose', limit: 100,
    actions: {
      formId: BASE, referenceColumn: 'uid', create: true, open: true, edit: true,
      take: {
        formId: ADMISSION,
        fields: [
          { to: 'diagnose', from: 'diagnose' },
          { to: 'sicherheit', from: 'sicherheit' },
          { to: 'aufnahmediagnose', value: 'at0108' },
          { to: 'fallnummer', fromCase: true },
        ],
      },
    },
  },
};

async function buildBasisdiagnosenBundle() {
  const webTemplate = JSON.parse(readFileSync(join(templates, `${TEMPLATE}.webtemplate.json`), 'utf8'));
  const forms = new Map(definitions(webTemplate).map((row) => [row.id, row]));
  return exportFormBundle(HOST, {
    sourceInstance: () => 'onEHR',
    now: () => new Date('2026-12-23T00:00:00.000Z'),
    newId: () => BUNDLE,
    findForm: async (formId) => forms.get(formId) || null,
    findWidgetForm: async (formId) => forms.get(formId) || null,
    findWidget: async (widgetId) => (widgetId === WIDGET ? widget : null),
    findAqlFunction: async (queryId) => (queryId === QUERY ? query : null),
    listStoredQueries: async () => [{ name: 'basisdiagnosen::liste', q: AQL, version: VERSION }],
    listCodeFunctionsInPackages: async () => [],
    getWebTemplate: async () => webTemplate,
    getTemplateOpt: async () => readFileSync(join(templates, `${TEMPLATE}.opt.xml`), 'utf8'),
    getTerminologyProvider: () => undefined,
    getScriptConnector: () => undefined,
  });
}

module.exports = { buildBasisdiagnosenBundle, target };

if (require.main === module) {
  buildBasisdiagnosenBundle().then((bundle) => {
    writeFileSync(target, `${JSON.stringify(bundle, null, 1)}\n`);
    console.log(`${bundle.manifest.items.length} items written to ${target}`);
  });
}
