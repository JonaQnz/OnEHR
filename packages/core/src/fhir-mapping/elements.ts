import { msg, t } from '../i18n';
import { codeSystemName } from './resource';

/** What an element holds, reduced to what matters when picking a target for a form field. */
export type FhirElementKind =
  | 'code' | 'concept' | 'text' | 'date' | 'time' | 'duration'
  | 'quantity' | 'number' | 'boolean' | 'identifier' | 'reference';

export interface FhirElement {
  /** Below the resource, without its type: `effectivePeriod.start`. */
  path: string;
  kind: FhirElementKind;
  label: string;
  /** FHIR R4 demands it, or the resource is of no use without it. */
  required: boolean;
  /** Can hold several entries, so several fields may share it. */
  list: boolean;
  /** Lower case words, English and German, by which a field's name points here. */
  words: string[];
}

/**
 * The elements of FHIR R4 that form data can sensibly go to, by resource type.
 * One line per element: `path|kind|label|words`. `!` marks a required element,
 * `*` one that takes several entries. Purely administrative elements (id,
 * meta, subject) are left out: nobody maps a form field to them. The label is
 * German here and translated when read.
 */
const CASE = 'encounter.identifier.value|identifier|Fallnummer|case fall encounter aufenthalt';
const CONTEXT_CASE = 'context.identifier.value|identifier|Fallnummer|case fall encounter aufenthalt';
const IDENTIFIER = 'identifier.value*|identifier|Kennung|report bericht kennung identifier id';
const NOTE = 'note.text*|text|Kommentar|comment kommentar bemerkung notiz anmerkung note hinweis description beschreibung';
const ORDER = 'basedOn.identifier.value*|identifier|Auftragsnummer|requester order auftrag anforderung';
const REASON = 'reasonCode*|concept|Grund|reason grund indication indikation anlass';

const dosage = (root: string): string[] => [
  `${root}.text*|text|Dosierung als Text|dose description timing dosisbeschreibung dosierung einnahme`,
  `${root}.sequence*|number|Reihenfolge der Dosierung|dosage sequence reihenfolge dosierungsreihenfolge`,
  `${root}.patientInstruction*|text|Anweisung für Patienten|patient instruction information anweisung patientenhinweis patienteninformation`,
  `${root}.additionalInstruction*|concept|Zusatzhinweis|additional instruction zusatz`,
  `${root}.asNeededBoolean*|boolean|Bei Bedarf|required bedarf needed`,
  `${root}.asNeededCodeableConcept*|concept|Bei Bedarf, wenn|required criterion bedarf kriterium`,
  `${root}.timing.repeat.frequency*|number|Häufigkeit|frequency frequenz häufigkeit`,
  `${root}.timing.repeat.timeOfDay*|time|Uhrzeit der Gabe|specific time uhrzeit`,
  `${root}.timing.repeat.boundsPeriod.start*|date|Gabe von|start beginn`,
  `${root}.timing.repeat.boundsPeriod.end*|date|Gabe bis|end ende stop`,
  `${root}.site*|concept|Ort der Gabe|site body ort körperstelle applikationsort`,
  `${root}.route*|concept|Verabreichungsweg|route weg applikationsweg verabreichungsweg`,
  `${root}.method*|concept|Art der Gabe|method methode verabreichung verabreichungsmethode`,
];

const ELEMENTS: Record<string, string[]> = {
  AllergyIntolerance: [
    'code!|concept|Allergen|substance substanz stoff allergen causative agent',
    'clinicalStatus|concept|Klinischer Status|active inactive status aktiv inaktiv klinischer',
    'verificationStatus|concept|Sicherheit der Angabe|verification status verifizierungsstatus bestätigt certainty gewissheit sicherheit',
    'type|code|Art der Unverträglichkeit|mechanism reaction type mechanismus art allergie',
    'category*|code|Kategorie|category kategorie',
    'criticality|code|Gefährdung|criticality kritikalität gefährdung risiko',
    'onsetDateTime|date|Erstmals aufgetreten|onset first beginn erste erstmals',
    'lastOccurrence|date|Zuletzt aufgetreten|onset last letzte zuletzt',
    'recordedDate|date|Erfasst am|updated recorded last aktualisiert erfasst dokumentiert dokument case started',
    'recorder.display|text|Erfasst von|recorder erfasser dokumentierender composer verfasser',
    'asserter.display|text|Angabe von|asserter informant auskunft',
    'reaction.manifestation*|concept|Symptom der Reaktion|manifestation symptom',
    'reaction.description*|text|Beschreibung der Reaktion|reaction description beschreibung',
    'reaction.onset*|date|Reaktion begann am|onset reaction beginn',
    'reaction.severity*|code|Schweregrad der Reaktion|severity schweregrad schwere',
    'reaction.substance*|concept|Auslöser der Reaktion|specific substance auslöser',
    'reaction.exposureRoute*|concept|Aufnahmeweg|route exposure aufnahmeweg expositionsweg',
    'reaction.note.text*|text|Kommentar zur Reaktion|reaction comment event',
    NOTE, CASE, IDENTIFIER,
  ],
  Composition: [
    'title!|text|Titel|title titel überschrift name',
    'type!|concept|Dokumenttyp|type typ typcode kdl class dokumentenart',
    'status!|code|Status|status',
    'category*|concept|Dokumentklasse|category class klasse klassencode kategorie',
    'date!|date|Datum des Dokuments|date datum authoring erstellt time zeitpunkt dokument',
    'author.display!*|text|Verfasst von|author autor composer verfasser name',
    'author.identifier.value*|identifier|Kennung des Verfassers|author identifier autor kennung',
    'confidentiality|code|Vertraulichkeit|confidentiality vertraulichkeit',
    'attester.time*|date|Freigegeben am|attested signed freigabe unterschrift validation',
    'custodian.display|text|Verwahrende Stelle|custodian organisation einrichtung',
    'event.code*|concept|Dokumentiertes Ereignis|event ereignis',
    'event.period.start*|date|Ereignis von|event start beginn',
    'event.period.end*|date|Ereignis bis|event end ende',
    'section.title*|text|Abschnittsüberschrift|section title abschnitt überschrift heading',
    'section.code*|concept|Art des Abschnitts|section abschnitt abschnittsart',
    'section.text.div*|text|Text des Abschnitts|section text abschnitt inhalt content formatted',
    'section.entry.identifier.value*|identifier|Verknüpftes Objekt|related object identifier verknüpft',
    CASE, IDENTIFIER,
  ],
  Condition: [
    'code!|concept|Diagnose|problem diagnosis name diagnose code coding mehrfachkodierung',
    'clinicalStatus|concept|Klinischer Status|status active inactive aktiv inaktiv klinischer resolution remission',
    'verificationStatus|concept|Diagnosesicherheit|status certainty diagnostic verification sicherheit gesichert verdacht',
    'category*|concept|Diagnosekategorie|category diagnostic kategorie diagnosetyp admission aufnahmediagnose',
    'severity|concept|Schweregrad|severity schweregrad schwere',
    'bodySite*|concept|Körperstelle|body site körperstelle lokalisation anatomical structure laterality seite',
    'onsetDateTime|date|Beginn|onset beginn date auftreten seit',
    'onsetString|text|Beginn als Text|onset beginn',
    'abatementDateTime|date|Abgeklungen am|resolution abatement ende abgeklungen genesung',
    'recordedDate|date|Festgestellt am|clinically recognised recognized recorded erkannt festgestellt feststellung dokumentiert dokument case started',
    'recorder.display|text|Erfasst von|recorder erfasser composer verfasser',
    'asserter.display|text|Festgestellt von|asserter diagnostiziert arzt',
    'stage.summary*|concept|Stadium|stage stadium staging grading tnm',
    'stage.type*|concept|Art des Stadiums|stage type classification klassifikation',
    'evidence.code*|concept|Befund als Beleg|evidence clinical beleg nachweis',
    'evidence.detail.display*|text|Beleg als Text|evidence result beleg',
    NOTE, CASE, IDENTIFIER,
  ],
  DiagnosticReport: [
    'code!|concept|Untersuchung|test name labortest bezeichnung untersuchung panel',
    'status!|code|Status|overall test status befundstatus',
    'category*|concept|Fachbereich|diagnostic service category fachbereich kategorie',
    'effectiveDateTime|date|Zeitpunkt der Untersuchung|collection date time entnahme zeitpunkt',
    'effectivePeriod.start|date|Untersuchung von|start beginn lower',
    'effectivePeriod.end|date|Untersuchung bis|end ende upper',
    'issued|date|Freigegeben am|status timestamp issued validation freigabe befundet',
    'performer.display*|text|Durchgeführt von|performer organisation labor durchgeführt durchführender',
    'resultsInterpreter.display*|text|Befundet von|interpreter befunder composer verfasser',
    'specimen.identifier.value*|identifier|Probennummer|specimen identifier probe probennummer',
    'result.identifier.value*|identifier|Einzelergebnis|analyte result einzelwert ergebnis',
    'conclusion|text|Beurteilung|conclusion beurteilung fazit interpretation zusammenfassung',
    'conclusionCode*|concept|Beurteilung als Code|test diagnosis conclusion diagnose',
    ORDER, CASE, IDENTIFIER,
  ],
  Immunization: [
    'vaccineCode!|concept|Impfstoff|vaccine immunisation item impfstoff name',
    'status!|code|Status|status careflow',
    'statusReason|concept|Grund, wenn nicht geimpft|reason not status grund',
    'occurrenceDateTime!|date|Geimpft am|date time administration impfdatum',
    'recorded|date|Erfasst am|recorded erfasst',
    'primarySource|boolean|Angabe aus erster Hand|primary source quelle',
    'manufacturer.display|text|Hersteller|manufacturer hersteller',
    'lotNumber|text|Chargennummer|batch lot charge chargennummer',
    'expirationDate|date|Haltbar bis|expiry expiration haltbar ablauf',
    'site|concept|Impfstelle|site body impfstelle körperstelle',
    'route|concept|Verabreichungsweg|route weg',
    'doseQuantity|quantity|Impfdosis|dose amount dosis menge',
    'performer.actor.display*|text|Geimpft von|performer impfarzt name composer verfasser',
    'performer.actor.identifier.value*|identifier|Kennung der impfenden Person|performer identifier',
    'protocolApplied.series*|text|Impfserie|series sequence serie',
    'protocolApplied.targetDisease*|concept|Impfung gegen|target disease krankheit erkrankung impfung',
    'protocolApplied.doseNumberPositiveInt*|number|Dosisnummer|dose number dosisnummer',
    'protocolApplied.doseNumberString*|text|Dosisnummer als Text|dose number dosisnummer',
    'protocolApplied.seriesDosesPositiveInt*|number|Empfohlene Dosen|recommended doses empfohlen',
    'protocolApplied.seriesDosesString*|text|Empfohlene Dosen als Text|recommended doses empfohlen',
    'reaction.date*|date|Impfreaktion am|reaction impfreaktion',
    REASON, NOTE, CASE, IDENTIFIER,
  ],
  MedicationAdministration: [
    'medicationCodeableConcept!|concept|Medikament|medication item name medikament arzneimittel wirkstoff',
    'medicationReference.display|text|Medikament als Text|medication description medikament beschreibung',
    'status!|code|Status|status',
    'statusReason*|concept|Grund, wenn nicht gegeben|reason status grund ausgelassen',
    'effectiveDateTime!|date|Gegeben am|time administered zeitpunkt gabe',
    'effectivePeriod.start|date|Gabe von|start beginn',
    'effectivePeriod.end|date|Gabe bis|end ende',
    'performer.actor.display*|text|Gegeben von|performer person name durchgeführt composer verfasser',
    'performer.actor.identifier.value*|identifier|Kennung der gebenden Person|performer identifier identifikator',
    'request.identifier.value|identifier|Nummer der Verordnung|order verordnung id',
    'device.display*|text|Hilfsmittel|device gerät pumpe',
    'dosage.text|text|Dosierung als Text|dose description dosisbeschreibung',
    'dosage.dose|quantity|Dosis|dose dosis menge amount',
    'dosage.rateQuantity|quantity|Laufrate|rate rate laufrate verabreichungsrate',
    'dosage.site|concept|Ort der Gabe|site body ort körperstelle',
    'dosage.route|concept|Verabreichungsweg|route weg verabreichungsweg',
    'dosage.method|concept|Art der Gabe|method methode verabreichung verabreichungsmethode',
    REASON, NOTE, CONTEXT_CASE, IDENTIFIER,
  ],
  MedicationRequest: [
    'medicationCodeableConcept!|concept|Medikament|medication item name medikament arzneimittel wirkstoff',
    'medicationReference.display|text|Medikament als Text|medication description medikament beschreibung',
    'status!|code|Status|status',
    'statusReason|concept|Grund des Status|status reason grund',
    'intent!|code|Verbindlichkeit|intent absicht',
    'category*|concept|Bereich|category kategorie bereich',
    'priority|code|Dringlichkeit|priority urgency dringlichkeit',
    'authoredOn|date|Verordnet am|authored written order start date verordnet ausgestellt dokument',
    'requester.display|text|Verordnet von|requester prescriber verordner composer verfasser',
    ...dosage('dosageInstruction'),
    'dosageInstruction.doseAndRate.doseQuantity*|quantity|Dosis|dose amount dosis menge',
    'dosageInstruction.doseAndRate.rateQuantity*|quantity|Laufrate|rate administration laufrate',
    'dispenseRequest.quantity|quantity|Abgabemenge|dispense amount supply abgabe packung',
    'dispenseRequest.numberOfRepeatsAllowed|number|Wiederholungen|repeats authorised refill wiederholung',
    'dispenseRequest.validityPeriod.start|date|Einlösbar ab|valid start gültig',
    'dispenseRequest.validityPeriod.end|date|Einlösbar bis|expiry valid until gültig',
    'substitution.allowedBoolean|boolean|Austausch erlaubt|substitution brand austausch aut idem',
    REASON, NOTE, ORDER, CASE, IDENTIFIER,
  ],
  MedicationStatement: [
    'medicationCodeableConcept!|concept|Medikament|medication item name medikament arzneimittel wirkstoff',
    'medicationReference.display|text|Medikament als Text|medication description medikament beschreibung',
    'status!|code|Status|status',
    'statusReason*|concept|Grund des Status|status reason grund',
    'category|concept|Bereich|category kategorie',
    'effectiveDateTime|date|Zeitpunkt der Einnahme|last administered zeitpunkt einnahme',
    'effectivePeriod.start|date|Einnahme von|start startzeit beginn seit first',
    'effectivePeriod.end|date|Einnahme bis|end ende endzeit stop discontinued abgesetzt',
    'dateAsserted|date|Angegeben am|asserted angegeben reviewed erhoben',
    'informationSource.display|text|Angabe von|source information quelle auskunft composer verfasser',
    ...dosage('dosage'),
    'dosage.doseAndRate.doseQuantity*|quantity|Dosis|dose amount dosis menge',
    'dosage.doseAndRate.rateQuantity*|quantity|Laufrate|rate administration laufrate',
    REASON, NOTE, CONTEXT_CASE, IDENTIFIER,
  ],
  Observation: [
    'code!|concept|Was gemessen wurde|service analyte name test analyt parameter',
    'status!|code|Status|status result',
    'category*|concept|Kategorie|category kategorie bereich entry service',
    'effectiveDateTime|date|Zeitpunkt der Messung|time zeitpunkt date messung datum gemessen',
    'effectivePeriod.start|date|Messung von|start beginn lower von',
    'effectivePeriod.end|date|Messung bis|end ende upper bis',
    'issued|date|Freigegeben am|validation issued status result timestamp freigabe validiert',
    'valueQuantity|quantity|Messwert|value rate result analyte wert messwert ergebnis',
    'valueCodeableConcept|concept|Ergebnis als Auswahl|result analyte value ergebnis befund',
    'valueString|text|Ergebnis als Text|result analyte value ergebnis text befund',
    'valueBoolean|boolean|Ergebnis ja/nein|result value ergebnis',
    'valueInteger|number|Ergebnis als ganze Zahl|total score count result summe punktwert anzahl',
    'valueDateTime|date|Ergebnis als Datum|result value ergebnis',
    'component.valueQuantity*|quantity|Teilwert|systolic diastolic mean systolisch diastolisch teilwert',
    'component.valueCodeableConcept*|concept|Teilergebnis als Auswahl|response score teilergebnis',
    'component.valueInteger*|number|Teilergebnis als ganze Zahl|sequence count anzahl',
    'component.valueString*|text|Teilergebnis als Text|teilergebnis angabe',
    'component.valueBoolean*|boolean|Teilergebnis ja/nein|teilergebnis angabe',
    'interpretation*|concept|Bewertung|interpretation bewertung beurteilung auswertung',
    'bodySite|concept|Messort|location body site measurement anatomical messort körperstelle anatomische lokalisation',
    'method|concept|Messmethode|method methode messverfahren',
    'device.display|text|Messgerät|device gerät messgerät',
    'performer.display*|text|Gemessen von|performer untersucher durchgeführt durchführender composer verfasser',
    'specimen.identifier.value|identifier|Probennummer|specimen probe probennummer',
    'referenceRange.text*|text|Referenzbereich|reference range guidance textual referenzbereich normbereich',
    'referenceRange.low*|quantity|Referenz unten|reference lower untere',
    'referenceRange.high*|quantity|Referenz oben|reference upper obere',
    'dataAbsentReason|concept|Grund für fehlenden Wert|absent reason fehlend unanswered',
    NOTE, ORDER, CASE, IDENTIFIER,
  ],
  Patient: [
    'name.family!*|text|Nachname|family nachname familienname name',
    'name.given!*|text|Vorname|given vorname first',
    'name.prefix*|text|Titel|prefix titel akademischer',
    'name.suffix*|text|Namenszusatz|suffix namenszusatz',
    'gender|code|Geschlecht|gender geschlecht administrative',
    'birthDate|date|Geburtsdatum|birth geburtsdatum geboren',
    'deceasedBoolean|boolean|Verstorben|deceased death verstorben',
    'deceasedDateTime|date|Verstorben am|death deceased todesdatum todeszeitpunkt sterbedatum',
    'address.line*|text|Straße und Hausnummer|street straße hausnummer line',
    'address.postalCode*|text|Postleitzahl|postal postleitzahl plz',
    'address.city*|text|Ort|city stadt gemeinde ort',
    'address.state*|text|Bundesland|state bundesland region',
    'address.country*|text|Land|country land staat',
    'telecom.value*|text|Telefon oder E-Mail|phone telefon email mail kontakt nummer telecom',
    'maritalStatus|concept|Familienstand|marital familienstand',
    'communication.language*|concept|Sprache|language sprache muttersprache',
    'contact.name.family*|text|Kontaktperson|contact kontaktperson angehörige',
    'contact.relationship*|concept|Beziehung der Kontaktperson|relationship role beziehung rolle',
    'generalPractitioner.display*|text|Hausarzt|practitioner hausarzt',
    'identifier.value*|identifier|Patientennummer|insurance versicherungsnummer versichertennummer kennung identifier',
  ],
  Procedure: [
    'code!|concept|Maßnahme|procedure name maßnahme prozedur eingriff',
    'status!|code|Status|status careflow',
    'statusReason|concept|Grund, wenn nicht erfolgt|reason status grund',
    'category|concept|Kategorie|category kategorie type',
    'performedDateTime|date|Durchgeführt am|time performed datum durchgeführt',
    'performedPeriod.start|date|Durchführung von|start beginn',
    'performedPeriod.end|date|Durchführung bis|end ende final',
    'performer.actor.display*|text|Durchgeführt von|performer operateur durchgeführt',
    'location.display|text|Ort der Durchführung|location ort raum',
    'bodySite*|concept|Körperstelle|body site laterality körperstelle lokalisation seite',
    'outcome|concept|Ergebnis|outcome ergebnis',
    'complication*|concept|Komplikation|complication komplikation',
    'followUp*|concept|Nachsorge|follow nachsorge nachbehandlung',
    'usedCode*|concept|Verwendetes Material|device used implant material',
    'recorder.display|text|Erfasst von|recorder erfasser composer verfasser',
    REASON, NOTE, ORDER, CASE, IDENTIFIER,
  ],
  ServiceRequest: [
    'code!|concept|Angeforderte Leistung|service name leistung anforderung',
    'status!|code|Status|status',
    'intent!|code|Verbindlichkeit|intent absicht',
    'category*|concept|Art der Leistung|service type category art kategorie',
    'priority|code|Dringlichkeit|urgency priority dringlichkeit',
    'orderDetail*|concept|Genauere Angaben|order detail genauere einzelheiten',
    'occurrenceDateTime|date|Gewünscht am|service due termin gewünscht fällig',
    'occurrencePeriod.start|date|Gewünscht von|service period start beginn lower',
    'occurrencePeriod.end|date|Gewünscht bis|service period expiry ende end upper',
    'asNeededBoolean|boolean|Bei Bedarf|needed bedarf',
    'authoredOn|date|Angefordert am|authored requested angefordert ausgestellt dokument',
    'requester.display|text|Angefordert von|requester anforderer composer verfasser',
    'performer.display*|text|Ausführende Stelle|receiver performer empfänger organisation',
    'specimen.identifier.value*|identifier|Probennummer|specimen probe',
    'supportingInfo.display*|text|Zusatzinformationen|supplementary information supporting zusatzinformation',
    'bodySite*|concept|Körperstelle|body site körperstelle',
    'patientInstruction|text|Hinweis für Patienten|patient instruction patientenhinweis',
    'requisition.value|identifier|Sammelauftrag|group requisition sammelauftrag',
    REASON, NOTE, CASE, IDENTIFIER,
  ],
  Specimen: [
    'type!|concept|Art der Probe|specimen type probenart material',
    'status|code|Status|status',
    'receivedTime|date|Eingegangen am|received date eingang eingegangen',
    'accessionIdentifier.value|identifier|Eingangsnummer|laboratory specimen identifier eingangsnummer',
    'collection.collectedDateTime|date|Entnommen am|collection date time entnahme entnommen',
    'collection.collectedPeriod.start|date|Entnahme von|collection lower start',
    'collection.collectedPeriod.end|date|Entnahme bis|collection upper end',
    'collection.duration|duration|Dauer der Entnahme|collection duration dauer',
    'collection.collector.display|text|Entnommen von|collector entnehmer specimen',
    'collection.quantity|quantity|Entnommene Menge|volume weight quantity menge collected',
    'collection.method|concept|Art der Entnahme|sampling collection method entnahmemethode',
    'collection.bodySite|concept|Entnahmestelle|body site anatomical entnahmestelle',
    'collection.fastingStatusCodeableConcept|concept|Nüchtern|fasting status nüchtern',
    'processing.description*|text|Aufbereitung als Text|processing description aufbereitung',
    'processing.procedure*|concept|Aufbereitung|processing procedure preparation aufbereitung',
    'processing.timeDateTime*|date|Aufbereitet am|processing time aufbereitung',
    'container.type*|concept|Behälter|container type behälter röhrchen',
    'container.description*|text|Behälter als Text|container description',
    'container.identifier.value*|identifier|Behälternummer|container identifier behälternummer',
    'container.capacity*|quantity|Fassungsvermögen|capacity container fassungsvermögen',
    'container.specimenQuantity*|quantity|Menge im Behälter|quantity in container volume weight',
    'container.additiveCodeableConcept*|concept|Zusatzstoff|additive zusatz',
    'condition*|concept|Zustand der Probe|condition quality adequacy zustand qualität',
    'request.identifier.value*|identifier|Auftragsnummer|requester order auftrag',
    'parent.identifier.value*|identifier|Ursprungsprobe|parent specimen ursprungsprobe',
    NOTE, IDENTIFIER,
  ],
};

const RESOURCE_LABELS: Record<string, string> = {
  AllergyIntolerance: msg('Allergie'),
  Composition: msg('Dokument'),
  Condition: msg('Diagnose'),
  DiagnosticReport: msg('Befundbericht'),
  Immunization: msg('Impfung'),
  MedicationAdministration: msg('Medikamentengabe'),
  MedicationRequest: msg('Verordnung'),
  MedicationStatement: msg('Medikationsangabe'),
  Observation: msg('Messwert oder Beobachtung'),
  Patient: 'Patient',
  Procedure: msg('Maßnahme'),
  ServiceRequest: msg('Anforderung'),
  Specimen: msg('Probe'),
};

function parse(line: string): FhirElement {
  const [head = '', kind = 'text', label = '', words = ''] = line.split('|');
  return {
    path: head.replace(/[!*]+$/, ''), kind: kind as FhirElementKind, get label() { return t(label); },
    required: /!/.test(head), list: /\*/.test(head), words: words.split(' ').filter(Boolean),
  };
}

const parsed = new Map<string, FhirElement[]>();

/** Empty for a resource type this list does not know. */
export function fhirElements(resourceType: string): FhirElement[] {
  let elements = parsed.get(resourceType);
  if (!elements) {
    elements = (ELEMENTS[resourceType] ?? []).map(parse);
    parsed.set(resourceType, elements);
  }
  return elements;
}

export const FHIR_RESOURCE_TYPES: ReadonlyArray<{ type: string; label: string }> =
  Object.keys(ELEMENTS).map((type) => ({ type, get label() { return fhirResourceLabel(type); } }));

export function fhirResourceLabel(resourceType: string): string {
  return t(RESOURCE_LABELS[resourceType] ?? resourceType);
}

const COMPONENTS: Record<string, string> = {
  '8480-6': msg('systolisch'), '8462-4': msg('diastolisch'), '8478-0': msg('Mitteldruck'),
  '9267-6': msg('Augen öffnen'), '9268-4': msg('Motorik'), '9270-0': msg('Verbale Antwort'),
};
const EXTENSIONS: Record<string, string> = {
  'icd-10-gm-diagnosesicherheit': msg('Diagnosesicherheit'), seitenlokalisation: msg('Körperseite'),
  'diagnosis-priority': msg('Rang der Diagnose'), 'condition-assertedDate': msg('Festgestellt am'),
  'data-absent-reason': msg('Grund für fehlenden Wert'), KBV_EX_MIO_Vaccination_Follow_Up: msg('Folgeimpfung'),
};
const PARTS: Record<string, string> = {
  code: 'Code', display: msg('Bezeichnung'), text: 'Text', system: msg('Codesystem'), version: 'Version',
  value: msg('Wert'), unit: msg('Einheit'), div: msg('Inhalt'), reference: msg('Verweis'), profile: msg('Profil'),
};
/** Not among the elements above, because no form field goes there. Resources and conditions name them all the same. */
const OTHERS: Record<string, string> = {
  subject: 'Patient', patient: 'Patient', encounter: msg('Aufenthalt'), context: msg('Aufenthalt'),
  component: msg('Teilwert'), extension: msg('Erweiterung'), meta: msg('Metadaten'),
};

/** Without the marks in brackets: `code.coding(icd-10-gm).code` becomes `code.coding.code`. */
export function plainFhirPath(path: string): string {
  return path.replace(/\([^)]*\)/g, '');
}

/**
 * The place in the resource that a path belongs to. Code and display of one
 * coding, or number and unit of one quantity, are the same place.
 */
export function fhirPlaceOf(path: string): string {
  return path.replace(/\.(?:code|display|system|version|value|unit)$/, '');
}

/** The element a real path belongs to: `code.coding(icd-10-gm).display` belongs to `code`. */
export function fhirElementOf(resourceType: string, path: string): FhirElement | undefined {
  const plain = plainFhirPath(path);
  const below = (root: string) => plain === root || plain.startsWith(`${root}.`);
  const byLength = (a: FhirElement, b: FhirElement) => b.path.length - a.path.length;
  return fhirElements(resourceType).filter((element) => below(element.path)).sort(byLength)[0]
    // `identifier.system` stands next to `identifier.value` and belongs to the same entry.
    ?? fhirElements(resourceType).filter((element) => /\.(value|display)$/.test(element.path) && below(element.path.replace(/\.\w+$/, ''))).sort(byLength)[0];
}

/** A real path in words, with the code system it is written in. Unknown parts keep their FHIR name. */
export function fhirPathWords(resourceType: string, path: string): { label: string; system?: string } {
  const marks = [...path.matchAll(/([A-Za-z]+)\(([^)]*)\)/g)].map((match) => ({ on: match[1] ?? '', mark: match[2] ?? '' }));
  const plain = plainFhirPath(path);
  const element = fhirElementOf(resourceType, path);
  const rest = element ? plain.slice(element.path.length + 1).split('.').filter(Boolean) : plain.split('.');
  const first = element ? element.label : rest.shift() ?? path;
  const words = [element ? first : t(OTHERS[first] ?? first)];
  const component = marks.find(({ on }) => on === 'component');
  if (component) words.push(t(COMPONENTS[component.mark] ?? component.mark));
  for (const { on, mark } of marks) if (on === 'extension' || on === 'meta') words.push(t(EXTENSIONS[mark] ?? mark));
  const last = rest[rest.length - 1];
  const system = marks.filter(({ on }) => on === 'coding').pop();
  if (last && PARTS[last]) {
    // The value itself needs no mention when the element already says what it is.
    if (last !== 'value' && !(last === 'text' && rest.length === 1 && element?.kind === 'text')) words.push(t(PARTS[last]));
  } else if (last && last !== 'coding' && !/^value[A-Z]/.test(last)) {
    words.push(last);
  }
  return { label: words.join(' · '), ...(system ? { system: codeSystemName(system.mark) } : {}) };
}

/** The same in one text: "Diagnose · Seite · Code (ICD-10-GM)". */
export function describeFhirPath(resourceType: string, path: string): string {
  const { label, system } = fhirPathWords(resourceType, path);
  return system ? `${label} (${system})` : label;
}
