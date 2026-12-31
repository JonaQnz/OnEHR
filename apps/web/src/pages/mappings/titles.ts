import { t } from 'core';
import {
  Activity, ClipboardList, FileText, Microscope, Pill, PillBottle, Scissors, ShieldAlert, ShieldCheck, Stethoscope, Syringe, TestTube, UserRound,
  Waypoints, type LucideIcon,
} from 'lucide-react';

/** Template ids are English and technical. These are the names people look for, with other words they may type. */
const TEMPLATES: Record<string, [title: string, words?: string]> = {
  Allergies: [t('Allergien'), 'allergie unverträglichkeit'],
  BMI: ['BMI', 'body mass index'],
  BloodPressure: [t('Blutdruck'), 'rr systolisch diastolisch'],
  BodyHeight: [t('Körpergröße'), 'größe länge'],
  BodyTemperature: [t('Körpertemperatur'), 'temperatur fieber'],
  BodyWeight: [t('Körpergewicht'), 'gewicht'],
  Diagnosis: [t('Diagnose'), 'icd problem'],
  DiagnosticReportLab: [t('Laborbericht'), 'labor befund'],
  FormattedDocument: [t('Dokument'), 'brief arztbrief pdf'],
  GCS: ['Glasgow Coma Scale', 'gcs bewusstsein koma'],
  HeadCircumference: [t('Kopfumfang')],
  HeartRate: [t('Herzfrequenz'), 'puls'],
  Immunization: [t('Impfung'), 'impfstoff'],
  IntravascularPressure: [t('Intravasaler Druck'), 'arterieller zvd'],
  MedicationAdministration: [t('Medikamentengabe'), 'medikation gabe'],
  MedicationRequest: [t('Medikamentenverordnung'), 'medikation rezept'],
  MedicationStatement: [t('Medikationsangabe'), 'medikation medikationsplan einnahme'],
  ObservationLab: [t('Laborwert'), 'labor analyt'],
  Oncology_Grading: [t('Tumor-Grading'), 'onkologie krebs'],
  Oncology_Metastasis: [t('Fernmetastase'), 'onkologie krebs'],
  Oncology_PrimaryTumor: [t('Primärtumor'), 'onkologie krebs diagnose'],
  'Oncology_TNM-M': [t('TNM: Metastasen (M)'), 'onkologie krebs'],
  'Oncology_TNM-N': [t('TNM: Lymphknoten (N)'), 'onkologie krebs'],
  'Oncology_TNM-T': [t('TNM: Tumorgröße (T)'), 'onkologie krebs'],
  Oncology_TNMClassification: [t('TNM-Klassifikation'), 'onkologie krebs'],
  OxygenSaturation: [t('Sauerstoffsättigung'), 'spo2 pulsoxymetrie'],
  Person: ['Person', 'patient stammdaten'],
  Procedure: [t('Prozedur'), 'eingriff operation ops'],
  RespiratoryRate: [t('Atemfrequenz'), 'atmung'],
  ServiceRequest: [t('Anforderung'), 'auftrag überweisung'],
  Specimen: [t('Probe'), 'material'],
  mobilitaet: [t('Mobilität')],
  schlaf: [t('Schlaf')],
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
  DG1: t('Diagnose'), IN1: t('Versicherung'), MRG: t('Zusammengeführte Patienten'), NK1: t('Angehörige'), OBR: t('Befundauftrag'), OBX: t('Messwert'),
  ORC: t('Auftrag'), PID: 'Patient', PR1: t('Prozedur'), PV1: t('Aufenthalt'), SCH: t('Termin'), TXA: t('Dokument'),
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
  DV_TEXT: 'Text', DV_CODED_TEXT: t('Auswahl'), CODE_PHRASE: 'Code', DV_ORDINAL: t('Skala'), DV_SCALE: t('Skala'), DV_BOOLEAN: t('Ja/Nein'),
  DV_QUANTITY: t('Messwert'), DV_PROPORTION: t('Verhältnis'), DV_COUNT: t('Anzahl'), DV_DATE_TIME: t('Datum und Uhrzeit'), DV_DATE: t('Datum'), DV_TIME: t('Uhrzeit'),
  DV_DURATION: t('Dauer'), DV_IDENTIFIER: t('Kennung'), DV_URI: 'Link', DV_EHR_URI: t('Verweis'), DV_PARSABLE: t('Formatierter Text'), DV_MULTIMEDIA: t('Datei'),
  PARTY_PROXY: 'Person', PARTY_IDENTIFIED: 'Person',
};

/** An openEHR data type in words. */
export function typeTitle(rmType: string): string {
  const inner = /^DV_INTERVAL<(.+)>$/.exec(rmType)?.[1];
  if (inner) return t('Bereich ({TYPES})', { TYPES: TYPES[inner] ?? inner });
  return TYPES[rmType] ?? rmType;
}

/** The names of the forms, each once: a published form and its draft are one form to the people who use it. */
export const formNames = (forms: ReadonlyArray<{ lineageId: string; name: string }>): string[] => [...new Map(forms.map(({ lineageId, name }) => [lineageId, name])).values()];
