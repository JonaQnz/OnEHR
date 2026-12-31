/** Finds and downloads catalogue files on BfArM's download page (same flow as the ICD-10-GM plugin). */
import { t } from 'plugin-api';
import type { TerminologySourceVersion } from 'plugin-api';
import { attribute, decode, links, request, type Publisher } from './web';
import { isZip } from './zip';

export const BFARM = 'https://www.bfarm.de';
export const DOWNLOADS = `${BFARM}/DE/Kodiersysteme/Services/Downloads/_node.html`;
/** The federal file server BfArM hands the files out from after the terms were confirmed (seen 25.12.2026). */
export const BFARM_FILES = 'https://multimedia.gsb.bund.de/BfArM/';

type Offer = TerminologySourceVersion & { url: string };

/** Which links on the download page belong to one catalogue. */
export interface BfarmCatalogue {
  /** For messages, e.g. "OPS". */
  name: string;
  /** Matches the link of one yearly file; group 1 is the year, group 2 marks a preliminary edition. */
  link: RegExp;
  /** Matches the file name of a direct download link. */
  file: RegExp;
}

export const ICF_FILES: BfarmCatalogue = { name: 'ICF', link: /\/icf(\d{4})syst-claml([\w-]*)_zip\.html/i, file: /icf\d{4}syst/i };
export const ICDO_FILES: BfarmCatalogue = { name: 'ICD-O-3', link: /\/icdo3rev\d-(\d{4})syst-claml([\w-]*)_zip\.html/i, file: /icdo3rev\d-\d{4}syst/i };
export const OPS_FILES: BfarmCatalogue = { name: 'OPS', link: /\/ops(\d{4})syst[-_]claml([\w-]*)_zip\.html/i, file: /ops\d{4}syst/i };
export const ALPHA_ID_FILES: BfarmCatalogue = { name: 'Alpha-ID-SE', link: /\/alphaidse(\d{4})([\w-]*)_zip\.html/i, file: /alphaidse\d{4}/i };

export class BfarmClient {
  private readonly publisher: Publisher;

  constructor(private readonly catalogue: BfarmCatalogue, private readonly downloadsUrl = DOWNLOADS) { this.publisher = { name: 'BfArM', origin: new URL(downloadsUrl).origin, files: BFARM_FILES }; }

  async offers(): Promise<Offer[]> {
    const { body } = await request(this.publisher, this.downloadsUrl, new Map(), 30_000);
    const found = new Map<string, Offer>();
    for (const { href, text } of links(body.toString('utf8'))) {
      const file = href.match(this.catalogue.link);
      if (!file) continue;
      const preliminary = /vorab/i.test(file[2]);
      const version = `${file[1]}${preliminary ? '-vorab' : ''}`;
      const detail = [text.match(/\d+(?:,\d+)?\s*[MkG]B/)?.[0], text.match(/Stand:\s*(\d{1,2}\.\d{1,2}\.\d{4})/)?.[0].replace(':', '')].filter(Boolean).join(', ');
      if (!found.has(version)) found.set(version, { version, label: `${file[1]}${preliminary ? t(' (Vorabfassung)') : ''}`, ...(detail ? { detail } : {}), url: new URL(href, `${this.publisher.origin}/`).href });
    }
    if (!found.size) throw new Error(t('Auf der Downloadseite des BfArM wurde kein {name} gefunden.', { name: this.catalogue.name }));
    return [...found.values()].sort((a, b) => b.version.localeCompare(a.version, 'de', { numeric: true }));
  }

  /**
   * BfArM shows its terms with a checkbox before each download. This submits
   * that form, so it must only be called for a person who accepted the terms.
   */
  async download(version: string): Promise<Buffer> {
    const offer = (await this.offers()).find((entry) => entry.version === version);
    if (!offer) throw new Error(t('Das BfArM bietet {name} {version} nicht mehr einzeln an.', { name: this.catalogue.name, version }));
    const cookies = new Map<string, string>();
    const page = await request(this.publisher, offer.url, cookies, 30_000);
    if (isZip(page.body)) return page.body;
    const html = page.body.toString('utf8');
    const form = html.match(/(<form\s[^>]*name="downloadConfirm"[^>]*>)([\s\S]*?)<\/form>/i);
    const manually = t('Bitte die ZIP-Datei auf der Seite des BfArM herunterladen und hier auswählen.');
    if (!form) throw new Error(t('Der Ablauf der BfArM-Downloadseite hat sich geändert. {manually}', { manually }));
    const fields = new URLSearchParams();
    for (const [input] of form[2].matchAll(/<input\s[^>]*>/gi)) {
      const name = attribute(input, 'name');
      if (name) fields.append(name, attribute(input, 'value') ?? '');
    }
    const answer = await request(this.publisher, new URL(attribute(form[1], 'action') || page.url, page.url).href, cookies, 180_000, fields);
    if (isZip(answer.body)) return answer.body;
    // Some pages of the site start the file from a "download begins" page.
    const link = [...answer.body.toString('utf8').matchAll(/(?:href="|url=)([^"'>\s]*blob=publicationFile[^"'>\s]*)/gi)].map((match) => decode(match[1])).find((href) => this.catalogue.file.test(href));
    if (link) {
      const file = await request(this.publisher, new URL(link, answer.url).href, cookies, 180_000);
      if (isZip(file.body)) return file.body;
    }
    throw new Error(t('Das BfArM hat keine ZIP-Datei geliefert. {manually}', { manually }));
  }
}
