/**
 * Reads Alpha-ID-SE in the "EDV-Fassung TXT" as BfArM describes it in its
 * Liesmich: eight fields separated by "|" - validity (0/1), Alpha-ID, primary
 * code 1, asterisk code, additional code, primary code 2, ORPHAcode, text.
 */
import { t } from 'plugin-api';
import { decodeText } from './text';
import { isZip, zipEntries } from './zip';

export interface AlphaId {
  version: string;
  concepts: Array<{ code: string; display: string; active: boolean }>;
  inactive: number;
  orpha: number;
}

const ID = /^I\d+$/;

export function readAlphaIdText(text: string, version: string): AlphaId {
  const concepts = new Map<string, { code: string; display: string; active: boolean }>();
  let inactive = 0; let orpha = 0; let line = 0;
  for (const raw of text.split(/\r?\n/)) {
    line += 1;
    if (!raw.trim()) continue;
    const fields = raw.split('|');
    if (fields.length !== 8) throw new Error(t('Zeile {line} hat {count} statt 8 Felder. Das ist nicht die EDV-Fassung der Alpha-ID-SE.', { line, count: fields.length }));
    const [validity, id, primary1, asterisk, additional, primary2, orphaCode, label] = fields.map((field) => field.trim());
    if (validity !== '0' && validity !== '1') throw new Error(t('Zeile {line}: Die Gültigkeit muss 0 oder 1 sein.', { line }));
    if (!ID.test(id)) throw new Error(t('Zeile {line}: „{id}“ ist keine Alpha-ID.', { line, id }));
    if (!label) throw new Error(t('Zeile {line}: Die Alpha-ID {id} hat keinen Text.', { line, id }));
    if (concepts.has(id)) throw new Error(t('Die Alpha-ID {id} kommt mehrfach vor.', { id }));
    const codes = [primary1, asterisk, additional, primary2].filter(Boolean);
    if (orphaCode) orpha += 1;
    const extra = [codes.length ? codes.join(' ') : '', orphaCode ? `ORPHA:${orphaCode}` : ''].filter(Boolean).join(', ');
    const active = validity === '1';
    if (!active) inactive += 1;
    concepts.set(id, { code: id, display: extra ? `${label} (${extra})` : label, active });
  }
  if (!concepts.size) throw new Error(t('Die Datei enthält keine Einträge.'));
  return { version, concepts: [...concepts.values()], inactive, orpha };
}

/** The ZIP as BfArM ships it. The year comes from the file name, so the text file alone is not enough. */
export function readAlphaId(file: Buffer): AlphaId {
  if (!isZip(file)) throw new Error(t('Bitte die ZIP-Datei des BfArM nehmen, nicht die entpackte Textdatei: Nur ihr Dateiname nennt das Versionsjahr.'));
  const entry = zipEntries(file).find((item) => /alphaidse_edvtxt_\d{8}\.txt$/i.test(item.name) || /alphaid[\w-]*\.txt$/i.test(item.name) && !/liesmich/i.test(item.name));
  if (!entry) throw new Error(t('In der ZIP-Datei steckt keine Alpha-ID-SE als Textdatei. Gebraucht wird „Alpha-ID-SE … EDV-Fassung TXT (CSV)“.'));
  const year = entry.name.match(/(?:icd10gm|alphaidse)(\d{4})/i)?.[1];
  if (!year) throw new Error(t('Aus dem Dateinamen „{name}“ geht das Versionsjahr nicht hervor.', { name: entry.name }));
  return readAlphaIdText(decodeText(entry.read()), year);
}
