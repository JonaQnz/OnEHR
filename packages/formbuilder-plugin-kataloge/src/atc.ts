/**
 * The official German ATC classification ("Amtliche Fassung ATC-Index"), an
 * Excel workbook in a ZIP file that WIdO publishes for BfArM. All levels are
 * read: a medication needs the substance (C07AB02), an allergy often the group (J01C).
 */
import { t } from 'plugin-api';
import type { TerminologySourceVersion } from 'plugin-api';
import { links, request, type Publisher } from './web';
import { sheets, isWorkbook } from './xlsx';
import { isZip, zipEntries } from './zip';

export const WIDO: Publisher = { name: 'WIdO', origin: 'https://www.wido.de' };
export const ATC_PAGE = `${WIDO.origin}/publikationen-produkte/analytik/arzneimittel-klassifikation/amtliche-atc-klassifikation/`;

const CODE = /^[A-Z](?:\d{2}(?:[A-Z](?:[A-Z](?:\d{2})?)?)?)?$/;

export function readAtc(file: Buffer): { version: string; substances: number; concepts: Array<{ code: string; display: string }> } {
  if (!isZip(file)) throw new Error(t('Das ist weder eine ZIP- noch eine Excel-Datei (.xlsx).'));
  let entries = zipEntries(file); let workbook = file;
  if (!isWorkbook(entries)) {
    const inner = entries.find((entry) => /\.xlsx$/i.test(entry.name) && !/(?:^|\/)[~.]/.test(entry.name));
    if (!inner) throw new Error(t('In der ZIP-Datei steckt keine Excel-Datei (.xlsx). Gebraucht wird die amtliche ATC-Klassifikation mit Tagesdosen.'));
    workbook = inner.read();
    entries = isZip(workbook) ? zipEntries(workbook) : [];
    if (!isWorkbook(entries)) throw new Error(t('Die Excel-Datei ist beschädigt.'));
  }
  // The same table exists twice, by code and by name. The sheet's name is the only place that says "official" and the year.
  const sheet = sheets(workbook).find(({ name }) => /^Amtl.*\d{4}/i.test(name));
  const version = sheet?.name.match(/\b(\d{4})\b/)?.[1];
  if (!sheet || !version) throw new Error(t('Das ist nicht die amtliche ATC-Klassifikation: Eine Tabelle „Amtl. Index“ mit Jahr fehlt.'));

  let columns: { code: string; name: string } | undefined;
  let substances = 0;
  const concepts = new Map<string, string>();
  for (const row of sheet.rows()) {
    if (!columns) {
      const at = (title: string) => Object.keys(row).find((column) => row[column].trim() === title);
      const code = at('ATC-Code'); const name = at('ATC-Bedeutung');
      if (code && name) columns = { code, name };
      continue;
    }
    const code = (row[columns.code] || '').trim();
    if (!code) continue;
    if (!CODE.test(code)) throw new Error(t('„{code}“ ist kein ATC-Code.', { code }));
    if (concepts.has(code)) throw new Error(t('Der Code {code} kommt mehrfach vor.', { code }));
    // "**" only points to a footnote of the printed list.
    const display = (row[columns.name] || '').replace(/\*+\s*$/, '').replace(/\s+/g, ' ').trim();
    if (!display) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    if (code.length === 7) substances += 1;
    concepts.set(code, display);
  }
  if (!columns) throw new Error(t('In der Tabelle fehlen die Spalten „ATC-Code“ und „ATC-Bedeutung“.'));
  if (!substances) throw new Error(t('Die Datei enthält keine Wirkstoffe.'));
  return { version, substances, concepts: [...concepts].map(([code, display]) => ({ code, display })) };
}

/** Finds and downloads the yearly files on WIdO's page. */
export class WidoClient {
  constructor(private readonly page = ATC_PAGE, private readonly publisher = WIDO) {}

  async offers(): Promise<Array<TerminologySourceVersion & { url: string }>> {
    const { body } = await request(this.publisher, this.page, new Map(), 30_000);
    const found = new Map<string, TerminologySourceVersion & { url: string }>();
    for (const { href, text } of links(body.toString('utf8'))) {
      const version = /amtliche/i.test(text) && /\.zip(?:\?|$)/i.test(href) ? text.match(/\b(20\d{2})\b/)?.[1] : undefined;
      if (!version || found.has(version)) continue;
      const size = text.match(/\d+(?:,\d+)?\s*[MK]B/)?.[0];
      found.set(version, { version, label: version, ...(size ? { detail: size } : {}), url: new URL(href, this.page).href });
    }
    if (!found.size) throw new Error(t('Auf der Seite des WIdO wurde keine amtliche ATC-Klassifikation gefunden.'));
    return [...found.values()].sort((a, b) => b.version.localeCompare(a.version));
  }

  async download(version: string): Promise<Buffer> {
    const offer = (await this.offers()).find((entry) => entry.version === version);
    if (!offer) throw new Error(t('Das WIdO bietet die ATC-Klassifikation {version} nicht mehr an.', { version }));
    return (await request(this.publisher, offer.url, new Map(), 180_000)).body;
  }
}
