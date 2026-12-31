/** The texts of an Excel workbook (.xlsx), sheet by sheet. Numbers come as written in the file; formulas and formats are ignored. */
import { t } from 'plugin-api';
import { SaxesParser } from 'saxes';
import { zipEntries, type ZipEntry } from './zip';

export type Row = Record<string, string>;
export interface Sheet { name: string; rows(): Row[] }

function parse(entry: ZipEntry, open: (name: string, attributes: Record<string, string>) => void, text?: (value: string) => void, close?: (name: string) => void): void {
  const parser = new SaxesParser();
  parser.on('error', () => { throw new Error(t('Die Excel-Datei ist beschädigt.')); });
  parser.on('opentag', ({ name, attributes }) => open(name, attributes as Record<string, string>));
  if (text) parser.on('text', text);
  if (close) parser.on('closetag', ({ name }) => close(name));
  parser.write(entry.read().toString('utf8')).close();
}

export const isWorkbook = (entries: readonly ZipEntry[]): boolean => entries.some((entry) => entry.name === 'xl/workbook.xml');

export function sheets(file: Buffer): Sheet[] {
  const entries = new Map(zipEntries(file).map((entry) => [entry.name, entry]));
  const part = (name: string): ZipEntry => { const entry = entries.get(name); if (!entry) throw new Error(t('Die Excel-Datei ist unvollständig.')); return entry; };

  let shared: string[] | undefined;
  const texts = (): string[] => {
    if (shared) return shared;
    const list: string[] = [];
    if (entries.has('xl/sharedStrings.xml')) {
      let inText = false; let phonetic = false;
      parse(part('xl/sharedStrings.xml'),
        (name) => { if (name === 'si') list.push(''); else if (name === 't') inText = true; else if (name === 'rPh') phonetic = true; },
        (value) => { if (inText && !phonetic) list[list.length - 1] += value; },
        (name) => { if (name === 't') inText = false; else if (name === 'rPh') phonetic = false; });
    }
    shared = list;
    return list;
  };
  const targets = new Map<string, string>();
  parse(part('xl/_rels/workbook.xml.rels'), (name, a) => { if (name === 'Relationship') targets.set(a.Id, a.Target.replace(/^\/?(?:xl\/)?/, 'xl/')); });
  const found: Sheet[] = [];
  parse(part('xl/workbook.xml'), (tag, a) => {
    if (tag !== 'sheet') return;
    const target = targets.get(a['r:id']) || '';
    found.push({
      name: a.name,
      rows: () => {
        const rows: Row[] = [];
        let column = ''; let isShared = false; let value: string | undefined;
        parse(part(target),
          (name, cell) => {
            if (name === 'row') rows.push({});
            else if (name === 'c') { column = (cell.r || '').replace(/\d+$/, ''); isShared = cell.t === 's'; }
            else if (name === 'v' || name === 't') value = '';
          },
          (chunk) => { if (value !== undefined) value += chunk; },
          (name) => {
            if ((name !== 'v' && name !== 't') || value === undefined) return;
            rows[rows.length - 1][column] = (rows[rows.length - 1][column] || '') + (isShared ? texts()[Number(value)] ?? '' : value);
            value = undefined;
          });
        return rows;
      },
    });
  });
  return found;
}
