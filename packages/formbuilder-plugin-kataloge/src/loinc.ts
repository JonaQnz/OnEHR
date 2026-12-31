/**
 * Reads LOINC from the "LOINC Table File (CSV)" ZIP that loinc.org offers
 * after sign-in: LoincTable/Loinc.csv (or LoincTableCore.csv) and, if
 * present, the German linguistic variant from AccessoryFiles.
 */
import { t } from 'plugin-api';
import { decodeText, readCsv } from './text';
import { isZip, zipEntries, type ZipEntry } from './zip';

export interface Loinc {
  version: string;
  concepts: Array<{ code: string; display: string; active: boolean }>;
  german: number;
  inactive: number;
}

const CODE = /^\d{1,7}-\d$/;
const INACTIVE = new Set(['DEPRECATED', 'DISCOURAGED']);

function table(entry: ZipEntry, each: (get: (column: string) => string) => void, required: string[]): void {
  let header: Map<string, number> | undefined;
  readCsv(decodeText(entry.read()), (fields) => {
    if (!header) {
      header = new Map(fields.map((name, index) => [name.trim(), index]));
      const missing = required.filter((column) => !header!.has(column));
      if (missing.length) throw new Error(t('In {name} fehlen die Spalten {missing}.', { name: entry.name, missing: missing.join(', ') }));
      return;
    }
    each((column) => (fields[header!.get(column) ?? -1] ?? '').trim());
  });
}

const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;

export function readLoinc(file: Buffer): Loinc {
  if (!isZip(file)) throw new Error(t('Bitte die ZIP-Datei „LOINC Table File (CSV)“ von loinc.org nehmen.'));
  const entries = zipEntries(file);
  const main = entries.find((entry) => /(^|\/)Loinc\.csv$/i.test(entry.name)) || entries.find((entry) => /(^|\/)LoincTableCore\.csv$/i.test(entry.name));
  if (!main) throw new Error(t('In der ZIP-Datei fehlt LoincTable/Loinc.csv. Gebraucht wird „LOINC Table File (CSV)“ von loinc.org.'));

  const german = new Map<string, string>();
  const variant = entries.find((entry) => /deDE\d*LinguisticVariant\.csv$/i.test(entry.name));
  if (variant) {
    table(variant, (get) => {
      const name = get('LinguisticVariantDisplayName') || get('LONG_COMMON_NAME') || get('SHORTNAME')
        || [get('COMPONENT'), get('PROPERTY'), get('TIME_ASPCT'), get('SYSTEM'), get('SCALE_TYP'), get('METHOD_TYP')].filter(Boolean).join(':');
      if (name) german.set(get('LOINC_NUM'), name);
    }, ['LOINC_NUM']);
  }

  const concepts: Loinc['concepts'] = [];
  const seen = new Set<string>();
  let version = ''; let fromGerman = 0; let inactive = 0;
  table(main, (get) => {
    const code = get('LOINC_NUM');
    if (!CODE.test(code)) throw new Error(t('„{code}“ ist kein LOINC-Code.', { code }));
    if (seen.has(code)) throw new Error(t('Der Code {code} kommt mehrfach vor.', { code }));
    seen.add(code);
    for (const column of ['VersionLastChanged', 'VersionFirstReleased']) { const value = get(column); if (/^\d+\.\d+$/.test(value) && newer(value, version)) version = value; }
    const english = get('LONG_COMMON_NAME') || get('SHORTNAME') || get('COMPONENT');
    const display = german.get(code) || english;
    if (!display) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    if (german.has(code)) fromGerman += 1;
    const active = !INACTIVE.has(get('STATUS').toUpperCase());
    if (!active) inactive += 1;
    concepts.push({ code, display, active });
  }, ['LOINC_NUM', 'STATUS', 'LONG_COMMON_NAME', 'VersionLastChanged']);
  if (!concepts.length) throw new Error(t('Die Datei enthält keine Codes.'));
  if (!version) throw new Error(t('Aus der Datei geht die LOINC-Version nicht hervor.'));
  return { version, concepts, german: fromGerman, inactive };
}
