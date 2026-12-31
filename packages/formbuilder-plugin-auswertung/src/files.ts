import { t } from 'plugin-api';
import type { Cell, Table } from './tables';
import { zip } from './zip';

const two = (value: number) => String(value).padStart(2, '0');
const hasTime = (date: Date) => date.getUTCHours() + date.getUTCMinutes() + date.getUTCSeconds() > 0;

function csvCell(value: Cell | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return String(value).replace('.', ',');
  if (value instanceof Date) return `${two(value.getUTCDate())}.${two(value.getUTCMonth() + 1)}.${value.getUTCFullYear()}${hasTime(value) ? ` ${two(value.getUTCHours())}:${two(value.getUTCMinutes())}` : ''}`;
  // Excel would run a text that starts like a formula.
  const text = /^[=+\-@\t\r]/.test(String(value)) ? `'${value}` : String(value);
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
/** Semicolons, decimal commas and a byte order mark: what a German Excel opens with a double click. */
export function csv(table: Table): string {
  const lines = [table.columns.map((column) => csvCell(column.title)), ...table.rows.map((row) => table.columns.map((column) => csvCell(row.get(column.key))))];
  return `\ufeff${lines.map((line) => line.join(';')).join('\r\n')}\r\n`;
}

// XML 1.0 has no place for most control characters, not even escaped.
const xml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign]!);
const letters = (index: number): string => (index < 26 ? '' : letters(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
const MAX_TEXT = 32_767;

function xlsxCell(value: Cell | undefined, reference: string, header = false): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return `<c r="${reference}"><v>${value}</v></c>`;
  // Excel counts days from 30 December 1899.
  if (value instanceof Date) return `<c r="${reference}" s="${hasTime(value) ? 3 : 2}"><v>${value.getTime() / 86_400_000 + 25_569}</v></c>`;
  return `<c r="${reference}" t="inlineStr"${header ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(String(value).slice(0, MAX_TEXT))}</t></is></c>`;
}

export function sheetNames(titles: readonly string[]): string[] {
  const used = new Set<string>();
  return titles.map((title) => {
    const base = title.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').slice(0, 31) || t('Tabelle');
    let name = base;
    for (let count = 2; used.has(name.toLowerCase()); count += 1) name = `${base.slice(0, 31 - String(count).length - 1)} ${count}`;
    used.add(name.toLowerCase());
    return name;
  });
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

export function xlsx(tables: readonly Table[]): Buffer {
  const names = sheetNames(tables.map((table) => table.title));
  const sheet = (table: Table) => {
    const line = (cells: (Cell | undefined)[], number: number, header = false) => `<row r="${number}">${cells.map((cell, index) => xlsxCell(cell, `${letters(index)}${number}`, header)).join('')}</row>`;
    // Wide enough for the title and the first values; a date and time needs 16 characters.
    const length = (cell: Cell | undefined) => (cell instanceof Date ? 16 : String(cell ?? '').length);
    const widths = table.columns.map((column, index) => {
      const longest = Math.max(9, column.title.length, ...table.rows.slice(0, 200).map((row) => length(row.get(column.key))));
      return `<col min="${index + 1}" max="${index + 1}" width="${Math.min(40, longest + 3)}" customWidth="1"/>`;
    }).join('');
    return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${line(table.columns.map((column) => column.title), 1, true)}${table.rows.map((row, index) => line(table.columns.map((column) => row.get(column.key)), index + 2)).join('')}</sheetData><autoFilter ref="A1:${letters(table.columns.length - 1)}${table.rows.length + 1}"/></worksheet>`;
  };
  return zip([
    { name: '[Content_Types].xml', content: `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_name, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', content: `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${names.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${names.map((_name, index) => `<Relationship Id="rId${index + 1}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/><numFmt numFmtId="165" formatCode="dd\\.mm\\.yyyy\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>` },
    ...tables.map((table, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, content: sheet(table) })),
  ]);
}

export interface ExportFile { fileName: string; mediaType: string; base64: string }
const fileBase = (value: string) => value.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || t('Auswertung');

export function exportFile(format: 'xlsx' | 'csv', formName: string, tables: readonly Table[], day: string): ExportFile {
  const base = `${fileBase(formName)}-${day}`;
  if (format === 'xlsx') return { fileName: `${base}.xlsx`, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: xlsx(tables).toString('base64') };
  if (tables.length === 1) return { fileName: `${base}.csv`, mediaType: 'text/csv', base64: Buffer.from(csv(tables[0]), 'utf8').toString('base64') };
  const names = sheetNames(tables.map((table) => table.title));
  return { fileName: `${base}.zip`, mediaType: 'application/zip', base64: zip(tables.map((table, index) => ({ name: `${fileBase(names[index])}.csv`, content: csv(table) }))).toString('base64') };
}
