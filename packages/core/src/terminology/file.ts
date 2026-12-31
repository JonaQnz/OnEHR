import { t } from '../i18n';
/**
 * Reads the codes of a terminology from an uploaded file: a FHIR CodeSystem
 * (JSON), a table with a code and a text column, or the code table BfArM ships
 * with ICD-10-GM (`icd10gm…_kodes.txt`: 30 columns, no header).
 */
export interface TerminologyFileConcept { code: string; display?: string | undefined; active?: boolean }
export interface TerminologyFile {
  concepts: TerminologyFileConcept[];
  /** From a FHIR file: what the file says about itself. */
  namespace?: string | undefined;
  version?: string | undefined;
  label?: string | undefined;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const CODE_COLUMN = /^(code|kode|schlüssel|schluessel|schlüsselnummer|schluesselnummer)$/i;
const TEXT_COLUMN = /^(display|text|titel|title|bezeichnung|beschreibung|anzeigetext|klassentitel|name)$/i;
const ICD_CODE = /^[A-Z]\d{2}(\.\d{1,2})?$/;

function fromFhir(resource: any): TerminologyFile {
  if (resource?.resourceType !== 'CodeSystem') throw new Error(t('Die Datei ist kein FHIR-CodeSystem.'));
  const concepts: TerminologyFileConcept[] = [];
  const visit = (list: any[]) => {
    for (const concept of list) {
      const flag = (name: string) => concept?.property?.some((property: any) => property?.code === name && property.valueBoolean === true);
      const code = text(concept?.code);
      // A heading that only groups codes cannot be chosen itself.
      if (code && !flag('notSelectable')) concepts.push({ code, display: text(concept.display), ...(flag('inactive') ? { active: false } : {}) });
      if (Array.isArray(concept?.concept)) visit(concept.concept);
    }
  };
  if (Array.isArray(resource.concept)) visit(resource.concept);
  return { concepts, namespace: text(resource.url), version: text(resource.version), label: text(resource.title) ?? text(resource.name) };
}

function rows(content: string, delimiter: string): string[][] {
  const result: string[][] = [];
  let row: string[] = []; let cell = ''; let quoted = false;
  const endRow = () => { row.push(cell.trim()); if (row.some(Boolean)) result.push(row); row = []; cell = ''; };
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (content[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (char === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (char === delimiter) { row.push(cell.trim()); cell = ''; }
    else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  endRow();
  return result;
}

function fromTable(content: string): TerminologyFile {
  const firstLine = content.slice(0, content.search(/\n|$/));
  const delimiter = [';', '\t', '|', ','].reduce((best, candidate) => (firstLine.split(candidate).length > firstLine.split(best).length ? candidate : best));
  const table = rows(content, delimiter);
  const header = table[0] || [];
  const codeColumn = header.findIndex((cell) => CODE_COLUMN.test(cell));
  if (codeColumn >= 0) {
    const textColumn = header.findIndex((cell) => TEXT_COLUMN.test(cell));
    return { concepts: table.slice(1).map((row) => ({ code: row[codeColumn] || '', display: text(row[textColumn]) })) };
  }
  // BfArM: column 2 is T for a code that may be used and N for a heading,
  // column 7 the plain code, column 9 its title.
  if (header.length >= 12 && /^[TN]$/.test(header[1]!) && ICD_CODE.test(header[6]!)) {
    return { concepts: table.filter((row) => row[1] === 'T').map((row) => ({ code: row[6] || '', display: text(row[8]) })) };
  }
  if (header.length < 2 || header.length > 3) throw new Error(t('Die Spalten sind nicht erkennbar. Die erste Zeile muss „code“ und „text“ als Überschriften enthalten.'));
  return { concepts: table.map((row) => ({ code: row[0] || '', display: text(row[1]) })) };
}

export function parseTerminologyFile(input: string): TerminologyFile {
  const content = input.replace(/^\uFEFF/, '').trim();
  if (content.startsWith('<')) throw new Error(t('XML wird nicht gelesen. Bitte das FHIR-CodeSystem als JSON oder die Tabelle (CSV, TXT) verwenden.'));
  let resource: unknown;
  if (content.startsWith('{')) {
    try { resource = JSON.parse(content); } catch { throw new Error(t('Die JSON-Datei ist beschädigt.')); }
  }
  const file = resource ? fromFhir(resource) : fromTable(content);
  const byCode = new Map<string, TerminologyFileConcept>();
  for (const concept of file.concepts) if (concept.code && !byCode.has(concept.code)) byCode.set(concept.code, concept);
  if (!byCode.size) throw new Error(t('Die Datei enthält keine Codes.'));
  return { ...file, concepts: [...byCode.values()] };
}
