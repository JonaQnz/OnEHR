/**
 * Field models of the demo packages. They use the same generator as the basic
 * packages, see ../../bundles/quellen. Texts are German like the interface.
 *
 * "Klinische Aufnahme" is one form that saves several Compositions together:
 * its sections come from the small models below and from the basic packages.
 */
const { join, resolve } = require('node:path');
const { pakete: basis } = require('../../bundles/quellen/modelle');

const packages = resolve(__dirname, '../pakete');
const bundles = resolve(__dirname, '../../bundles');
const basic = (slug) => basis.find((paket) => paket.slug === slug);

const coded = (at, id, label, options) => ({ at, id, label, type: 'coded', options });
const text = (at, id, label) => ({ at, id, label, type: 'text' });
const memo = (at, id, label) => ({ at, id, label, type: 'memo' });
const date = (at, id, label, required = false) => ({ at, id, label, type: 'date', required });

const EHR = 'e/ehr_id/value = $ehr_id';
const from = (rm, archetype) => `FROM EHR e CONTAINS COMPOSITION c CONTAINS ${rm} o[${archetype}]`;
const ofTemplate = (template) => `c/archetype_details/template_id/value = '${template}'`;
const evaluation = (name) => 'openEHR-EHR-EVALUATION.' + name;

// --- diagnosis -------------------------------------------------------------
const diagnosisTemplate = 'onehr_demo_diagnose.v1';
const diagnosisArchetype = evaluation('problem_diagnosis.v1');
const qualifier = 'openEHR-EHR-CLUSTER.problem_qualifier.v2';
const diagnose = {
  slug: 'demo_diagnose', dir: join(packages, 'aufnahme'), partOnly: true, template: diagnosisTemplate, title: 'Diagnosen (Demo)', category: 'Demo',
  description: 'Diagnose mit Rolle, Status, Schweregrad und Sicherheit nach dem internationalen Archetyp problem_diagnosis.',
  entries: [{ key: 'diagnose', rm: 'EVALUATION', archetype: diagnosisArchetype, label: 'Diagnose', min: 1, tree: 'at0001', items: [
    text('at0002', 'diagnose', 'Diagnose'),
    memo('at0009', 'beschreibung', 'Beschreibung'),
    text('at0012', 'region', 'Körperregion'),
    date('at0077', 'beginn', 'Beginn'),
    coded('at0005', 'schweregrad', 'Schweregrad', { at0047: 'Leicht', at0048: 'Mittel', at0049: 'Schwer' }),
    coded('at0073', 'sicherheit', 'Diagnosesicherheit', { at0074: 'Verdacht', at0075: 'Wahrscheinlich', at0076: 'Gesichert' }),
    text('at0069', 'kommentar', 'Kommentar'),
    { cluster: qualifier, label: 'Einordnung', items: [
      coded('at0003', 'status', 'Status', { at0026: 'Aktiv', at0027: 'Inaktiv' }),
      coded('at0063', 'rolle', 'Rolle', { at0064: 'Hauptdiagnose', at0066: 'Nebendiagnose', at0076: 'Komplikation' }),
    ] },
  ] }],
  fields: { zeit: { ref: 'start', label: 'Dokumentiert am', required: true } },
  sections: [{ key: 'diagnose', name: 'Diagnose', required: ['diagnose'],
    rows: [['diagnose', 'zeit'], ['rolle', 'status'], ['schweregrad', 'sicherheit'], ['beginn', 'region']],
    details: { 'Beschreibung und Kommentar': [['beschreibung'], ['kommentar']] } }],
  queries: {
    diagnosen: `SELECT c/uid/value AS uid, o/data[at0001]/items[at0002]/value/value AS Diagnose, o/data[at0001]/items[${qualifier}]/items[at0063]/value/value AS Rolle, o/data[at0001]/items[${qualifier}]/items[at0003]/value/value AS Status, o/data[at0001]/items[at0005]/value/value AS Schweregrad, o/data[at0001]/items[at0073]/value/value AS Sicherheit, o/data[at0001]/items[at0077]/value/value AS Beginn ${from('EVALUATION', diagnosisArchetype)} WHERE ${EHR} AND ${ofTemplate(diagnosisTemplate)} ORDER BY c/context/start_time/value DESC LIMIT 50`,
  },
  widgets: [{ key: 'liste', name: 'Diagnosen · Einträge', query: 'diagnosen', display: 'table', valueColumn: 'Diagnose', limit: 50, opens: 'diagnose' }],
  pages: [],
};

// --- medication and allergies ----------------------------------------------
// The templates belong to the packages "Medikation" and "Allergien". Those look
// codes up on a terminology server, which the demo does without.
const medicationArchetype = evaluation('onehr_medikation.v0');
const allergyArchetype = evaluation('onehr_allergien.v0');
const entries = (archetype, template, columns) => `SELECT c/uid/value AS uid, o/data[at0001]/items[at0002]/value/value AS Eintrag, ${Object.entries(columns).map(([name, at]) => `o/data[at0001]/items[${at}]/value/value AS ${name}`).join(', ')}, o/data[at0001]/items[at0003]/value/value AS Erfasst ${from('EVALUATION', archetype)} WHERE ${EHR} AND ${ofTemplate(template)} ORDER BY o/data[at0001]/items[at0003]/value/value DESC LIMIT 50`;
const medikament = {
  slug: 'demo_medikament', dir: join(packages, 'aufnahme'), partOnly: true, templateDir: join(bundles, 'medikation'), template: 'onehr_medikation.v1', title: 'Medikamente (Demo)', category: 'Demo',
  description: 'Ein Medikament mit Stärke, Dosierung und Status, ohne Katalog und Terminologieserver.',
  entries: [{ key: 'medikation', rm: 'EVALUATION', archetype: medicationArchetype, label: 'Medikationseintrag', tree: 'at0001', items: [
    text('at0002', 'praeparat', 'Präparat oder Wirkstoff'), date('at0003', 'erfasst', 'Erfasst am', true),
    coded('at0004', 'einnahme', 'Einnahmestatus'), coded('at0005', 'art', 'Einnahmeart'),
    text('at0006', 'staerke', 'Stärke mit Einheit'), text('at0007', 'form', 'Darreichungsform'), text('at0008', 'weg', 'Anwendungsweg'),
    text('at0009', 'schema', 'Dosis und Einnahmezeiten'), text('at0010', 'grund', 'Anwendungsgrund'),
    date('at0011', 'beginn', 'Beginn'), date('at0012', 'ende', 'Ende'), coded('at0017', 'quelle', 'Quelle'), memo('at0019', 'notiz', 'Offene Fragen'),
  ] }],
  sections: [{ key: 'medikament', name: 'Medikament', required: ['praeparat', 'einnahme'],
    rows: [['praeparat', 'erfasst'], ['staerke', 'form', 'weg'], ['schema', 'grund'], ['einnahme', 'art']],
    details: { 'Zeitraum und Quelle': [['beginn', 'ende'], ['quelle'], ['notiz']] } }],
  queries: { medikamente: entries(medicationArchetype, 'onehr_medikation.v1', { Status: 'at0004', Staerke: 'at0006', Dosierung: 'at0009', Grund: 'at0010' }) },
  widgets: [{ key: 'liste', name: 'Medikamente · Einträge', query: 'medikamente', display: 'table', valueColumn: 'Eintrag', limit: 50, opens: 'medikament' }],
  pages: [],
};
const allergie = {
  slug: 'demo_allergie', dir: join(packages, 'aufnahme'), partOnly: true, templateDir: join(bundles, 'allergien'), template: 'onehr_allergien.v1', title: 'Allergien (Demo)', category: 'Demo',
  description: 'Allergie oder Unverträglichkeit mit Reaktion und Abklärungsstand, ohne Katalog und Terminologieserver.',
  entries: [{ key: 'allergie', rm: 'EVALUATION', archetype: allergyArchetype, label: 'Reaktionsanamnese', tree: 'at0001', items: [
    text('at0002', 'ausloeser', 'Auslöser oder Substanz'), date('at0003', 'erfasst', 'Erfasst am', true),
    coded('at0004', 'art', 'Art der Reaktion'), coded('at0005', 'stand', 'Abklärungsstand'),
    memo('at0006', 'reaktion', 'Beobachtete Reaktion'), coded('at0008', 'aktuell', 'Aktueller Status'),
  ] }],
  sections: [{ key: 'allergie', name: 'Allergie oder Unverträglichkeit', required: ['ausloeser'],
    rows: [['ausloeser', 'erfasst'], ['art', 'stand', 'aktuell'], ['reaktion']] }],
  queries: { allergien: entries(allergyArchetype, 'onehr_allergien.v1', { Reaktion: 'at0006', Stand: 'at0005', Status: 'at0008' }) },
  widgets: [{ key: 'liste', name: 'Allergien · Einträge', query: 'allergien', display: 'table', valueColumn: 'Eintrag', limit: 50, opens: 'allergie' }],
  pages: [],
};

// --- laboratory ------------------------------------------------------------
const labTemplate = 'onehr_demo_labor.v1';
const labArchetype = 'openEHR-EHR-OBSERVATION.laboratory_test_result.v1';
const analyte = 'openEHR-EHR-CLUSTER.laboratory_test_analyte.v1';
const labTime = 'o/data[at0001]/events[at0002]/time/value';
const ANALYTES = ['Leukozyten', 'CRP', 'Hämoglobin', 'Kreatinin', 'Natrium', 'Kalium', 'Glukose', 'HbA1c', 'NT-proBNP'];
const labValues = (columns, where = '') => `SELECT ${labTime} AS Zeitpunkt, ${columns} ${from('OBSERVATION', labArchetype)} CONTAINS CLUSTER a[${analyte}] WHERE ${EHR}${where} ORDER BY ${labTime} DESC`;
const course = (name) => labValues('a/items[at0001]/value/magnitude AS Wert, a/items[at0001]/value/units AS Einheit', ` AND a/items[at0024]/value/value = '${name}'`) + ' LIMIT 100';
const labor = {
  slug: 'demo_labor', dir: join(packages, 'labor'), template: labTemplate, title: 'Laborbefunde', category: 'Demo',
  description: 'Laborbefund mit beliebig vielen Messwerten in einer Tabelle, dazu Verlaufsmatrix und Kurven für CRP und Kreatinin.',
  entries: [{ key: 'labor', rm: 'OBSERVATION', archetype: labArchetype, label: 'Laborbefund', min: 1, history: 'at0001', event: 'at0002', tree: 'at0003', items: [
    text('at0005', 'untersuchung', 'Untersuchung'),
    coded('at0073', 'befundstatus', 'Befundstatus', { at0120: 'Vorläufig', at0037: 'Teilbefund', at0038: 'Endbefund', at0115: 'Korrigiert' }),
    { id: 'werte', cluster: analyte, label: 'Messwerte', repeatable: true, items: [
      text('at0024', 'analyt', 'Messgröße'),
      { at: 'at0001', id: 'ergebnis', label: 'Ergebnis', type: 'quantity', units: [
        { unit: 'mg/dl', min: 0, max: 5000, precision: 2 }, { unit: 'g/dl', min: 0, max: 50, precision: 1 }, { unit: 'mmol/l', min: 0, max: 500, precision: 1 },
        { unit: '10*3/ul', min: 0, max: 1000, precision: 1 }, { unit: 'mg/l', min: 0, max: 1000, precision: 1 }, { unit: 'pg/ml', min: 0, max: 100000, precision: 0 }, { unit: '%', min: 0, max: 100, precision: 1 },
      ] },
      text('at0004', 'referenz', 'Referenzbereich'), text('at0003', 'hinweis', 'Kommentar'),
    ] },
    memo('at0057', 'beurteilung', 'Beurteilung'),
  ] }],
  fields: {
    zeit: { ref: 'time:labor', label: 'Probe entnommen am', required: true },
    analyt: { type: 'input-select', options: ANALYTES.map((name) => ({ value: name, text: name })) },
  },
  sections: [{ key: 'befund', name: 'Laborbefund', required: ['untersuchung', 'analyt', 'ergebnis'], rows: [['zeit', 'untersuchung', 'befundstatus'], ['werte'], ['beurteilung']] }],
  queries: {
    befunde: `SELECT c/uid/value AS uid, ${labTime} AS Zeitpunkt, o/data[at0001]/events[at0002]/data[at0003]/items[at0005]/value/value AS Untersuchung, o/data[at0001]/events[at0002]/data[at0003]/items[at0073]/value/value AS Status, o/data[at0001]/events[at0002]/data[at0003]/items[at0057]/value/value AS Beurteilung ${from('OBSERVATION', labArchetype)} WHERE ${EHR} AND ${ofTemplate(labTemplate)} ORDER BY ${labTime} DESC LIMIT 20`,
    messwerte: labValues('a/items[at0024]/value/value AS Messwert, a/items[at0001]/value/magnitude AS Wert, a/items[at0001]/value/units AS Einheit, a/items[at0004]/value/value AS Referenz') + ' LIMIT 200',
    crp: course('CRP'),
    kreatinin: course('Kreatinin'),
  },
  widgets: [
    { key: 'liste', name: 'Laborbefunde · Einträge', query: 'befunde', display: 'table', valueColumn: 'Untersuchung', limit: 20, opens: 'befund' },
    { key: 'matrix', name: 'Laborwerte im Verlauf', query: 'messwerte', display: 'matrix', valueColumn: 'Wert', labelColumn: 'Messwert', limit: 200 },
    { key: 'crp', name: 'CRP (mg/l)', query: 'crp', display: 'line', valueColumn: 'Wert', referenceRange: { min: 0, max: 5 } },
    { key: 'kreatinin', name: 'Kreatinin (mg/dl)', query: 'kreatinin', display: 'line', valueColumn: 'Wert' },
  ],
  pages: [
    { id: 'erfassen', title: 'Laborbefund', blocks: ['widget:liste', 'form:befund?'] },
    { id: 'verlauf', title: 'Verlauf', columns: 2, blocks: ['widget:matrix', 'widget:crp', 'widget:kreatinin'] },
  ],
};

// --- clinical assessment ---------------------------------------------------
const assessmentTemplate = 'onehr_demo_einschaetzung.v1';
const synopsisArchetype = evaluation('clinical_synopsis.v1');
const einschaetzung = {
  slug: 'demo_einschaetzung', dir: join(packages, 'aufnahme'), partOnly: true, template: assessmentTemplate, title: 'Klinische Einschätzung (Demo)', category: 'Demo',
  description: 'Zusammenfassung, Empfehlung und Begründung nach den internationalen Archetypen clinical_synopsis und recommendation, dazu der Allgemeinzustand.',
  entries: [
    { key: 'synopse', rm: 'EVALUATION', archetype: synopsisArchetype, label: 'Zusammenfassung', tree: 'at0001', items: [memo('at0002', 'zusammenfassung', 'Zusammenfassung und Beurteilung')] },
    { key: 'empfehlung', rm: 'EVALUATION', archetype: evaluation('recommendation.v2'), label: 'Empfehlung', tree: 'at0001', items: [memo('at0002', 'empfehlung', 'Weiteres Vorgehen'), memo('at0003', 'begruendung', 'Begründung')] },
    { key: 'zustand', rm: 'EVALUATION', archetype: evaluation('onehr_allgemeinzustand.v0'), label: 'Allgemeinzustand', tree: 'at0001', items: [
      coded('at0002', 'zustand', 'Allgemeinzustand', { at0200: 'Gut', at0201: 'Leicht reduziert', at0202: 'Deutlich reduziert', at0203: 'Schlecht' }),
      coded('at0003', 'verlauf', 'Verlauf', { at0300: 'Erstkontakt', at0301: 'Gebessert', at0302: 'Unverändert', at0303: 'Verschlechtert' }),
    ] },
  ],
  fields: { zeit: { ref: 'start', label: 'Beurteilt am', required: true } },
  sections: [{ key: 'einschaetzung', name: 'Klinische Einschätzung', required: ['zusammenfassung'], rows: [['zeit', 'zustand', 'verlauf'], ['zusammenfassung'], ['empfehlung'], ['begruendung']] }],
  queries: {
    einschaetzungen: `SELECT c/uid/value AS uid, c/context/start_time/value AS Zeitpunkt, c/content[${evaluation('onehr_allgemeinzustand.v0')}]/data[at0001]/items[at0002]/value/value AS Zustand, c/content[${evaluation('onehr_allgemeinzustand.v0')}]/data[at0001]/items[at0003]/value/value AS Verlauf, o/data[at0001]/items[at0002]/value/value AS Beurteilung, c/content[${evaluation('recommendation.v2')}]/data[at0001]/items[at0002]/value/value AS Vorgehen ${from('EVALUATION', synopsisArchetype)} WHERE ${EHR} AND ${ofTemplate(assessmentTemplate)} ORDER BY c/context/start_time/value DESC LIMIT 20`,
  },
  widgets: [
    { key: 'liste', name: 'Einschätzungen · Einträge', query: 'einschaetzungen', display: 'table', valueColumn: 'Beurteilung', limit: 20, opens: 'einschaetzung' },
    { key: 'zeitleiste', name: 'Klinischer Verlauf', query: 'einschaetzungen', display: 'timeline', valueColumn: 'Beurteilung', labelColumn: 'Zustand', timeColumn: 'Zeitpunkt', limit: 20 },
  ],
  pages: [],
};

// --- one form, several Compositions ----------------------------------------
const aufnahme = {
  slug: 'demo_aufnahme', dir: join(packages, 'aufnahme'), title: 'Klinische Aufnahme', category: 'Demo',
  description: 'Vitalzeichen, Diagnosen, Allergien, Medikamente, Labor und Einschätzung in einem Formular. Alles wird zusammen gespeichert, jeder Teil als eigene openEHR-Composition.',
  entries: [], sections: [], queries: {}, widgets: [],
  uses: [basic('vitalzeichen'), diagnose, allergie, medikament, labor, einschaetzung],
  pages: [
    { id: 'aufnahme', title: 'Vitalzeichen', blocks: ['form:vitalzeichen.alle?', 'widget:vitalzeichen.liste'] },
    { id: 'diagnosen', title: 'Diagnosen', blocks: ['widget:demo_diagnose.liste', 'form:demo_diagnose.diagnose+'] },
    { id: 'medikation', title: 'Allergien und Medikamente', blocks: ['widget:demo_allergie.liste', 'form:demo_allergie.allergie+', 'widget:demo_medikament.liste', 'form:demo_medikament.medikament+'] },
    { id: 'labor', title: 'Labor', blocks: ['widget:demo_labor.matrix', 'form:demo_labor.befund?'] },
    { id: 'einschaetzung', title: 'Einschätzung', blocks: ['widget:demo_einschaetzung.liste', 'form:demo_einschaetzung.einschaetzung?'],
      description: 'Beim Abschließen entsteht für jeden ausgefüllten Teil eine eigene Composition. Alle zusammen bilden eine Contribution.' },
  ],
};

// --- overview --------------------------------------------------------------
// The patient page shows the form with this name on a tab of its own.
const cockpit = {
  slug: 'demo_cockpit', dir: join(packages, 'cockpit'), title: 'Klinisches Cockpit', category: 'Demo',
  description: 'Alles Wichtige zu einer Person auf einen Blick, nur zur Ansicht: Diagnosen, Allergien, Medikation, Verläufe und Labor.',
  entries: [], sections: [], queries: {}, widgets: [],
  uses: [basic('kurzuebersicht'), basic('vitalzeichen'), basic('schmerz'), labor, einschaetzung],
  pages: [
    { id: 'uebersicht', title: 'Übersicht', columns: 2, description: 'Eine leere Liste heißt: nichts dokumentiert. Sie belegt nicht, dass nichts vorliegt.',
      blocks: ['widget:kurzuebersicht.diagnosen', 'widget:kurzuebersicht.allergien', 'widget:kurzuebersicht.medikation', 'widget:demo_einschaetzung.zeitleiste', 'widget:vitalzeichen.news2', 'widget:demo_labor.crp'] },
    { id: 'verlauf', title: 'Verläufe', columns: 2, blocks: ['widget:vitalzeichen.temperatur', 'widget:vitalzeichen.systolisch', 'widget:vitalzeichen.puls', 'widget:vitalzeichen.saettigung', 'widget:vitalzeichen.gewicht', 'widget:schmerz.ruhe'] },
    { id: 'labor', title: 'Labor', blocks: ['widget:demo_labor.matrix', 'widget:demo_labor.kreatinin'] },
  ],
};

module.exports = { pakete: [diagnose, medikament, allergie, labor, einschaetzung, aufnahme, cockpit] };
