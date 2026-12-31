import { t } from 'plugin-api';
/** UTF-8 if it decodes cleanly, otherwise ISO-8859-1 as older BfArM files use it. */
export function decodeText(bytes: Buffer): string {
  const text = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? bytes.subarray(3) : bytes;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(text); } catch { return text.toString('latin1'); }
}

/** CSV as LOINC writes it: comma separated, fields in double quotes, "" inside quotes. Calls `row` per record. */
export function readCsv(text: string, row: (fields: string[]) => void): void {
  let fields: string[] = []; let field = ''; let quoted = false; let i = 0;
  const length = text.length;
  while (i < length) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      const next = text.indexOf('"', i);
      if (next < 0) throw new Error(t('Die CSV-Datei endet mitten in einem Feld.'));
      field += text.slice(i, next); i = next; continue;
    }
    if (char === '"' && field === '') { quoted = true; i += 1; continue; }
    if (char === ',') { fields.push(field); field = ''; i += 1; continue; }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      fields.push(field); field = '';
      if (fields.length > 1 || fields[0] !== '') row(fields);
      fields = []; i += 1; continue;
    }
    field += char; i += 1;
  }
  if (quoted) throw new Error(t('Die CSV-Datei endet mitten in einem Feld.'));
  if (field !== '' || fields.length) { fields.push(field); row(fields); }
}
