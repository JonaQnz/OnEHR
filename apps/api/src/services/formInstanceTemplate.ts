import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import axios from 'axios';
import { FORM_INSTANCE_TEMPLATE } from 'openehr-engine';
import { getEhrbaseRequestConfig } from './ehrbaseConnectionPlugins';

/**
 * EHRbase only accepts the document of a filled-in form if it knows the
 * template. onEHR adds it where it is missing and never replaces one.
 */
export interface TemplateProvision {
  /** `missing` and `denied` are answers of EHRbase: it is not there and could
   * not be added, or may not even be looked at, which saving needs as well.
   * `unreachable` says nothing. */
  state: 'present' | 'added' | 'missing' | 'denied' | 'unreachable';
  /** HTTP status of a refusal. */
  status?: number;
}

export const formInstanceTemplateFile = join(dirname(require.resolve('openehr-engine/package.json')), 'templates', `${FORM_INSTANCE_TEMPLATE}.opt.xml`);

const limits = { timeout: 8000, maxRedirects: 0, validateStatus: () => true };
const TRUSTED_FOR = 10 * 60_000;
/** By address of the EHRbase: until when the template counts as present. */
const known = new Map<string, number>();
const running = new Map<string, Promise<TemplateProvision>>();

const pause = (milliseconds: number) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

async function provide(ehrbaseUrl: string, request: { headers: Record<string, string>; auth?: { username: string; password: string } }): Promise<TemplateProvision> {
  const templates = `${ehrbaseUrl}/definition/template/adl1.4`;
  const xml = { ...limits, ...request, headers: { ...request.headers, Accept: 'application/xml' } };
  const look = async () => (await axios.get(`${templates}/${FORM_INSTANCE_TEMPLATE}`, xml)).status;
  const status = await look();
  if (status === 200) return { state: 'present' };
  if (status === 403) return { state: 'denied', status };
  // Also 401: the sign-in failed, which says nothing about the template.
  if (status !== 404) return { state: 'unreachable' };
  const opt = await readFile(formInstanceTemplateFile, 'utf8');
  const upload = await axios.post(templates, opt, { ...xml, headers: { ...xml.headers, 'Content-Type': 'application/xml' }, transformRequest: (data) => data })
    .then((response) => response.status, () => undefined);
  if (upload && upload < 300) return { state: 'added' };
  // Another process may have been faster. EHRbase answers 409 then, or 500 while the other one is still at it.
  if (!upload || upload >= 500) await pause(1000);
  if (await look() === 200) return { state: 'present' };
  return { state: 'missing', ...(upload ? { status: upload } : {}) };
}

/** `again` asks EHRbase even if the template was there a moment ago. */
export async function provideFormInstanceTemplate({ again = false } = {}): Promise<TemplateProvision> {
  try {
    const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig();
    if (!again && (known.get(ehrbaseUrl) ?? 0) > Date.now()) return { state: 'present' };
    let provision = running.get(ehrbaseUrl);
    if (!provision) {
      provision = provide(ehrbaseUrl, { headers, ...(auth ? { auth } : {}) }).finally(() => running.delete(ehrbaseUrl));
      running.set(ehrbaseUrl, provision);
    }
    const result = await provision;
    if (result.state === 'present' || result.state === 'added') known.set(ehrbaseUrl, Date.now() + TRUSTED_FOR);
    else known.delete(ehrbaseUrl);
    return result;
  } catch {
    return { state: 'unreachable' };
  }
}
