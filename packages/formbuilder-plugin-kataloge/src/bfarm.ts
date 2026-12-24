/** Finds and downloads catalogue files on BfArM's download page (same flow as the ICD-10-GM plugin). */
import type { TerminologySourceVersion } from 'plugin-api';
import { isZip } from './zip';

export const BFARM = 'https://www.bfarm.de';
export const DOWNLOADS = `${BFARM}/DE/Kodiersysteme/Services/Downloads/_node.html`;
const MAX_DOWNLOAD = 100 * 1024 * 1024;

type Offer = TerminologySourceVersion & { url: string };

const decode = (value: string) => value.replace(/&(amp|quot|lt|gt|nbsp|#(\d+)|#x([\da-f]+));/gi, (_, name, dec, hex) =>
  (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ' } as Record<string, string>)[name.toLowerCase()]));
const attribute = (tag: string, name: string) => { const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')); return match ? decode(match[1] ?? match[2]) : undefined; };

/** Which links on the download page belong to one catalogue. */
export interface BfarmCatalogue {
  /** For messages, e.g. "OPS". */
  name: string;
  /** Matches the link of one yearly file; group 1 is the year, group 2 marks a preliminary edition. */
  link: RegExp;
  /** Matches the file name of a direct download link. */
  file: RegExp;
}

export const OPS_FILES: BfarmCatalogue = { name: 'OPS', link: /\/ops(\d{4})syst[-_]claml([\w-]*)_zip\.html/i, file: /ops\d{4}syst/i };
export const ALPHA_ID_FILES: BfarmCatalogue = { name: 'Alpha-ID-SE', link: /\/alphaidse(\d{4})([\w-]*)_zip\.html/i, file: /alphaidse\d{4}/i };

export class BfarmClient {
  private readonly origin: string;

  constructor(private readonly catalogue: BfarmCatalogue, private readonly downloadsUrl = DOWNLOADS) { this.origin = new URL(downloadsUrl).origin; }

  async offers(): Promise<Offer[]> {
    const { body } = await this.request(this.downloadsUrl, new Map(), 30_000);
    const found = new Map<string, Offer>();
    for (const [, tag, content] of body.toString('utf8').matchAll(/(<a\s[^>]*>)([\s\S]*?)<\/a>/g)) {
      const href = attribute(tag, 'href');
      const file = href?.match(this.catalogue.link);
      if (!href || !file) continue;
      const preliminary = /vorab/i.test(file[2]);
      const version = `${file[1]}${preliminary ? '-vorab' : ''}`;
      const text = decode(content.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
      const detail = [text.match(/\d+(?:,\d+)?\s*[MkG]B/)?.[0], text.match(/Stand:\s*(\d{1,2}\.\d{1,2}\.\d{4})/)?.[0].replace(':', '')].filter(Boolean).join(', ');
      if (!found.has(version)) found.set(version, { version, label: `${file[1]}${preliminary ? ' (Vorabfassung)' : ''}`, ...(detail ? { detail } : {}), url: new URL(href, `${this.origin}/`).href });
    }
    if (!found.size) throw new Error(`Auf der Downloadseite des BfArM wurde kein ${this.catalogue.name} gefunden.`);
    return [...found.values()].sort((a, b) => b.version.localeCompare(a.version, 'de', { numeric: true }));
  }

  /**
   * BfArM shows its terms with a checkbox before each download. This submits
   * that form, so it must only be called for a person who accepted the terms.
   */
  async download(version: string): Promise<Buffer> {
    const offer = (await this.offers()).find((entry) => entry.version === version);
    if (!offer) throw new Error(`Das BfArM bietet ${this.catalogue.name} ${version} nicht mehr einzeln an.`);
    const cookies = new Map<string, string>();
    const page = await this.request(offer.url, cookies, 30_000);
    if (isZip(page.body)) return page.body;
    const html = page.body.toString('utf8');
    const form = html.match(/(<form\s[^>]*name="downloadConfirm"[^>]*>)([\s\S]*?)<\/form>/i);
    const manually = 'Bitte die ZIP-Datei auf der Seite des BfArM herunterladen und hier auswählen.';
    if (!form) throw new Error(`Der Ablauf der BfArM-Downloadseite hat sich geändert. ${manually}`);
    const fields = new URLSearchParams();
    for (const [input] of form[2].matchAll(/<input\s[^>]*>/gi)) {
      const name = attribute(input, 'name');
      if (name) fields.append(name, attribute(input, 'value') ?? '');
    }
    const answer = await this.request(new URL(attribute(form[1], 'action') || page.url, page.url).href, cookies, 180_000, fields);
    if (isZip(answer.body)) return answer.body;
    // Some pages of the site start the file from a "download begins" page.
    const link = [...answer.body.toString('utf8').matchAll(/(?:href="|url=)([^"'>\s]*blob=publicationFile[^"'>\s]*)/gi)].map((match) => decode(match[1])).find((href) => this.catalogue.file.test(href));
    if (link) {
      const file = await this.request(new URL(link, answer.url).href, cookies, 180_000);
      if (isZip(file.body)) return file.body;
    }
    throw new Error(`Das BfArM hat keine ZIP-Datei geliefert. ${manually}`);
  }

  /** Never leaves the BfArM site, whatever a page links or redirects to. */
  private async request(address: string, cookies: Map<string, string>, timeout: number, form?: URLSearchParams): Promise<{ url: string; body: Buffer }> {
    const signal = AbortSignal.timeout(timeout);
    let url = address; let data = form;
    try {
      for (let hop = 0; hop < 6; hop += 1) {
        if (new URL(url).origin !== this.origin) throw new Error('Das BfArM verweist auf eine fremde Adresse.');
        const response = await fetch(url, {
          method: data ? 'POST' : 'GET', body: data, redirect: 'manual', signal,
          headers: { 'User-Agent': 'formbuilder-plugin-kataloge', ...(cookies.size ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}) },
        });
        for (const cookie of response.headers.getSetCookie()) { const [, name, value] = cookie.match(/^([^=;]+)=([^;]*)/) || []; if (name) cookies.set(name.trim(), value); }
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
          await response.body?.cancel();
          url = new URL(location, url).href;
          if (response.status !== 307 && response.status !== 308) data = undefined;
          continue;
        }
        if (!response.ok) throw new Error(`Das BfArM antwortet mit Status ${response.status}.`);
        const parts: Uint8Array[] = []; let size = 0;
        for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
          size += part.length;
          if (size > MAX_DOWNLOAD) throw new Error('Die Datei des BfArM ist unerwartet groß.');
          parts.push(part);
        }
        return { url, body: Buffer.concat(parts) };
      }
      throw new Error('Das BfArM leitet im Kreis weiter.');
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw new Error('Das BfArM hat nicht rechtzeitig geantwortet.');
      if (error instanceof TypeError) throw new Error('Das BfArM ist vom Server aus nicht erreichbar.');
      throw error;
    }
  }
}
