import {
  Activity, ClipboardList, FileText, Microscope, Pill, PillBottle, Scissors, ShieldAlert, ShieldCheck, Stethoscope, Syringe, TestTube, UserRound,
  Waypoints, type LucideIcon,
} from 'lucide-react';

/** Template ids are English and technical. These are the names people look for, with other words they may type. */
const TEMPLATES: Record<string, [title: string, words?: string]> = {
  Allergies: ['Allergien', 'allergie unverträglichkeit'],
  BMI: ['BMI', 'body mass index'],
  BloodPressure: ['Blutdruck', 'rr systolisch diastolisch'],
  BodyHeight: ['Körpergröße', 'größe länge'],
  BodyTemperature: ['Körpertemperatur', 'temperatur fieber'],
  BodyWeight: ['Körpergewicht', 'gewicht'],
  Diagnosis: ['Diagnose', 'icd problem'],
  DiagnosticReportLab: ['Laborbericht', 'labor befund'],
  FormattedDocument: ['Dokument', 'brief arztbrief pdf'],
  GCS: ['Glasgow Coma Scale', 'gcs bewusstsein koma'],
  HeadCircumference: ['Kopfumfang'],
  HeartRate: ['Herzfrequenz', 'puls'],
  Immunization: ['Impfung', 'impfstoff'],
  IntravascularPressure: ['Intravasaler Druck', 'arterieller zvd'],
  MedicationAdministration: ['Medikamentengabe', 'medikation gabe'],
  MedicationRequest: ['Medikamentenverordnung', 'medikation rezept'],
  MedicationStatement: ['Medikationsangabe', 'medikation medikationsplan einnahme'],
  ObservationLab: ['Laborwert', 'labor analyt'],
  Oncology_Grading: ['Tumor-Grading', 'onkologie krebs'],
  Oncology_Metastasis: ['Fernmetastase', 'onkologie krebs'],
  Oncology_PrimaryTumor: ['Primärtumor', 'onkologie krebs diagnose'],
  'Oncology_TNM-M': ['TNM: Metastasen (M)', 'onkologie krebs'],
  'Oncology_TNM-N': ['TNM: Lymphknoten (N)', 'onkologie krebs'],
  'Oncology_TNM-T': ['TNM: Tumorgröße (T)', 'onkologie krebs'],
  Oncology_TNMClassification: ['TNM-Klassifikation', 'onkologie krebs'],
  OxygenSaturation: ['Sauerstoffsättigung', 'spo2 pulsoxymetrie'],
  Person: ['Person', 'patient stammdaten'],
  Procedure: ['Prozedur', 'eingriff operation ops'],
  RespiratoryRate: ['Atemfrequenz', 'atmung'],
  ServiceRequest: ['Anforderung', 'auftrag überweisung'],
  Specimen: ['Probe', 'material'],
  mobilitaet: ['Mobilität'],
  schlaf: ['Schlaf'],
};

/** The id without the owner's prefix and the version: `onehr_vitalzeichen.v1` is `vitalzeichen`. */
export const templateName = (templateId: string): string => templateId.replace(/\.v\d[\w.-]*$/, '').replace(/^[a-z]{2,8}_/, '');

/** `v1` of `onehr_vitalzeichen.v1`. */
export const versionOf = (templateId: string): string => /\.(v\d[\w.-]*)$/.exec(templateId)?.[1] ?? templateId;

export function templateTitle(templateId: string): string {
  const name = templateName(templateId);
  const known = TEMPLATES[name]?.[0];
  if (known) return known;
  const words = name.replace(/([a-zäöü])([A-ZÄÖÜ])/g, '$1 $2').replace(/_+/g, ' ').trim() || templateId;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a search for this template may also contain, in lower case. */
export function templateWords(templateId: string): string {
  return `${templateId} ${templateTitle(templateId)} ${TEMPLATES[templateName(templateId)]?.[1] ?? ''}`.toLowerCase();
}

const SEGMENTS: Record<string, string> = {
  DG1: 'Diagnose', IN1: 'Versicherung', MRG: 'Zusammengeführte Patienten', NK1: 'Angehörige', OBR: 'Befundauftrag', OBX: 'Messwert',
  ORC: 'Auftrag', PID: 'Patient', PR1: 'Prozedur', PV1: 'Aufenthalt', SCH: 'Termin', TXA: 'Dokument',
};

/** What an HL7v2 segment carries. */
export const segmentTitle = (segment: string): string => SEGMENTS[segment] ?? 'HL7v2-Segment';

const RESOURCE_ICONS: Record<string, LucideIcon> = {
  AllergyIntolerance: ShieldAlert, Composition: FileText, Condition: Stethoscope, DiagnosticReport: Microscope, Immunization: ShieldCheck,
  MedicationAdministration: Syringe, MedicationRequest: Pill, MedicationStatement: PillBottle, Observation: Activity, Patient: UserRound,
  Procedure: Scissors, ServiceRequest: ClipboardList, Specimen: TestTube,
};

export const resourceIcon = (resourceType: string): LucideIcon => RESOURCE_ICONS[resourceType] ?? Waypoints;

const TYPES: Record<string, string> = {
  DV_TEXT: 'Text', DV_CODED_TEXT: 'Auswahl', CODE_PHRASE: 'Code', DV_ORDINAL: 'Skala', DV_SCALE: 'Skala', DV_BOOLEAN: 'Ja/Nein',
  DV_QUANTITY: 'Messwert', DV_PROPORTION: 'Verhältnis', DV_COUNT: 'Anzahl', DV_DATE_TIME: 'Datum und Uhrzeit', DV_DATE: 'Datum', DV_TIME: 'Uhrzeit',
  DV_DURATION: 'Dauer', DV_IDENTIFIER: 'Kennung', DV_URI: 'Link', DV_EHR_URI: 'Verweis', DV_PARSABLE: 'Formatierter Text', DV_MULTIMEDIA: 'Datei',
  PARTY_PROXY: 'Person', PARTY_IDENTIFIED: 'Person',
};

/** An openEHR data type in words. */
export function typeTitle(rmType: string): string {
  const inner = /^DV_INTERVAL<(.+)>$/.exec(rmType)?.[1];
  if (inner) return `Bereich (${TYPES[inner] ?? inner})`;
  return TYPES[rmType] ?? rmType;
}

/** The names of the forms, each once: a published form and its draft are one form to the people who use it. */
export const formNames = (forms: ReadonlyArray<{ lineageId: string; name: string }>): string[] => [...new Map(forms.map(({ lineageId, name }) => [lineageId, name])).values()];
