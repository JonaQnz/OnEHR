/**
 * Field models of the basic packages: templates, form sections, queries, widgets.
 * index.js turns them into importable packages, templates.js into OPTs.
 */
const skripte = require('./skripte');

// --- helpers ---------------------------------------------------------------
const quantity = (at, id, label, unit, min, max, precision = 0) => ({ at, id, label, type: 'quantity', unit, min, max, precision });
const coded = (at, id, label, options) => ({ at, id, label, type: 'coded', options });
const count = (at, id, label, min, max) => ({ at, id, label, type: 'count', min, max });
const text = (at, id, label) => ({ at, id, label, type: 'text' });
const memo = (at, id, label) => ({ at, id, label, type: 'memo' });
const yesNo = (at, id, label) => ({ at, id, label, type: 'boolean' });
/** Asked with Ja and Nein: an empty tick box could also mean nobody asked. */
const question = (at, id, label) => ({ ...yesNo(at, id, label), ask: true });
const date = (at, id, label, required = false) => ({ at, id, label, type: 'date', required });

const EHR = 'e/ehr_id/value = $ehr_id';
const from = (rm, archetype) => `FROM EHR e CONTAINS COMPOSITION c CONTAINS ${rm} o[${archetype}]`;
const ofTemplate = (template) => `c/archetype_details/template_id/value = '${template}'`;

/** One value over time. Not limited to our template: the archetype is an
 * international one, so documents from other systems are part of the curve. */
function series(archetype, event, column, path, unit) {
  const [history, point, tree] = event;
  const time = `o/data[${history}]/events[${point}]/time/value`;
  const columns = Object.entries(typeof column === 'string' ? { [column]: path } : column)
    .map(([name, node]) => `o/data[${history}]/events[${point}]/data[${tree}]/${node} AS ${name}`);
  return `SELECT ${time} AS Zeitpunkt, ${columns.join(', ')} ${from('OBSERVATION', archetype)} WHERE ${EHR}`
    + (unit ? ` AND o/data[${history}]/events[${point}]/data[${tree}]/${unit[0]} = '${unit[1]}'` : '')
    + ` ORDER BY ${time} DESC LIMIT 100`;
}

// --- vital signs -----------------------------------------------------------
const obs = (name) => 'openEHR-EHR-OBSERVATION.' + name;
const vital = 'onehr_vitalzeichen.v1';
const inDocument = (archetype, [history, point, tree], node) => `c/content[${archetype}]/data[${history}]/events[${point}]/data[${tree}]/${node}`;

const vitalzeichen = {
  slug: 'vitalzeichen', template: vital, title: 'Vitalzeichen', category: 'Verlauf',
  description: 'Blutdruck, Puls, Temperatur, Atmung, Sauerstoffsättigung und Bewusstsein erfassen. NEWS2 und BMI werden berechnet, Verläufe direkt angezeigt.',
  example: 'Alle NEWS2-Werte einer Testperson eintragen. Der Punktwert erscheint, sobald nichts mehr fehlt.',
  entries: [
    { key: 'rr', rm: 'OBSERVATION', archetype: obs('blood_pressure.v2'), label: 'Blutdruck', history: 'at0001', event: 'at0006', tree: 'at0003',
      items: [quantity('at0004', 'rr_sys', 'Systolisch', 'mm[Hg]', 0, 400), quantity('at0005', 'rr_dia', 'Diastolisch', 'mm[Hg]', 0, 300)],
      stateTree: 'at0007', state: [coded('at0008', 'rr_lage', 'Lage bei der Blutdruckmessung', { at1000: 'Stehend', at1001: 'Sitzend', at1002: 'Halb liegend', at1003: 'Liegend' })],
      protocolTree: 'at0011', protocol: [coded('at0014', 'rr_ort', 'Messort Blutdruck', { at0025: 'Rechter Arm', at0026: 'Linker Arm', at0027: 'Rechter Oberschenkel', at0028: 'Linker Oberschenkel', at1020: 'Rechtes Handgelenk', at1021: 'Linkes Handgelenk' })] },
    { key: 'puls', rm: 'OBSERVATION', archetype: obs('pulse.v2'), label: 'Puls', history: 'at0002', event: 'at0003', tree: 'at0001',
      items: [quantity('at0004', 'puls', 'Pulsfrequenz', '/min', 0, 400), coded('at0005', 'rhythmus', 'Pulsrhythmus', { at0006: 'Regelmäßig', at1028: 'Unregelmäßig' })] },
    { key: 'atmung', rm: 'OBSERVATION', archetype: obs('respiration.v2'), label: 'Atmung', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [quantity('at0004', 'af', 'Atemfrequenz', '/min', 0, 150)] },
    { key: 'spo2', rm: 'OBSERVATION', archetype: obs('pulse_oximetry.v1'), label: 'Pulsoxymetrie', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [{ at: 'at0006', id: 'spo2', label: 'Sauerstoffsättigung', type: 'percent' }],
      stateTree: 'at0014', state: [{ cluster: 'openEHR-EHR-CLUSTER.inspired_oxygen.v1', label: 'Eingeatmeter Sauerstoff',
        items: [quantity('at0051', 'o2_fluss', 'Sauerstofffluss', 'l/min', 0, 50, 1), yesNo('at0057', 'raumluft', 'Raumluft')] }] },
    { key: 'temp', rm: 'OBSERVATION', archetype: obs('body_temperature.v2'), label: 'Körpertemperatur', history: 'at0002', event: 'at0003', tree: 'at0001',
      items: [{ ...quantity('at0004', 'temp', 'Temperatur', 'Cel', 20, 45, 1), required: true }],
      protocolTree: 'at0020', protocol: [coded('at0021', 'temp_ort', 'Messort Temperatur', { at0023: 'Ohr', at0061: 'Stirn', at0022: 'Mund', at0024: 'Achsel', at0025: 'Rektal', at0027: 'Harnblase' })] },
    { key: 'groesse', rm: 'OBSERVATION', archetype: obs('height.v2'), label: 'Körpergröße', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [{ ...quantity('at0004', 'groesse', 'Größe', 'cm', 20, 260, 1), required: true }] },
    { key: 'gewicht', rm: 'OBSERVATION', archetype: obs('body_weight.v2'), label: 'Körpergewicht', history: 'at0002', event: 'at0003', tree: 'at0001',
      items: [{ ...quantity('at0004', 'gewicht', 'Gewicht', 'kg', 0, 500, 2), required: true }] },
    { key: 'bmi', rm: 'OBSERVATION', archetype: obs('body_mass_index.v2'), label: 'Body-Mass-Index', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [{ ...quantity('at0004', 'bmi', 'BMI', 'kg/m2', 0, 1000, 1), required: true }] },
    { key: 'bewusst', rm: 'OBSERVATION', archetype: obs('onehr_bewusstsein.v0'), label: 'Bewusstsein', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [coded('at0004', 'bewusstsein', 'Bewusstseinslage', { at0005: 'Wach', at0006: 'Neu verwirrt', at0007: 'Reagiert auf Ansprache', at0008: 'Reagiert auf Schmerzreiz', at0009: 'Reagiert nicht' })] },
    { key: 'news', rm: 'OBSERVATION', archetype: obs('onehr_news2.v0'), label: 'NEWS2', history: 'at0001', event: 'at0002', tree: 'at0003',
      items: [count('at0004', 'news2', 'NEWS2-Punkte', 0, 20), yesNo('at0005', 'skala2', 'SpO₂-Skala 2 verwendet'), memo('at0006', 'notiz', 'Notiz')] },
  ],
  fields: {
    zeit: { ref: 'start', label: 'Gemessen am', required: true },
    raumluft: { label: 'Atemluft', type: 'input-select', options: [{ value: 'true', text: 'Raumluft' }, { value: 'false', text: 'Sauerstoffgabe' }] },
    skala2: { label: 'SpO₂-Skala 2 (Ziel 88–92 %)', description: 'Nur bei hyperkapnischem Atemversagen und nach ärztlicher Festlegung.' },
    news2: { label: 'NEWS2', readOnly: true, description: 'Ab 16 Jahren, nicht in der Schwangerschaft.' },
    bmi: { readOnly: true },
  },
  // Every measurement carries its own time in openEHR. Users enter it once.
  times: { rr: ['rr_sys', 'rr_dia'], puls: ['puls', 'rhythmus'], atmung: ['af'], spo2: ['spo2', 'raumluft', 'o2_fluss'], temp: ['temp'],
    groesse: ['groesse'], gewicht: ['gewicht'], bmi: ['bmi'], bewusst: ['bewusstsein'], news: ['news2', 'skala2', 'notiz'] },
  sections: [
    { key: 'alle', name: 'Vitalzeichen mit NEWS2',
      rows: [['zeit', 'bewusstsein'], ['rr_sys', 'rr_dia', 'puls'], ['af', 'spo2', 'temp'], ['raumluft', 'o2_fluss'], ['news2', 'skala2']],
      details: { 'Größe und Gewicht': [['groesse', 'gewicht', 'bmi']], 'Messort, Lage und Notiz': [['rr_ort', 'rr_lage'], ['temp_ort', 'rhythmus'], ['notiz']] } },
    { key: 'blutdruck', name: 'Blutdruck', rows: [['zeit'], ['rr_sys', 'rr_dia'], ['rr_ort', 'rr_lage']], required: ['rr_sys', 'rr_dia'] },
    { key: 'puls', name: 'Puls', rows: [['zeit'], ['puls', 'rhythmus']], required: ['puls'] },
    { key: 'temperatur', name: 'Körpertemperatur', rows: [['zeit'], ['temp', 'temp_ort']], required: ['temp'] },
    { key: 'atmung', name: 'Atmung und Sauerstoff', rows: [['zeit'], ['af', 'spo2'], ['raumluft', 'o2_fluss']] },
    { key: 'bewusstsein', name: 'Bewusstsein', rows: [['zeit', 'bewusstsein']], required: ['bewusstsein'] },
    { key: 'koerpermasse', name: 'Größe und Gewicht', rows: [['zeit'], ['groesse', 'gewicht', 'bmi']] },
  ],
  script: skripte.vitalzeichen,
  queries: {
    messungen: `SELECT c/uid/value AS uid, c/context/start_time/value AS Zeitpunkt, `
      + [['RR_syst', obs('blood_pressure.v2'), ['at0001', 'at0006', 'at0003'], 'items[at0004]/value/magnitude'],
        ['RR_diast', obs('blood_pressure.v2'), ['at0001', 'at0006', 'at0003'], 'items[at0005]/value/magnitude'],
        ['Puls', obs('pulse.v2'), ['at0002', 'at0003', 'at0001'], 'items[at0004]/value/magnitude'],
        ['AF', obs('respiration.v2'), ['at0001', 'at0002', 'at0003'], 'items[at0004]/value/magnitude'],
        ['SpO2', obs('pulse_oximetry.v1'), ['at0001', 'at0002', 'at0003'], 'items[at0006]/value/numerator'],
        ['Temperatur', obs('body_temperature.v2'), ['at0002', 'at0003', 'at0001'], 'items[at0004]/value/magnitude'],
        ['Bewusstsein', obs('onehr_bewusstsein.v0'), ['at0001', 'at0002', 'at0003'], 'items[at0004]/value/value'],
        ['NEWS2', obs('onehr_news2.v0'), ['at0001', 'at0002', 'at0003'], 'items[at0004]/value/magnitude'],
        ['Gewicht', obs('body_weight.v2'), ['at0002', 'at0003', 'at0001'], 'items[at0004]/value/magnitude'],
      ].map(([name, archetype, event, node]) => `${inDocument(archetype, event, node)} AS ${name}`).join(', ')
      + ` FROM EHR e CONTAINS COMPOSITION c WHERE ${EHR} AND ${ofTemplate(vital)} ORDER BY c/context/start_time/value DESC LIMIT 20`,
    blutdruck: series(obs('blood_pressure.v2'), ['at0001', 'at0006', 'at0003'], { Systolisch: 'items[at0004]/value/magnitude', Diastolisch: 'items[at0005]/value/magnitude' }),
    puls: series(obs('pulse.v2'), ['at0002', 'at0003', 'at0001'], 'Puls', 'items[at0004]/value/magnitude'),
    atemfrequenz: series(obs('respiration.v2'), ['at0001', 'at0002', 'at0003'], 'Atemfrequenz', 'items[at0004]/value/magnitude'),
    saettigung: series(obs('pulse_oximetry.v1'), ['at0001', 'at0002', 'at0003'], 'SpO2', 'items[at0006]/value/numerator'),
    temperatur: series(obs('body_temperature.v2'), ['at0002', 'at0003', 'at0001'], 'Temperatur', 'items[at0004]/value/magnitude', ['items[at0004]/value/units', 'Cel']),
    gewicht: series(obs('body_weight.v2'), ['at0002', 'at0003', 'at0001'], 'Gewicht', 'items[at0004]/value/magnitude', ['items[at0004]/value/units', 'kg']),
    news2: series(obs('onehr_news2.v0'), ['at0001', 'at0002', 'at0003'], 'NEWS2', 'items[at0004]/value/magnitude'),
  },
  widgets: [
    { key: 'liste', name: 'Vitalzeichen · Messungen', query: 'messungen', display: 'table', valueColumn: 'NEWS2', limit: 20, opens: 'alle' },
    // Royal College of Physicians: 0-4 low, 5-6 medium, from 7 high.
    { key: 'news2', name: 'NEWS2-Verlauf', query: 'news2', display: 'line', valueColumn: 'NEWS2', referenceRange: { min: 0, max: 4, criticalLow: 0, criticalHigh: 6 } },
    { key: 'systolisch', name: 'Blutdruck systolisch (mmHg)', query: 'blutdruck', display: 'line', valueColumn: 'Systolisch' },
    { key: 'diastolisch', name: 'Blutdruck diastolisch (mmHg)', query: 'blutdruck', display: 'line', valueColumn: 'Diastolisch' },
    { key: 'puls', name: 'Puls (pro Minute)', query: 'puls', display: 'line', valueColumn: 'Puls' },
    { key: 'temperatur', name: 'Temperatur (°C)', query: 'temperatur', display: 'line', valueColumn: 'Temperatur' },
    { key: 'atemfrequenz', name: 'Atemfrequenz (pro Minute)', query: 'atemfrequenz', display: 'line', valueColumn: 'Atemfrequenz' },
    { key: 'saettigung', name: 'Sauerstoffsättigung (%)', query: 'saettigung', display: 'line', valueColumn: 'SpO2' },
    { key: 'gewicht', name: 'Gewicht (kg)', query: 'gewicht', display: 'line', valueColumn: 'Gewicht' },
  ],
  pages: [
    { id: 'erfassen', title: 'Vitalzeichen', blocks: ['widget:liste', 'form:alle?'] },
    { id: 'verlauf', title: 'Verlauf', columns: 2, blocks: ['widget:news2', 'widget:systolisch', 'widget:diastolisch', 'widget:puls', 'widget:temperatur', 'widget:atemfrequenz', 'widget:saettigung', 'widget:gewicht'] },
    { id: 'einzeln', title: 'Einzelne Messungen', blocks: ['form:blutdruck+', 'form:puls+', 'form:temperatur+', 'form:atmung+', 'form:bewusstsein+', 'form:koerpermasse+'] },
  ],
};

// --- pain ------------------------------------------------------------------
const pain = 'onehr_schmerz.v1';
const painArchetype = obs('onehr_schmerz.v0');
const painEvent = ['at0001', 'at0002', 'at0003'];
const painValue = (at, leaf = 'magnitude') => `o/data[at0001]/events[at0002]/data[at0003]/items[${at}]/value/${leaf}`;
const schmerz = {
  slug: 'schmerz', template: pain, title: 'Schmerzerfassung', category: 'Verlauf',
  description: 'Schmerzstärke in Ruhe und bei Belastung von 0 bis 10, mit Ort, Art, Maßnahme und Wirkung. Der Verlauf erscheint direkt im Formular.',
  example: 'Schmerz bei Belastung mit 6 angeben, eine Maßnahme wählen und nach 30 Minuten die Stärke danach nachtragen.',
  entries: [{ key: 'schmerz', rm: 'OBSERVATION', archetype: painArchetype, label: 'Schmerzerfassung', min: 1, history: 'at0001', event: 'at0002', tree: 'at0003', items: [
    count('at0010', 'ruhe', 'Schmerz in Ruhe (0–10)', 0, 10), count('at0011', 'belastung', 'Schmerz bei Belastung (0–10)', 0, 10),
    count('at0012', 'akzeptabel', 'Akzeptable Schmerzstärke (0–10)', 0, 10),
    coded('at0013', 'quelle', 'Einschätzung durch', { at1300: 'Selbstauskunft', at1301: 'Fremdeinschätzung' }),
    text('at0014', 'ort', 'Ort des Schmerzes'),
    coded('at0015', 'art', 'Art des Schmerzes', { at1500: 'Dumpf oder drückend', at1501: 'Stechend', at1502: 'Brennend', at1503: 'Ziehend', at1504: 'Krampfartig', at1505: 'Pochend', at1506: 'Einschießend oder elektrisierend', at1507: 'Andere' }),
    coded('at0016', 'zeitmuster', 'Zeitliches Muster', { at1600: 'Dauerhaft', at1601: 'In Attacken', at1602: 'Dauerhaft mit Schmerzspitzen', at1603: 'Nur bei Bewegung' }),
    text('at0017', 'seit', 'Schmerzen seit'), memo('at0018', 'einfluss', 'Was verstärkt oder lindert den Schmerz?'),
    coded('at0019', 'massnahme', 'Maßnahme', { at1900: 'Keine', at1901: 'Medikament', at1902: 'Lagerung oder Bewegung', at1903: 'Wärme oder Kälte', at1904: 'Andere' }),
    text('at0020', 'massnahme_text', 'Maßnahme genauer'), date('at0021', 'kontrolle', 'Kontrolle am'),
    count('at0022', 'danach', 'Schmerz nach der Maßnahme (0–10)', 0, 10), text('at0023', 'nebenwirkung', 'Nebenwirkungen'), memo('at0024', 'notiz', 'Notiz'),
  ] }],
  fields: { zeit: { ref: 'time:schmerz', label: 'Erfasst am', required: true } },
  sections: [
    { key: 'voll', name: 'Schmerzen im Detail',
      rows: [['zeit', 'quelle'], ['ruhe', 'belastung', 'akzeptabel'], ['ort', 'art'], ['massnahme', 'massnahme_text'], ['kontrolle', 'danach', 'nebenwirkung']],
      details: { 'Muster und Einflüsse': [['zeitmuster', 'seit'], ['einfluss'], ['notiz']] }, required: ['ruhe'] },
    { key: 'kurz', name: 'Schmerzstärke kurz', rows: [['zeit'], ['ruhe', 'belastung'], ['ort']], required: ['ruhe'] },
  ],
  script: skripte.schmerz,
  queries: {
    ruhe: series(painArchetype, painEvent, 'Ruhe', 'items[at0010]/value/magnitude'),
    belastung: `SELECT o/data[at0001]/events[at0002]/time/value AS Zeitpunkt, ${painValue('at0011')} AS Belastung ${from('OBSERVATION', painArchetype)} WHERE ${EHR} AND ${painValue('at0011')} >= 0 ORDER BY o/data[at0001]/events[at0002]/time/value DESC LIMIT 100`,
    eintraege: `SELECT c/uid/value AS uid, o/data[at0001]/events[at0002]/time/value AS Zeitpunkt, ${painValue('at0010')} AS Ruhe, ${painValue('at0011')} AS Belastung, ${painValue('at0014', 'value')} AS Ort, ${painValue('at0019', 'value')} AS Behandlung, ${painValue('at0022')} AS Danach ${from('OBSERVATION', painArchetype)} WHERE ${EHR} AND ${ofTemplate(pain)} ORDER BY o/data[at0001]/events[at0002]/time/value DESC LIMIT 20`,
  },
  widgets: [
    { key: 'ruhe', name: 'Schmerz in Ruhe', query: 'ruhe', display: 'line', valueColumn: 'Ruhe' },
    { key: 'belastung', name: 'Schmerz bei Belastung', query: 'belastung', display: 'line', valueColumn: 'Belastung' },
    { key: 'liste', name: 'Schmerz · Einträge', query: 'eintraege', display: 'table', valueColumn: 'Ruhe', limit: 20, opens: 'voll' },
  ],
  pages: [
    { id: 'erfassen', title: 'Schmerzerfassung', blocks: ['widget:liste', 'form:voll?', 'form:kurz+'] },
    { id: 'verlauf', title: 'Verlauf', columns: 2, blocks: ['widget:ruhe', 'widget:belastung'] },
  ],
};

// --- nursing assessment ----------------------------------------------------
const care = 'onehr_pflegeassessment.v1';
const barthelArchetype = obs('onehr_barthel.v0');
const fallArchetype = 'openEHR-EHR-EVALUATION.onehr_sturzrisiko.v0';
const aidArchetype = 'openEHR-EHR-EVALUATION.onehr_hilfsmittel.v0';
/** The last two digits of an option code are its points: at1205 is 5 points. */
const barthelItem = (number, id, label, options) => ({ at: 'at00' + number, id, label, type: 'ordinal',
  options: options.map(([points, wording]) => [points, `at${number}${String(points).padStart(2, '0')}`, wording]) });
const recorded = date('at0002', 'erfasst', 'Erfasst am', true);
const pflegeassessment = {
  slug: 'pflegeassessment', template: care, title: 'Pflege-Assessment', category: 'Pflege',
  description: 'Barthel-Index mit automatischer Summe, Sturzrisiko-Faktoren und Hilfsmittel. Die Matrix zeigt, welcher Bereich sich seit der Aufnahme verändert hat.',
  example: 'Bei Aufnahme und einige Tage später je einen Barthel-Index erfassen und die Bereiche in der Matrix vergleichen.',
  entries: [
    { key: 'barthel', rm: 'OBSERVATION', archetype: barthelArchetype, label: 'Barthel-Index', history: 'at0001', event: 'at0002', tree: 'at0003', items: [
      coded('at0004', 'anlass', 'Anlass', { at0005: 'Aufnahme', at0006: 'Verlauf', at0007: 'Entlassung' }),
      barthelItem(10, 'essen', 'Essen und Trinken', [[0, 'Vollständig auf Hilfe angewiesen'], [5, 'Braucht etwas Hilfe'], [10, 'Selbstständig']]),
      barthelItem(11, 'transfer', 'Umsetzen vom Bett in den Stuhl', [[0, 'Nicht möglich'], [5, 'Mit viel Hilfe'], [10, 'Mit wenig Hilfe oder Aufsicht'], [15, 'Selbstständig']]),
      barthelItem(12, 'waschen', 'Waschen am Waschbecken', [[0, 'Braucht Hilfe'], [5, 'Selbstständig']]),
      barthelItem(13, 'toilette', 'Toilette benutzen', [[0, 'Vollständig auf Hilfe angewiesen'], [5, 'Braucht etwas Hilfe'], [10, 'Selbstständig']]),
      barthelItem(14, 'baden', 'Baden oder Duschen', [[0, 'Braucht Hilfe'], [5, 'Selbstständig']]),
      barthelItem(15, 'gehen', 'Gehen auf der Ebene', [[0, 'Nicht möglich'], [5, 'Kurze Strecke oder im Rollstuhl'], [10, 'Mit Hilfe oder Gehwagen'], [15, 'Selbstständig']]),
      barthelItem(16, 'treppe', 'Treppensteigen', [[0, 'Nicht möglich'], [5, 'Mit Hilfe oder Aufsicht'], [10, 'Selbstständig']]),
      barthelItem(17, 'ankleiden', 'An- und Auskleiden', [[0, 'Vollständig auf Hilfe angewiesen'], [5, 'Braucht etwas Hilfe'], [10, 'Selbstständig']]),
      barthelItem(18, 'stuhl', 'Stuhlkontrolle', [[0, 'Inkontinent'], [5, 'Gelegentlich inkontinent'], [10, 'Kontinent']]),
      barthelItem(19, 'harn', 'Harnkontrolle', [[0, 'Inkontinent oder Katheter mit Hilfe'], [5, 'Gelegentlich inkontinent'], [10, 'Kontinent oder Katheter selbst versorgt']]),
      count('at0020', 'summe', 'Barthel-Index', 0, 100), memo('at0021', 'barthel_notiz', 'Notiz'),
    ] },
    { key: 'sturz', rm: 'EVALUATION', archetype: fallArchetype, label: 'Sturzrisiko', tree: 'at0001', items: [
      { ...recorded, id: 'sturz_zeit' }, question('at0003', 'gestuerzt', 'Sturz in den letzten 12 Monaten'), question('at0004', 'gang', 'Unsicherer Gang oder Gleichgewicht'),
      question('at0005', 'schwindel', 'Schwindel oder Kreislaufprobleme'), question('at0006', 'kognition', 'Verwirrtheit oder Demenz'), question('at0007', 'sehen', 'Eingeschränktes Sehen'),
      question('at0008', 'ausscheidung', 'Häufiger oder nächtlicher Toilettengang'), question('at0009', 'medikamente', 'Sturzfördernde Medikamente'), question('at0010', 'umgebung', 'Ungeeignete Schuhe oder Umgebung'),
      coded('at0011', 'einschaetzung', 'Fachliche Einschätzung', { at1100: 'Kein erhöhtes Risiko', at1101: 'Erhöhtes Risiko' }), memo('at0012', 'sturz_massnahmen', 'Vereinbarte Maßnahmen'),
    ] },
    { key: 'hilfsmittel', rm: 'EVALUATION', archetype: aidArchetype, label: 'Hilfsmittel', tree: 'at0001', items: [
      { ...recorded, id: 'hilfsmittel_zeit' }, yesNo('at0003', 'brille', 'Brille oder Kontaktlinsen'), yesNo('at0004', 'hoergeraet', 'Hörgerät'), yesNo('at0005', 'zahnprothese', 'Zahnprothese'),
      yesNo('at0006', 'gehstock', 'Gehstock oder Unterarmgehstützen'), yesNo('at0007', 'rollator', 'Rollator oder Gehwagen'), yesNo('at0008', 'rollstuhl', 'Rollstuhl'), yesNo('at0009', 'pflegebett', 'Pflegebett'),
      text('at0010', 'weitere', 'Weitere Hilfsmittel'), memo('at0011', 'verbleib', 'Mitgebracht, Verbleib und offene Punkte'),
    ] },
  ],
  fields: {
    zeit: { ref: 'time:barthel', label: 'Erfasst am', required: true },
    summe: { readOnly: true, description: 'Erscheint, sobald alle zehn Bereiche angegeben sind.' },
  },
  sections: [
    { key: 'barthel', name: 'Barthel-Index', rows: [['zeit', 'anlass'], ['essen', 'transfer'], ['waschen', 'toilette'], ['baden', 'gehen'], ['treppe', 'ankleiden'], ['stuhl', 'harn'], ['summe'], ['barthel_notiz']], required: ['anlass'], script: skripte.barthel },
    { key: 'sturz', name: 'Sturzrisiko', rows: [['sturz_zeit', 'einschaetzung'], ['gestuerzt', 'gang'], ['schwindel', 'kognition'], ['sehen', 'ausscheidung'], ['medikamente', 'umgebung'], ['sturz_massnahmen']], required: ['einschaetzung'] },
    { key: 'hilfsmittel', name: 'Hilfsmittel', rows: [['hilfsmittel_zeit'], ['brille', 'hoergeraet', 'zahnprothese'], ['gehstock', 'rollator', 'rollstuhl'], ['pflegebett', 'weitere'], ['verbleib']] },
  ],
  queries: {
    barthel: `SELECT c/uid/value AS uid, o/data[at0001]/events[at0002]/time/value AS Zeitpunkt, o/data[at0001]/events[at0002]/data[at0003]/items[at0004]/value/value AS Anlass, o/data[at0001]/events[at0002]/data[at0003]/items[at0020]/value/magnitude AS Punkte ${from('OBSERVATION', barthelArchetype)} WHERE ${EHR} AND ${ofTemplate(care)} ORDER BY o/data[at0001]/events[at0002]/time/value DESC LIMIT 50`,
    barthel_bereiche: `SELECT o/data[at0001]/events[at0002]/time/value AS Zeitpunkt, i/name/value AS Bereich, i/value/value AS Punkte ${from('OBSERVATION', barthelArchetype)} CONTAINS ELEMENT i WHERE ${EHR} AND i/value/symbol/value != '' ORDER BY o/data[at0001]/events[at0002]/time/value DESC LIMIT 200`,
    sturzrisiko: `SELECT c/uid/value AS uid, o/data[at0001]/items[at0002]/value/value AS Erfasst, o/data[at0001]/items[at0011]/value/value AS Risiko, o/data[at0001]/items[at0003]/value/value AS Sturz_im_Vorjahr, o/data[at0001]/items[at0012]/value/value AS Vereinbart ${from('EVALUATION', fallArchetype)} WHERE ${EHR} AND ${ofTemplate(care)} ORDER BY o/data[at0001]/items[at0002]/value/value DESC LIMIT 20`,
    hilfsmittel: `SELECT c/uid/value AS uid, o/data[at0001]/items[at0002]/value/value AS Erfasst, o/data[at0001]/items[at0003]/value/value AS Brille, o/data[at0001]/items[at0004]/value/value AS Hoergeraet, o/data[at0001]/items[at0005]/value/value AS Zahnprothese, o/data[at0001]/items[at0007]/value/value AS Rollator, o/data[at0001]/items[at0008]/value/value AS Rollstuhl, o/data[at0001]/items[at0010]/value/value AS Weitere ${from('EVALUATION', aidArchetype)} WHERE ${EHR} AND ${ofTemplate(care)} ORDER BY o/data[at0001]/items[at0002]/value/value DESC LIMIT 20`,
  },
  widgets: [
    { key: 'verlauf', name: 'Barthel-Index · Verlauf', query: 'barthel', display: 'line', valueColumn: 'Punkte', limit: 50 },
    { key: 'bereiche', name: 'Barthel-Index · Bereiche im Vergleich', query: 'barthel_bereiche', display: 'matrix', valueColumn: 'Punkte', labelColumn: 'Bereich', limit: 200 },
    { key: 'liste', name: 'Barthel-Index · Einträge', query: 'barthel', display: 'table', valueColumn: 'Punkte', limit: 50, opens: 'barthel' },
    { key: 'sturz', name: 'Sturzrisiko · Einträge', query: 'sturzrisiko', display: 'table', valueColumn: 'Risiko', limit: 20, opens: 'sturz' },
    { key: 'hilfsmittel', name: 'Hilfsmittel · Einträge', query: 'hilfsmittel', display: 'table', valueColumn: 'Erfasst', limit: 20, opens: 'hilfsmittel' },
  ],
  pages: [
    { id: 'barthel', title: 'Barthel-Index', blocks: ['widget:verlauf', 'widget:bereiche', 'widget:liste', 'form:barthel+'] },
    { id: 'sturz', title: 'Sturzrisiko und Hilfsmittel', blocks: ['widget:sturz', 'form:sturz+', 'widget:hilfsmittel', 'form:hilfsmittel+'] },
  ],
};

// --- social history --------------------------------------------------------
const social = 'onehr_sozialanamnese.v1';
const livingArchetype = 'openEHR-EHR-EVALUATION.onehr_wohnen_versorgung.v0';
const workArchetype = 'openEHR-EHR-EVALUATION.onehr_beruf_alltag.v0';
const substanceArchetype = 'openEHR-EHR-EVALUATION.onehr_genussmittel.v0';
const listOf = (archetype, columns) => `SELECT c/uid/value AS uid, o/data[at0001]/items[at0002]/value/value AS Erfasst, ${Object.entries(columns).map(([name, path]) => `o/data[at0001]/items[${path[0]}]/value/${path[1] || 'value'} AS ${name}`).join(', ')} ${from('EVALUATION', archetype)} WHERE ${EHR} AND ${ofTemplate(social)} ORDER BY o/data[at0001]/items[at0002]/value/value DESC LIMIT 20`;
const sozialanamnese = {
  slug: 'sozialanamnese', template: social, title: 'Sozialanamnese', category: 'Anamnese',
  description: 'Wohnen, Versorgung und Pflegegrad, Beruf und Alltag sowie Tabak und Alkohol. Packungsjahre werden berechnet.',
  example: 'Wohnsituation und Pflegegrad erfassen. Bei Tabak 20 Zigaretten am Tag über 15 Jahre ergeben 15 Packungsjahre.',
  entries: [
    { key: 'wohnen', rm: 'EVALUATION', archetype: livingArchetype, label: 'Wohnen und Versorgung', tree: 'at0001', items: [
      { ...recorded, id: 'wohnen_zeit' },
      coded('at0003', 'wohnen', 'Wohnsituation', { at0300: 'Allein', at0301: 'Mit Partner oder Familie', at0302: 'Wohngemeinschaft', at0303: 'Betreutes Wohnen', at0304: 'Pflegeheim', at0305: 'Ohne feste Wohnung', at0306: 'Andere' }),
      coded('at0004', 'versorgung', 'Versorgung zu Hause', { at0400: 'Versorgt sich selbst', at0401: 'Durch Angehörige', at0402: 'Durch einen Pflegedienst', at0403: 'Durch Angehörige und Pflegedienst', at0404: 'Rund um die Uhr', at0405: 'Nicht gesichert' }),
      coded('at0005', 'pflegegrad', 'Pflegegrad', { at0500: 'Keiner', at0501: 'Pflegegrad 1', at0502: 'Pflegegrad 2', at0503: 'Pflegegrad 3', at0504: 'Pflegegrad 4', at0505: 'Pflegegrad 5', at0506: 'Beantragt', at0507: 'Unbekannt' }),
      text('at0006', 'zugang', 'Stufen, Aufzug und Zugang'), question('at0007', 'angehoerige', 'Pflegt selbst Angehörige'), memo('at0008', 'wohnen_notiz', 'Offene Punkte zur Versorgung'),
    ] },
    { key: 'beruf', rm: 'EVALUATION', archetype: workArchetype, label: 'Beruf und Alltag', tree: 'at0001', items: [
      { ...recorded, id: 'beruf_zeit' },
      coded('at0003', 'erwerb', 'Erwerbssituation', { at0300: 'Berufstätig', at0301: 'In Ausbildung oder Studium', at0302: 'Arbeitsuchend', at0303: 'In Rente', at0304: 'Dauerhaft erwerbsgemindert', at0305: 'Haushalt oder Familie', at0306: 'Andere' }),
      text('at0004', 'beruf', 'Aktueller oder letzter Beruf'), text('at0005', 'belastung', 'Belastungen und Schadstoffe im Beruf'),
      text('at0006', 'sprache', 'Bevorzugte Sprache'), question('at0007', 'dolmetschen', 'Dolmetschen nötig'), memo('at0008', 'beruf_notiz', 'Alltag, Bewegung und Belastungen'),
    ] },
    { key: 'genuss', rm: 'EVALUATION', archetype: substanceArchetype, label: 'Tabak und Alkohol', tree: 'at0001', items: [
      { ...recorded, id: 'genuss_zeit' },
      coded('at0003', 'rauchen', 'Rauchen', { at0300: 'Nie', at0301: 'Früher', at0302: 'Aktuell', at0303: 'Keine Angabe' }),
      count('at0004', 'zigaretten', 'Zigaretten pro Tag', 0, 200), quantity('at0005', 'raucherjahre', 'Dauer des Rauchens', 'a', 0, 100, 1),
      quantity('at0006', 'packungsjahre', 'Packungsjahre', '1', 0, 1000, 1), text('at0007', 'rauchfrei', 'Rauchfrei seit'),
      coded('at0008', 'alkohol', 'Alkohol', { at0800: 'Nie', at0801: 'Seltener als einmal im Monat', at0802: 'Mehrmals im Monat', at0803: 'Mehrmals pro Woche', at0804: 'Täglich', at0805: 'Früher, jetzt nicht mehr', at0806: 'Keine Angabe' }),
      text('at0009', 'alkoholmenge', 'Übliche Menge und Getränk'), text('at0010', 'andere', 'Andere Substanzen'), memo('at0011', 'genuss_notiz', 'Notiz'),
    ] },
  ],
  fields: { packungsjahre: { readOnly: true, description: 'Zigaretten pro Tag geteilt durch 20, mal Jahre.' } },
  sections: [
    { key: 'wohnen', name: 'Wohnen und Versorgung', rows: [['wohnen_zeit', 'wohnen'], ['versorgung', 'pflegegrad'], ['zugang', 'angehoerige'], ['wohnen_notiz']] },
    { key: 'beruf', name: 'Beruf und Alltag', rows: [['beruf_zeit', 'erwerb'], ['beruf', 'belastung'], ['sprache', 'dolmetschen'], ['beruf_notiz']] },
    { key: 'genuss', name: 'Tabak und Alkohol', rows: [['genuss_zeit', 'rauchen'], ['zigaretten', 'raucherjahre', 'packungsjahre'], ['rauchfrei'], ['alkohol', 'alkoholmenge'], ['andere'], ['genuss_notiz']], script: skripte.genuss },
  ],
  queries: {
    wohnen: listOf(livingArchetype, { Wohnsituation: ['at0003'], Versorgung: ['at0004'], Pflegegrad: ['at0005'], Zugang: ['at0006'] }),
    beruf: listOf(workArchetype, { Erwerbssituation: ['at0003'], Beruf: ['at0004'], Sprache: ['at0006'], Dolmetschen: ['at0007'] }),
    genussmittel: listOf(substanceArchetype, { Rauchen: ['at0003'], Packungsjahre: ['at0006', 'magnitude'], Alkohol: ['at0008'], Menge: ['at0009'] }),
  },
  widgets: [
    { key: 'wohnen', name: 'Wohnen und Versorgung · Stand', query: 'wohnen', display: 'table', valueColumn: 'Wohnsituation', limit: 20, opens: 'wohnen' },
    { key: 'beruf', name: 'Beruf und Alltag · Stand', query: 'beruf', display: 'table', valueColumn: 'Erwerbssituation', limit: 20, opens: 'beruf' },
    { key: 'genuss', name: 'Tabak und Alkohol · Stand', query: 'genussmittel', display: 'table', valueColumn: 'Rauchen', limit: 20, opens: 'genuss' },
  ],
  pages: [{ id: 'sozialanamnese', title: 'Sozialanamnese', blocks: ['widget:wohnen', 'form:wohnen+', 'widget:beruf', 'form:beruf+', 'widget:genuss', 'form:genuss+'] }],
};

// --- overview --------------------------------------------------------------
const history = (slug, columns) => `SELECT o/data[at0001]/items[at0002]/value/value AS Eintrag, ${Object.entries(columns).map(([name, at]) => `o/data[at0001]/items[${at}]/value/value AS ${name}`).join(', ')}, o/data[at0001]/items[at0003]/value/value AS Erfasst ${from('EVALUATION', `openEHR-EHR-EVALUATION.onehr_${slug}.v0`)} WHERE ${EHR} ORDER BY o/data[at0001]/items[at0003]/value/value DESC LIMIT 50`;
const kurzuebersicht = {
  slug: 'kurzuebersicht', title: 'Kurzübersicht', category: 'Übersicht',
  description: 'Diagnosen, Allergien, Medikation und Eingriffe auf einer Seite, nur zur Ansicht. Eine leere Liste heißt: nichts dokumentiert, nicht: nichts vorhanden.',
  example: 'Mit einer Testperson öffnen, für die schon Einträge aus den Paketen Diagnosen, Allergien, Medikation und Eingriffe vorliegen.',
  entries: [], sections: [],
  queries: {
    diagnosen: `SELECT o/data[at0001]/items[at0002]/value/value AS Diagnose, o/data[at0001]/items[openEHR-EHR-CLUSTER.problem_qualifier.v2]/items[at0003]/value/value AS Status, o/data[at0001]/items[at0073]/value/value AS Sicherheit, o/data[at0001]/items[at0077]/value/value AS Beginn ${from('EVALUATION', 'openEHR-EHR-EVALUATION.problem_diagnosis.v1')} WHERE ${EHR} ORDER BY o/data[at0001]/items[at0002]/value/value LIMIT 50`,
    allergien: history('allergien', { Reaktion: 'at0006', Stand: 'at0005', Status: 'at0008' }),
    medikation: history('medikation', { Status: 'at0004', Staerke: 'at0006', Schema: 'at0009' }),
    eingriffe: history('eingriffe', { Zeitraum: 'at0007', Region: 'at0005', Seite: 'at0006' }),
  },
  widgets: [
    { key: 'allergien', name: 'Allergien und Unverträglichkeiten', query: 'allergien', display: 'table', valueColumn: 'Eintrag', limit: 50 },
    { key: 'diagnosen', name: 'Diagnosen', query: 'diagnosen', display: 'table', valueColumn: 'Diagnose', limit: 50 },
    { key: 'medikation', name: 'Medikation', query: 'medikation', display: 'table', valueColumn: 'Eintrag', limit: 50 },
    { key: 'eingriffe', name: 'Operationen und Eingriffe', query: 'eingriffe', display: 'table', valueColumn: 'Eintrag', limit: 50 },
  ],
  pages: [{ id: 'uebersicht', title: 'Kurzübersicht', columns: 2, blocks: ['widget:allergien', 'widget:diagnosen', 'widget:medikation', 'widget:eingriffe'],
    description: 'Eine leere Liste heißt: nichts dokumentiert. Sie belegt nicht, dass nichts vorliegt.' }],
};

module.exports = { pakete: [vitalzeichen, schmerz, pflegeassessment, sozialanamnese, kurzuebersicht] };
