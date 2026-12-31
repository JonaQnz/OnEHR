import { t } from 'plugin-api';
/** What the download pages of the publishers have in common. */
export const decode = (value: string) => value.replace(/&(amp|quot|lt|gt|nbsp|#(\d+)|#x([\da-f]+));/gi, (_, name, dec, hex) =>
  (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ' } as Record<string, string>)[name.toLowerCase()]));
export const attribute = (tag: string, name: string) => { const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')); return match ? decode(match[1] ?? match[2]) : undefined; };

export interface Link { href: string; text: string }
export function links(html: string): Link[] {
  return [...html.matchAll(/(<a\s[^>]*>)([\s\S]*?)<\/a>/g)].flatMap(([, tag, content]) => {
    const href = attribute(tag, 'href');
    return href ? [{ href, text: decode(content.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() }] : [];
  });
}

export interface Publisher {
  /** For messages, with "Das" in front, e.g. "BfArM". */
  name: string;
  origin: string;
  /** Where else its files come from; that address only ever gets a plain request: no form, no cookies. */
  files?: string;
}

const MAX_DOWNLOAD = 100 * 1024 * 1024;

/** Never leaves the publisher's site and its file server, whatever a page links or redirects to. */
export async function request({ name, origin, files }: Publisher, address: string, cookies: Map<string, string>, timeout: number, form?: URLSearchParams): Promise<{ url: string; body: Buffer }> {
  const signal = AbortSignal.timeout(timeout);
  let url = address; let data = form;
  try {
    for (let hop = 0; hop < 6; hop += 1) {
      const target = new URL(url);
      const own = target.origin === origin;
      if (!own && (data || !files || !target.href.startsWith(files))) throw new Error(t('Das {name} verweist auf eine fremde Adresse.', { name }));
      const response = await fetch(url, {
        method: data ? 'POST' : 'GET', body: data, redirect: 'manual', signal,
        headers: { 'User-Agent': 'formbuilder-plugin-kataloge', ...(own && cookies.size ? { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') } : {}) },
      });
      if (own) for (const cookie of response.headers.getSetCookie()) { const [, key, value] = cookie.match(/^([^=;]+)=([^;]*)/) || []; if (key) cookies.set(key.trim(), value); }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url).href;
        if (response.status !== 307 && response.status !== 308) data = undefined;
        continue;
      }
      if (!response.ok) throw new Error(t('Das {name} antwortet mit Status {status}.', { name, status: response.status }));
      const parts: Uint8Array[] = []; let size = 0;
      for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += part.length;
        if (size > MAX_DOWNLOAD) throw new Error(t('Die Datei des {name} ist unerwartet groß.', { name }));
        parts.push(part);
      }
      return { url, body: Buffer.concat(parts) };
    }
    throw new Error(t('Das {name} leitet im Kreis weiter.', { name }));
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error(t('Das {name} hat nicht rechtzeitig geantwortet.', { name }));
    if (error instanceof TypeError) throw new Error(t('Das {name} ist vom Server aus nicht erreichbar.', { name }));
    throw error;
  }
}
