import { API_BASE_URL } from './apiBaseUrl';
import { download, readCatalogue, verifyChecksum, type HubConfig, type HubSource } from './hub';

export interface PluginRequirement { type: string; capability?: string; plugin?: string }

/** A plugin on this server, switched on or not (GET /plugins). */
export interface PluginPackage {
  packageName: string; enabled: boolean; fromEnvironment?: boolean; builtIn?: boolean;
  manifest?: { id: string; version: string; name: string; description?: string; extensionPoints: string[]; permissions?: string[] };
  error?: string; label?: string; description?: string; version?: string; category?: string; openAt?: string;
  permissions?: string[]; requires?: PluginRequirement[]; services?: string[];
  features?: string[]; setup?: string[]; author?: string; license?: string; requiredByConnection?: string;
}
export interface PluginContribution { pluginId: string; extensionPoint: string; key: string; label?: string; capabilities?: string[] }
export interface PluginResponse { packages: PluginPackage[]; contributions: PluginContribution[] }

/** A plugin offered in a hub catalogue. */
export interface HubPlugin {
  packageName: string; name: string; version: string; description: string; category: string;
  permissions: string[]; requires: PluginRequirement[]; services: string[];
  author: string; license: string; language: string; source: string; file: string; sha256: string;
}

/** A submission in the local hub of this server. */
export interface LocalPlugin extends HubPlugin { id: string; mine: boolean; reason?: string; status: 'pending' | 'approved' | 'rejected'; submittedAt: string }
export interface LocalPluginHub { items: LocalPlugin[]; canReview: boolean }

async function call(path: string, body?: unknown) {
  const response = await fetch(API_BASE_URL + path, { credentials: 'include',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Das hat nicht geklappt.');
  return result;
}

/** Plugins have sources and a repository of their own, apart from the forms. */
export const pluginHubConfig = (): Promise<HubConfig> => call('/config/plugin-hub');
export async function localPluginHub(): Promise<LocalPluginHub> {
  const { items, canReview } = await call('/plugin-hub');
  if (!Array.isArray(items)) throw new Error('Ungültige Einreichungsliste.');
  return { canReview, items: items.map((item: LocalPlugin) => ({ ...item, source: 'Lokaler Hub' })) };
}
export const submitPlugin = (body: { metadata: unknown; packageName: string } | { metadata: unknown; plugin: unknown }) => call('/plugin-hub', body);
export const decidePlugin = (id: string, status: 'approved' | 'rejected', reason: string) => call(`/plugin-hub/${id}/decision`, { status, reason });
export const pluginSource = (packageName: string) => call(`/plugins/packages/${encodeURIComponent(packageName)}/source`);

export const PERMISSIONS: Record<string, string> = {
  'form:read': 'Formulare lesen',
  'form:write': 'Formulare ändern',
  'patient:read': 'Patientendaten lesen',
  'ehrbase:read': 'Daten aus EHRbase lesen',
  'ehrbase:write': 'Daten in EHRbase schreiben',
  'network:request': 'Andere Server im Netzwerk oder Internet aufrufen',
};

export const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** Whether something here already provides what a plugin needs. Undefined: this version cannot tell. */
export function isMet(requirement: PluginRequirement, contributions: PluginContribution[]): boolean | undefined {
  if (requirement.type !== 'terminologyProvider') return undefined;
  return contributions.some((entry) => entry.extensionPoint === 'terminology' && entry.capabilities
    && (!requirement.capability || entry.capabilities.includes(requirement.capability)));
}

export function requirementName({ type, capability }: PluginRequirement): string {
  if (type !== 'terminologyProvider') return type;
  return capability === 'import' ? 'Terminologie-Anbieter mit Import' : 'Terminologie-Anbieter';
}

const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry);

export async function pluginCatalogue(source: HubSource): Promise<HubPlugin[]> {
  const { url, data } = await readCatalogue(source);
  const plugins = data.plugins ?? [];
  const names = new Set<string>();
  if (!Array.isArray(plugins)) throw new Error('Unbekannter Katalog');
  return plugins.map((entry) => {
    if (!['packageName', 'name', 'version', 'description', 'category', 'author', 'license', 'language', 'sha256', 'file'].every((key) => typeof entry?.[key] === 'string' && entry[key])
      || !/^formbuilder-[a-z0-9-]+$/.test(entry.packageName) || names.has(entry.packageName) || !/^\d+\.\d+\.\d+$/.test(entry.version)
      || !/^[a-f0-9]{64}$/.test(entry.sha256) || entry.file !== entry.sha256 + '.json'
      || !texts(entry.permissions) || !texts(entry.services) || !Array.isArray(entry.requires)
      || !entry.requires.every((item: PluginRequirement) => typeof item?.type === 'string')) throw new Error('Ungültiger Katalogeintrag');
    names.add(entry.packageName);
    return { ...entry, source: source.name, file: new URL(entry.file, url).href };
  });
}

/** The checked plugin file, exactly as published, so its checksum still fits after saving. */
export async function loadPluginFile(entry: HubPlugin & { id?: string }): Promise<string> {
  // The server compares the checksum of its own submissions before it answers.
  if (entry.id) return JSON.stringify((await call(`/plugin-hub/${entry.id}`)).plugin);
  const raw = await download(entry.file, 10 * 1024 ** 2);
  await verifyChecksum(raw, entry.sha256);
  return raw;
}

export function saveFile(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
