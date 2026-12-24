/**
 * Builds the shipped form bundle "Diagnosen"
 * (examples/bundles/basisdiagnosen.json and its Hub card) with the regular exporter, from the
 * definitions below. Ids are fixed: a later edition of the bundle becomes a
 * new version of the forms somebody imported before.
 *
 *   npm run build --workspace=api && npm run bundle:basisdiagnosen --workspace=api
 */
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { exportFormBundle } = require('../dist/services/formBundleService');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');

const root = join(__dirname, '../../..');
const target = join(root, 'examples/bundles/basisdiagnosen.json');
const templates = join(root, 'packages/openehr-engine/tests/fixtures');
const cardTarget = join(root, 'examples/bundles/basisdiagnosen.card.json');
const VERSION = '1.2.0';
const TEMPLATE = 'vg_Diagnosis.v1.1.1';
const ALIAS = 'vg_diagnosis.v1.1.1';
const id = (part) => `ba515d1a-0000-4000-8000-00000000000${part}`;
const [BASE, ADMISSION, HOST, WIDGET, QUERY, BUNDLE, PRINCIPAL, SECONDARY, SUSPECTED, CHRONIC, PAST] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 'a', 'b'].map(id);

const COMPLICATION = id('c');
const { withChronology } = require('./basis');
const DESCRIPTION = 'Acht Bausteine für Basis-, Aufnahme-, Haupt-, Neben-, Verdachts- und Dauerdiagnosen, Komplikationen und frühere Erkrankungen. Mit Diagnoseliste, optionaler ICD-10-GM-Suche und aufklappbaren Details zu Befund, Verlauf und Fall.';
const section = (blockId, formId, title) => ({ id: blockId, type: 'form', formId, title, mode: 'create', manualAdd: true });
const page = (pageId, title, blocks) => ({ id: pageId, title, blocks, layout: blocks.map(({ id: blockId }) => ({ id: `layout-${blockId}`, element: 'block', blockId })) });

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
  const qualifier = `${primary}/problem_diagnosis_qualifier`;
  // Only a reference: ICD-10-GM is not part of the package. 'best-effort'
  // keeps the sections usable until somebody uploads it.
  const icd = {
    enabled: true, allowMultiple: true,
    terminologies: [{
      id: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', label: 'ICD-10-GM', match: '=', providerId: 'hapi-terminology',
      bindingId: 'http://fhir.de/ValueSet/bfarm/icd-10-gm', namespace: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', validationPolicy: 'best-effort',
    }],
  };
  const name = () => field('diagnose', `${primary}/problem_diagnosis_name`, 'input-text', 'Diagnose', { required: true, codeMappings: icd });
  const choice = (fieldId, path, label, extra) => field(fieldId, path, 'input-select', label, extra);
  const date = (fieldId, path, label) => field(fieldId, `${primary}/${path}`, 'input-date-time', label);
  const certainty = (extra) => choice('sicherheit', `${primary}/diagnostic_certainty`, 'Diagnosesicherheit', extra);
  const status = (extra) => choice('status', `${qualifier}/active_inactive`, 'Status', extra);
  const severity = () => choice('schweregrad', `${primary}/severity`, 'Schweregrad');
  const site = () => field('lokalisation', `${primary}/body_site`, 'input-text', 'Lokalisation');
  const onset = (label = 'Beginn') => date('beginn', 'date_time_of_onset', label);
  const end = () => date('ende', 'date_time_of_resolution', 'Ende');
  const caseNumber = () => field('fallnummer', 'context/case_identification/case_identifier', 'input-text', 'Fallnummer');
  const comment = (label = 'Kommentar') => field('kommentar', `${primary}/comment`, 'input-textarea', label, { uiElement: 'TextArea' });
  const ofCase = (category) => [
    row(name()),
    row(choice('kategorie', `${qualifier}/diagnostic_category`, 'Diagnoseart', { required: true, defaultValue: category }), certainty()),
    row(severity(), site()),
    row(onset(), caseNumber()),
    row(comment()),
  ];
  const form = (formId, title, description, layout, extensions = {}) => ({
    id: formId, parent_id: formId, name: title, version: VERSION, status: 'published',
    canonical_json: {
      name: title, version: VERSION, schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: { description }, extensions,
      sourceTemplates: layout.length ? [{ alias: ALIAS, id: TEMPLATE, version: '1.1.1', type: 'openEhrWebTemplate' }] : [],
      layout: { type: 'form', children: layout },
    },
  });
  const forms = [
    form(BASE, 'Basisdiagnose', 'Eine Diagnose der Problemliste. Jede Diagnose ist ein eigenes Dokument.', [
      row(name()),
      row(status(), certainty()),
      row(severity(), site()),
      row(onset(), end()),
      row(comment()),
    ]),
    form(ADMISSION, 'Aufnahmediagnose', 'Eine Diagnose dieses Falls, neu erfasst oder aus den Basisdiagnosen übernommen.', [
      row(name()),
      row(choice('aufnahmediagnose', `${qualifier}/admission_diagnosis/coded_text_value`, 'Aufnahmediagnose', { required: true, defaultValue: 'at0108' }), certainty()),
      row(caseNumber()),
      row(comment()),
    ]),
    form(PRINCIPAL, 'Hauptdiagnose', 'Die Hauptdiagnose eines Falls.', ofCase('at0064')),
    form(SECONDARY, 'Nebendiagnose', 'Eine Nebendiagnose eines Falls. Für mehrere den Abschnitt mehrfach hinzufügen.', ofCase('at0066')),
    form(COMPLICATION, 'Komplikation', 'Eine als Komplikation eingeordnete Diagnose.', ofCase('at0076')),
    form(SUSPECTED, 'Verdachtsdiagnose', 'Eine vermutete, noch nicht bestätigte Diagnose.', [
      row(name()),
      row(certainty({ required: true, defaultValue: 'at0074' }), date('festgestellt', 'date_time_clinically_recognised', 'Verdacht seit')),
      row(comment('Begründung')),
    ]),
    form(CHRONIC, 'Dauerdiagnose', 'Eine chronische Erkrankung mit ihrem aktuellen Stand.', [
      row(name()),
      row(choice('verlauf', `${qualifier}/course_label`, 'Verlauf', { required: true, defaultValue: 'at0079' }), status({ defaultValue: 'at0026' })),
      row(choice('kontrolle', `${qualifier}/level_of_control`, 'Einstellung'), severity()),
      row(onset('Bekannt seit')),
      row(comment()),
    ]),
    form(PAST, 'Frühere Erkrankung', 'Eine abgeschlossene Erkrankung aus der Vorgeschichte.', [
      row(name()),
      row(choice('zeitbezug', `${qualifier}/current_past`, 'Zeitbezug', { required: true, defaultValue: 'at0061' }), site()),
      row(onset(), end()),
      row(comment()),
    ]),
    form(HOST, 'Diagnosen', DESCRIPTION, [], {
      'watehr.composition': {
        schemaVersion: '1.0',
        pages: [
          page('diagnosen', 'Basisdiagnosen', [
            { id: 'basisdiagnosen', type: 'data', title: 'Basisdiagnosen', widgetId: WIDGET, display: 'list' },
            section('aufnahmediagnose', ADMISSION, 'Aufnahmediagnose'),
          ]),
          page('weitere', 'Weitere Diagnosen', [
            section('hauptdiagnose', PRINCIPAL, 'Hauptdiagnose'),
            section('nebendiagnose', SECONDARY, 'Nebendiagnose'),
            section('komplikation', COMPLICATION, 'Komplikation'),
            section('verdachtsdiagnose', SUSPECTED, 'Verdachtsdiagnose'),
            section('dauerdiagnose', CHRONIC, 'Dauerdiagnose'),
            section('fruehere-erkrankung', PAST, 'Frühere Erkrankung'),
          ]),
        ],
      },
    }),
  ];

  for (const { id, canonical_json: definition } of forms) {
    if (id === HOST) continue;
    const layout = definition.layout.children;
    const visible = new Set(layout.flatMap(r => r.children.flatMap(c => c.children.map(f => f.id))));
    const group = (key, label, ...fields) => {
      const remaining = fields.filter(f => !visible.has(f.id));
      const children = [];
      while (remaining.length) children.push(row(...remaining.splice(0, 2)));
      if (children.length) layout.push({ type: 'container', id: key, label, collapsible: true, initiallyCollapsed: true, children });
    };
    const qualifierChoice = (key, path, label) => choice(key, `${qualifier}/${path}`, label);
    const text = (key, path, label) => field(key, `${primary}/${path}`, 'input-textarea', label, { uiElement: 'TextArea' });
    group('befund', 'Befund und Abklärung', severity(), site(), certainty(),
      date('festgestellt', 'date_time_clinically_recognised', 'Klinisch erkannt am'),
      qualifierChoice('abklaerung', 'diagnostic_status', 'Abklärungsstand'),
      text('beschreibung', 'clinical_description', 'Klinische Beschreibung'), text('ursache', 'cause', 'Ursache'));
    group('entwicklung', 'Zeit und Verlauf', onset(), end(), status(),
      qualifierChoice('zeitbezug', 'current_past', 'Zeitbezug'), qualifierChoice('verlauf', 'course_label', 'Verlauf'),
      qualifierChoice('kontrolle', 'level_of_control', 'Einstellung'), qualifierChoice('progression', 'progression', 'Entwicklung'),
      qualifierChoice('genesung', 'resolution_phase', 'Genesungsphase'), qualifierChoice('remission', 'remission_status', 'Remission'),
      qualifierChoice('episode', 'episodicity', 'Episodenstatus'), qualifierChoice('auftreten', 'occurrence', 'Auftreten'),
      text('verlaufstext', 'course_description', 'Verlaufsbeschreibung'));
    group('fallbezug', 'Fall und Einordnung', caseNumber(), qualifierChoice('kategorie', 'diagnostic_category', 'Diagnoseart'),
      qualifierChoice('aufnahmediagnose', 'admission_diagnosis/coded_text_value', 'Aufnahmediagnose'),
      text('einordnung', 'problem_diagnosis_qualifier/comment', 'Kommentar zur Einordnung'));
    withChronology(definition);
  }
  return forms;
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
  query: AQL, ehrbaseVersion: '1.0.0', parameters: { ehr_id: { type: 'string', required: true } }, autoload: false, enabled: true,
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
    now: () => new Date('2026-12-24T00:00:00.000Z'),
    newId: () => BUNDLE,
    findForm: async (formId) => forms.get(formId) || null,
    findWidgetForm: async (formId) => forms.get(formId) || null,
    findWidget: async (widgetId) => (widgetId === WIDGET ? widget : null),
    findAqlFunction: async (queryId) => (queryId === QUERY ? query : null),
    listStoredQueries: async () => [{ name: 'basisdiagnosen::liste', q: AQL, version: '1.0.0' }],
    listCodeFunctionsInPackages: async () => [],
    getWebTemplate: async () => webTemplate,
    getTemplateOpt: async () => readFileSync(join(templates, `${TEMPLATE}.opt.xml`), 'utf8'),
    getTerminologyProvider: () => undefined,
    getScriptConnector: () => undefined,
  });
}

/** What the Hub shows, and compares the package with. */
function cardOf(bundle, raw) {
  const { manifest } = bundle;
  return {
    source: 'Mitgeliefert', packageId: 'org.onehr.diagnosen', name: manifest.name, description: manifest.description, category: 'Diagnosen',
    language: 'DE', license: 'Projektbeispiel · siehe Repository', author: 'onEHR', version: manifest.version, lineage: manifest.source.lineageId,
    rootHash: manifest.items.find((item) => item.key === manifest.root).checksum, sha256: createHash('sha256').update(raw).digest('hex'), file: '',
  };
}

module.exports = { buildBasisdiagnosenBundle, cardOf, target, cardTarget };

if (require.main === module) {
  buildBasisdiagnosenBundle().then((bundle) => {
    const raw = `${JSON.stringify(bundle, null, 1)}\n`;
    writeFileSync(target, raw);
    writeFileSync(cardTarget, `${JSON.stringify(cardOf(bundle, raw), null, 2)}\n`);
    console.log(`${bundle.manifest.items.length} items written to ${target}`);
  });
}
