/**
 * The people and documents of the demo. Everything here is made up; the names
 * say so. index.js writes them to ../patienten.json, with the values the form
 * scripts calculate (NEWS2, BMI, Barthel) already filled in.
 *
 * Times are relative: `-5 10:30` is half past ten, five days before the demo
 * was set up.
 */
const q = (magnitude, unit) => ({ magnitude, unit });

const vital = (zeit, [sys, dia, puls, af, spo2, temp], more = {}) => ({ section: 'vitalzeichen.alle', values: { zeit, bewusstsein: 'at0005', rr_sys: q(sys, 'mm[Hg]'), rr_dia: q(dia, 'mm[Hg]'),
  puls: q(puls, '/min'), af: q(af, '/min'), spo2: { numerator: spo2 }, temp: q(temp, 'Cel'), raumluft: 'true', ...more } });
const oxygen = (flow) => ({ raumluft: 'false', o2_fluss: q(flow, 'l/min') });
const weight = (zeit, kg, cm) => ({ section: 'vitalzeichen.koerpermasse', values: { zeit, gewicht: q(kg, 'kg'), ...(cm && { groesse: q(cm, 'cm') }) } });
const diagnosis = (zeit, diagnose, rolle, more = {}) => ({ section: 'demo_diagnose.diagnose', values: { zeit, diagnose, rolle: { haupt: 'at0064', neben: 'at0066' }[rolle], status: 'at0026', sicherheit: 'at0076', ...more } });
const allergy = (erfasst, ausloeser, reaktion, more = {}) => ({ section: 'demo_allergie.allergie', values: { erfasst, ausloeser, reaktion, art: 'at0400', stand: 'at0501', aktuell: 'at0800', ...more } });
const drug = (erfasst, praeparat, staerke, schema, grund, more = {}) => ({ section: 'demo_medikament.medikament', values: { erfasst, praeparat, staerke, schema, grund, form: 'Tablette', weg: 'Oral', einnahme: 'at0400', art: 'at0500', ...more } });
const RANGES = { Leukozyten: ['10*3/ul', '4,0–10,0'], CRP: ['mg/l', 'unter 5'], Hämoglobin: ['g/dl', '12,0–17,0'], Kreatinin: ['mg/dl', '0,5–1,2'], Natrium: ['mmol/l', '135–145'],
  Kalium: ['mmol/l', '3,5–5,1'], Glukose: ['mg/dl', '70–99 (nüchtern)'], HbA1c: ['%', 'unter 5,7'], 'NT-proBNP': ['pg/ml', 'unter 450'] };
const lab = (zeit, untersuchung, results, beurteilung) => ({ section: 'demo_labor.befund', values: { zeit, untersuchung, befundstatus: 'at0038', ...(beurteilung && { beurteilung }),
  werte: Object.entries(results).map(([analyt, value]) => ({ analyt, ergebnis: q(value, RANGES[analyt][0]), referenz: RANGES[analyt][1] })) } });
const STATE = { gut: 'at0200', leicht: 'at0201', deutlich: 'at0202' }, COURSE = { neu: 'at0300', besser: 'at0301', gleich: 'at0302' };
const assessment = (zeit, zustand, verlauf, zusammenfassung, empfehlung, begruendung) => ({ section: 'demo_einschaetzung.einschaetzung',
  values: { zeit, zustand: STATE[zustand], verlauf: COURSE[verlauf], zusammenfassung, empfehlung, ...(begruendung && { begruendung }) } });
const pain = (zeit, ruhe, belastung, more = {}) => ({ section: 'schmerz.voll', values: { zeit, quelle: 'at1300', ruhe, belastung, akzeptabel: 3, ...more } });

const admission = (...parts) => ({ form: 'demo_aufnahme', parts });
const vitals = (...args) => ({ form: 'vitalzeichen', parts: [vital(...args)] });
const weighed = (...args) => ({ form: 'vitalzeichen', parts: [weight(...args)] });
const labs = (...args) => ({ form: 'demo_labor', parts: [lab(...args)] });
const painful = (...args) => ({ form: 'schmerz', parts: [pain(...args)] });
const barthel = (zeit, anlass, codes) => ({ form: 'pflegeassessment', parts: [{ section: 'pflegeassessment.barthel', values: { zeit, anlass, ...Object.fromEntries(
  ['essen', 'transfer', 'waschen', 'toilette', 'baden', 'gehen', 'treppe', 'ankleiden', 'stuhl', 'harn'].map((id, index) => [id, `at${10 + index}${String(codes[index]).padStart(2, '0')}`])) } }] });

module.exports = [
  { patientId: 'DEMO-001', firstName: 'Anna', lastName: 'Beispiel', birthDate: '1952-03-14', gender: 'female',
    documents: [
      admission(
        vital('-5 10:30', [104, 62, 112, 24, 91, 39.1], { ...oxygen(2), groesse: q(164, 'cm'), gewicht: q(68, 'kg'), notiz: 'Atemnot seit zwei Tagen, produktiver Husten.' }),
        diagnosis('-5 10:45', 'Ambulant erworbene Pneumonie', 'haupt', { schweregrad: 'at0048', beginn: '-7 08:00', region: 'Rechter Unterlappen' }),
        diagnosis('-5 10:46', 'Arterielle Hypertonie', 'neben', { schweregrad: 'at0047' }),
        allergy('-5 10:50', 'Penicillin', 'Juckender Hautausschlag am Rumpf zwei Tage nach Beginn der Einnahme.'),
        drug('-5 10:55', 'Ramipril', '5 mg', '1-0-0', 'Blutdruck'),
        drug('-5 10:56', 'Levofloxacin', '500 mg', '1-0-1', 'Pneumonie bei Penicillinallergie', { form: 'Infusion', weg: 'Intravenös', beginn: '-5 11:30' }),
        lab('-5 11:00', 'Aufnahmelabor', { Leukozyten: 15.8, CRP: 186, Hämoglobin: 12.9, Kreatinin: 1.1, Natrium: 134, Kalium: 4.1 }, 'Deutlich erhöhte Entzündungswerte.'),
        assessment('-5 11:20', 'deutlich', 'neu', 'Fieber, Atemnot und erhöhte Entzündungswerte passen zu einer Pneumonie rechts basal.', 'Sauerstoffgabe, Antibiose intravenös, Vitalzeichen alle vier Stunden.', 'NEWS2 im hohen Bereich, Penicillinallergie bekannt.'),
      ),
      vitals('-4 08:00', [108, 64, 104, 22, 93, 38.6], oxygen(2)),
      vitals('-4 18:00', [112, 68, 98, 21, 94, 38.2], oxygen(2)),
      vitals('-3 08:00', [118, 70, 92, 20, 95, 37.8], oxygen(1)),
      labs('-3 08:30', 'Verlaufskontrolle', { Leukozyten: 11.9, CRP: 112, Kreatinin: 1.0, Natrium: 136, Kalium: 4.0 }),
      admission(assessment('-3 10:00', 'leicht', 'besser', 'Fieber rückläufig, weniger Atemnot. CRP fällt.', 'Antibiose fortsetzen, Sauerstoff ausschleichen.')),
      vitals('-2 08:00', [122, 74, 84, 18, 95, 37.3]),
      vitals('-1 08:00', [126, 76, 78, 16, 97, 36.8]),
      labs('-1 08:30', 'Verlaufskontrolle', { Leukozyten: 8.4, CRP: 41, Kreatinin: 0.9, Natrium: 138, Kalium: 4.2 }),
      admission(assessment('-1 10:00', 'gut', 'besser', 'Kein Fieber mehr, Sättigung ohne Sauerstoff stabil.', 'Umstellung auf Tabletten, Entlassung für morgen planen.')),
    ] },
  { patientId: 'DEMO-002', firstName: 'Bernd', lastName: 'Muster', birthDate: '1968-11-02', gender: 'male',
    documents: [
      admission(
        vital('-180 09:00', [148, 92, 80, 14, 98, 36.6], { groesse: q(178, 'cm'), gewicht: q(102, 'kg') }),
        diagnosis('-180 09:15', 'Diabetes mellitus Typ 2', 'haupt', { schweregrad: 'at0048' }),
        diagnosis('-180 09:16', 'Adipositas', 'neben'),
        drug('-180 09:20', 'Metformin', '1000 mg', '1-0-1', 'Diabetes mellitus Typ 2'),
        lab('-180 09:30', 'Diabeteskontrolle', { Glukose: 198, HbA1c: 8.9, Kreatinin: 0.9 }),
        assessment('-180 09:45', 'gut', 'neu', 'Neu entdeckter Diabetes, keine Zeichen einer Stoffwechselentgleisung.', 'Metformin beginnen, Schulung und Ernährungsberatung, Kontrolle in drei Monaten.'),
      ),
      weighed('-90 09:00', 97.5, 178),
      labs('-90 09:10', 'Diabeteskontrolle', { Glukose: 156, HbA1c: 7.8, Kreatinin: 0.9 }),
      weighed('-7 09:00', 93.8, 178),
      labs('-7 09:10', 'Diabeteskontrolle', { Glukose: 128, HbA1c: 6.9, Kreatinin: 1.0 }, 'Zielwert erreicht.'),
    ] },
  { patientId: 'DEMO-003', firstName: 'Clara', lastName: 'Testfall', birthDate: '1944-07-21', gender: 'female',
    documents: [
      admission(
        vital('-6 08:00', [134, 78, 76, 16, 96, 36.9], { groesse: q(160, 'cm'), gewicht: q(59, 'kg') }),
        diagnosis('-6 08:15', 'Zustand nach Hüftgelenkersatz rechts', 'haupt', { region: 'Rechte Hüfte', beginn: '-7 09:00' }),
        allergy('-6 08:20', 'Pflaster (Kleber)', 'Rötung an der Klebestelle.', { art: 'at0401' }),
        drug('-6 08:25', 'Ibuprofen', '400 mg', '1-1-1', 'Schmerzen nach der Operation'),
        drug('-6 08:26', 'Metamizol', '500 mg', 'bei Bedarf, höchstens 4 Tabletten am Tag', 'Schmerzspitzen', { art: 'at0501' }),
      ),
      painful('-6 09:00', 6, 8, { ort: 'Rechte Hüfte', art: 'at1501', massnahme: 'at1901', massnahme_text: 'Bedarfsmedikation laut Plan', kontrolle: '-6 09:45', danach: 4 }),
      painful('-5 09:00', 5, 7, { ort: 'Rechte Hüfte', art: 'at1501', massnahme: 'at1902', massnahme_text: 'Lagerung mit Kissen', kontrolle: '-5 09:30', danach: 4 }),
      painful('-3 09:00', 3, 5, { ort: 'Rechte Hüfte', art: 'at1500' }),
      painful('-1 09:00', 2, 3, { ort: 'Rechte Hüfte', art: 'at1500' }),
      barthel('-6 11:00', 'at0005', [5, 5, 0, 5, 0, 5, 0, 5, 10, 5]),
      barthel('-1 11:00', 'at0006', [10, 10, 5, 10, 0, 10, 5, 5, 10, 10]),
      { form: 'pflegeassessment', parts: [{ section: 'pflegeassessment.sturz', values: { sturz_zeit: '-6 11:15', einschaetzung: 'at1101', gestuerzt: 'true', gang: 'true', schwindel: 'false', sturz_massnahmen: 'Aufstehen nur in Begleitung, Gehwagen am Bett.' } }] },
    ] },
  { patientId: 'DEMO-004', firstName: 'David', lastName: 'Probe', birthDate: '1985-05-30', gender: 'male',
    documents: [
      admission(
        diagnosis('-21 14:00', 'Unspezifischer Kreuzschmerz', 'haupt', { schweregrad: 'at0048', sicherheit: 'at0075', region: 'Lendenwirbelsäule' }),
        assessment('-21 14:20', 'gut', 'neu', 'Keine Warnzeichen, keine neurologischen Ausfälle.', 'Bewegung statt Schonung, Physiotherapie, Kontrolle in zwei Wochen.'),
      ),
      painful('-21 14:10', 4, 7, { ort: 'Unterer Rücken', art: 'at1503', zeitmuster: 'at1603', seit: 'drei Wochen', einfluss: 'Schlimmer nach langem Sitzen, besser beim Gehen.' }),
      painful('-7 14:10', 2, 4, { ort: 'Unterer Rücken', art: 'at1503' }),
      { form: 'sozialanamnese', parts: [
        { section: 'sozialanamnese.beruf', values: { beruf_zeit: '-21 14:15', erwerb: 'at0300', beruf: 'Softwareentwicklung', belastung: 'Überwiegend sitzend', dolmetschen: 'false' } },
        { section: 'sozialanamnese.genuss', values: { genuss_zeit: '-21 14:16', rauchen: 'at0301', zigaretten: 10, raucherjahre: q(8, 'a'), rauchfrei: 'vor fünf Jahren', alkohol: 'at0801' } },
      ] },
    ] },
  { patientId: 'DEMO-005', firstName: 'Eva', lastName: 'Exempel', birthDate: '1939-01-09', gender: 'female',
    documents: [
      admission(
        vital('-8 09:30', [146, 84, 94, 21, 93, 36.5], { rhythmus: 'at1028', groesse: q(158, 'cm'), gewicht: q(74.6, 'kg'), notiz: 'Beinödeme beidseits.' }),
        diagnosis('-8 09:45', 'Chronische Herzinsuffizienz, akut verschlechtert', 'haupt', { schweregrad: 'at0049' }),
        diagnosis('-8 09:46', 'Vorhofflimmern', 'neben'),
        drug('-8 09:50', 'Bisoprolol', '2,5 mg', '1-0-0', 'Herzfrequenz'),
        drug('-8 09:51', 'Furosemid', '40 mg', '1-1-0', 'Ausschwemmung', { beginn: '-8 10:00' }),
        lab('-8 10:00', 'Aufnahmelabor', { 'NT-proBNP': 6840, Kreatinin: 1.2, Natrium: 133, Kalium: 4.3 }),
        assessment('-8 10:20', 'deutlich', 'neu', 'Überwässerung bei bekannter Herzinsuffizienz.', 'Entwässern, täglich wiegen, Nierenwerte und Kalium kontrollieren.'),
      ),
      weighed('-7 07:00', 73.4),
      weighed('-6 07:00', 72.1),
      weighed('-5 07:00', 71.0),
      weighed('-3 07:00', 69.8),
      labs('-3 08:00', 'Verlaufskontrolle', { 'NT-proBNP': 3120, Kreatinin: 1.5, Natrium: 135, Kalium: 3.6 }, 'Kreatinin ansteigend, Kalium im unteren Bereich.'),
      vitals('-1 07:00', [128, 74, 76, 16, 96, 36.4], { rhythmus: 'at1028', gewicht: q(69.2, 'kg') }),
      labs('-1 08:00', 'Verlaufskontrolle', { 'NT-proBNP': 1980, Kreatinin: 1.4, Natrium: 136, Kalium: 4.0 }),
    ] },
  { patientId: 'DEMO-006', firstName: 'Fritz', lastName: 'Leer', birthDate: '2001-09-17', gender: 'male',
    documents: [] },
];
