import { t } from 'core';
import allergien from '../../../../examples/bundles/allergien/card.json';
import medikation from '../../../../examples/bundles/medikation/card.json';
import eingriffe from '../../../../examples/bundles/eingriffe/card.json';
import familie from '../../../../examples/bundles/familie/card.json';
import drink from '../../../../examples/bundles/trinken/card.json';
import sleep from '../../../../examples/bundles/schlaf/card.json';
import vitalzeichen from '../../../../examples/bundles/vitalzeichen/card.json';
import schmerz from '../../../../examples/bundles/schmerz/card.json';
import pflegeassessment from '../../../../examples/bundles/pflegeassessment/card.json';
import sozialanamnese from '../../../../examples/bundles/sozialanamnese/card.json';
import kurzuebersicht from '../../../../examples/bundles/kurzuebersicht/card.json';
import aufnahme from '../../../../examples/bundles/aufnahme/card.json';
import { API_BASE_URL } from './apiBaseUrl';
import { isFormBundle, type FormBundle } from './formBundle';

export interface HubEntry {
  packageId: string; name: string; version: string; description: string; author: string;
  category: string; language: string; license: string; lineage: string; rootHash: string;
  source: string; file: string; sha256: string; screenshot?: string; example?: string;
}
export interface HubSource { name: string; url: string }
export interface Installed { bundleOrigin?: { lineage: string; version: string; checksum: string } }

export const example: HubEntry = {
  source: t('Mitgeliefert'), packageId: 'org.onehr.mobilitaet', name: t('Mobilitätsverlauf'),
  category: 'Rehabilitation', language: 'DE', version: '1.0.0', license: t('MIT; internationale openEHR-Archetypen CC BY-SA'),
  author: 'onEHR', description: t('Gehstrecke, Unterstützung und Pausen dokumentieren. Frühere Einheiten im Diagramm vergleichen und das nächste Ziel festhalten.'),
  lineage: '8d52e984-87c3-4783-9242-b39c7d1300f1', file: '',
  rootHash: 'sha256:d46bfd1dd4c6cf39eb9202fa15b7d2322a8174ca0c9220e6bb705bc4ee04648f',
  sha256: 'c5ed48bc3cc7b9c7e8d19dcc7b9103fbdb76fd54c9ef9f7254dd57a443c74e43',
};

export const histories: HubEntry[] = [allergien, medikation, eingriffe, familie];
/** Ward and admission, see examples/bundles/BASISPAKETE.md. */
export const basics: HubEntry[] = [vitalzeichen, schmerz, pflegeassessment, sozialanamnese, kurzuebersicht];
/** One complete clinical case made of the packages above, see examples/bundles/aufnahme/README.md. */
export const admission: HubEntry = aufnahme;
export const starters: HubEntry[] = [example, drink, sleep, ...histories, ...basics, admission];
// The cards are files with German texts. They stay the same objects, loadPackage tells them apart by that.
for (const card of starters) if (card !== example) {
  Object.assign(card, { source: t(card.source), name: t(card.name), description: t(card.description), license: t(card.license) }, card.example && { example: t(card.example) });
}
export type LocalEntry = HubEntry & {
  id:string; mine:boolean; reason?:string; status:'pending'|'approved'|'rejected'; submittedAt:string;
};
export interface LocalHub { items: LocalEntry[]; canReview: boolean }
export async function localHub(): Promise<LocalHub> {
  const response = await fetch(API_BASE_URL + '/hub');
  if (!response.ok) throw Error(t('Lokale Einreichungen sind nicht verfügbar.'));
  const result = await response.json();
  if (!Array.isArray(result.items)) throw Error(t('Ungültige Einreichungsliste.'));
  return { canReview:result.canReview, items:result.items.map((item:LocalEntry) =>
    ({ ...item, source:t('Lokaler Hub'), file:'' })) };
}
export function installState(entry: HubEntry, forms: Installed[]) {
  const versions = forms.map(f => f.bundleOrigin).filter(v => v?.lineage === entry.lineage && typeof v.version === 'string');
  if (versions.some(v => v?.checksum === entry.rootHash && v.version === entry.version)) return t('Installiert');
  if (!versions.length) return t('Verfügbar');
  const latest = versions.map(v => v!.version).sort((a,b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)!;
  return entry.version.localeCompare(latest, 'en', { numeric: true }) > 0 ? t('Update verfügbar') : t('Andere Version');
}

export async function download(url: string, limit: number) {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(20000), cache: 'no-cache' });
  if (!response.ok || !response.body) throw new Error(t('Download fehlgeschlagen'));
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let text = '', size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw new Error(t('Datei ist zu groß')); }
    text += decoder.decode(value, { stream: true });
  }
}

export type HubConfig = { sources: HubSource[]; submissionRepository: string };
export async function hubConfig(): Promise<HubConfig> {
  const response = await fetch(API_BASE_URL + '/config/hub', { credentials: 'include', cache: 'no-store' });
  if (!response.ok && response.status !== 404) throw new Error(t('Hub-Konfiguration nicht verfügbar'));
  const override = response.ok ? await response.json() : null;
  return override ?? fileHubConfig();
}

export async function fileHubConfig(): Promise<HubConfig> {
  const config = JSON.parse(await download('/hub.json', 65536));
  if (!Array.isArray(config.sources) || config.sources.some((s: HubSource) =>
    !s || typeof s.name !== 'string' || typeof s.url !== 'string') ||
    (config.submissionRepository && !/^[\w.-]+\/[\w.-]+$/.test(config.submissionRepository))) throw new Error(t('Ungültige Hub-Konfiguration'));
  return config;
}

/** The catalogue file of a source. Forms and plugins share it. */
export async function readCatalogue(source: HubSource) {
  const url = new URL(source.url, location.origin);
  if ((url.protocol !== 'https:' && url.origin !== location.origin) || url.username || url.password) throw new Error(t('Unsichere Quelle'));
  const data = JSON.parse(await download(url.href, 2 * 1024 ** 2));
  if (data.schema !== 1 || !Array.isArray(data.packages)) throw new Error(t('Unbekannter Katalog'));
  return { url, data };
}

export async function catalogue(source: HubSource): Promise<HubEntry[]> {
  const { url, data } = await readCatalogue(source);
  const ids = new Set<string>();
  return data.packages.map((p: HubEntry) => {
    if (!['packageId','name','version','description','author','category','language','license','lineage','rootHash','sha256','file']
      .every(key => typeof p?.[key as keyof HubEntry] === 'string' && p[key as keyof HubEntry]) ||
      ids.has(p.packageId) || !/^[a-f0-9]{64}$/.test(p.sha256) || p.file !== p.sha256 + '.json' ||
      (p.screenshot !== undefined && (typeof p.screenshot !== 'string' || !/^[a-f0-9]{64}\.png$/.test(p.screenshot)))) throw new Error(t('Ungültiger Katalogeintrag'));
    ids.add(p.packageId);
    return { ...p, source: source.name, file: new URL(p.file, url).href,
      screenshot: p.screenshot && new URL(p.screenshot, url).href };
  });
}

export async function verifyChecksum(raw: string, sha256: string) {
  if (!crypto.subtle) throw new Error(t('Für externe Pakete ist HTTPS erforderlich.'));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error(t('Paket stimmt nicht mit der Prüfsumme im Katalog überein.'));
}

export async function loadPackage(entry: HubEntry): Promise<FormBundle> {
  let raw: string;
  if (entry.file) raw = await download(entry.file, 50 * 1024 ** 2);
  else if (entry === example) raw = (await import('../../../../examples/bundles/mobilitaet/mobilitaet.json?raw')).default;
  else if (entry === drink) raw = (await import('../../../../examples/bundles/trinken/trinken.json?raw')).default;
  else if (entry === sleep) raw = (await import('../../../../examples/bundles/schlaf/schlaf.json?raw')).default;
  else if (entry === allergien) raw = (await import('../../../../examples/bundles/allergien/allergien.json?raw')).default;
  else if (entry === medikation) raw = (await import('../../../../examples/bundles/medikation/medikation.json?raw')).default;
  else if (entry === eingriffe) raw = (await import('../../../../examples/bundles/eingriffe/eingriffe.json?raw')).default;
  else if (entry === familie) raw = (await import('../../../../examples/bundles/familie/familie.json?raw')).default;
  else if (entry === vitalzeichen) raw = (await import('../../../../examples/bundles/vitalzeichen/vitalzeichen.json?raw')).default;
  else if (entry === schmerz) raw = (await import('../../../../examples/bundles/schmerz/schmerz.json?raw')).default;
  else if (entry === pflegeassessment) raw = (await import('../../../../examples/bundles/pflegeassessment/pflegeassessment.json?raw')).default;
  else if (entry === sozialanamnese) raw = (await import('../../../../examples/bundles/sozialanamnese/sozialanamnese.json?raw')).default;
  else if (entry === kurzuebersicht) raw = (await import('../../../../examples/bundles/kurzuebersicht/kurzuebersicht.json?raw')).default;
  else if (entry === admission) raw = (await import('../../../../examples/bundles/aufnahme/aufnahme.json?raw')).default;
  else throw Error(t('Unbekanntes Starterpaket.'));
  if (entry.file) await verifyChecksum(raw, entry.sha256);
  const b = JSON.parse(raw);
  if (!isFormBundle(b) || !Array.isArray(b.manifest?.items) ||
    !b.manifest.items.every(i => i && typeof i.name === 'string' && typeof i.key === 'string' && typeof i.version === 'string') ||
    !Array.isArray(b.warnings) || !b.warnings.every(w => typeof w === 'string') || b.manifest?.version !== entry.version || (entry.file ? b.manifest.name : t(b.manifest.name)) !== entry.name ||
    b.manifest.source.lineageId !== entry.lineage || b.manifest.items.find(i => i.key === b.manifest.root)?.checksum !== entry.rootHash)
    throw new Error(t('Formular und Katalogeintrag stimmen nicht überein.'));
  return b;
}
