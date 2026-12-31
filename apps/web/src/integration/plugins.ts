import { t } from 'core';
import { API_BASE_URL } from './apiBaseUrl';
import { download, readCatalogue, verifyChecksum, type HubConfig, type HubSource } from './hub';

export interface PluginRequirement { type: string; capability?: string; plugin?: string }
/** A service outside onEHR, by name or with a hint and the probe that tells whether it answers. */
export type PluginService = string | { name: string; text?: string; check?: string };
/** A file of a plugin. Only pictures are base64. */
export interface PluginFile { path: string; content: string; encoding?: 'base64' }

/** What the package itself says about the plugin. */
interface PluginFacts { author?: string; license?: string; requires?: PluginRequirement[]; services?: PluginService[]; provides?: string[]; steps?: string[] }

/** A plugin on this server, switched on or not (GET /plugins). */
export interface PluginPackage extends PluginFacts {
  packageName: string; enabled: boolean; fromEnvironment?: boolean; builtIn?: boolean; fromHub?: boolean;
  manifest?: { id: string; version: string; name: string; description?: string; extensionPoints: string[]; permissions?: string[] };
  error?: string; label?: string; description?: string; version?: string; category?: string; openAt?: string;
  permissions?: string[];
  /** Name of the system connection that signs in through it; it cannot be switched off meanwhile. */
  requiredByConnection?: string;
}
export interface PluginContribution { pluginId: string; extensionPoint: string; key: string; label?: string; capabilities?: string[] }
export interface PluginResponse { packages: PluginPackage[]; contributions: PluginContribution[] }

/** A plugin offered in a hub catalogue. */
export interface HubPlugin extends PluginFacts {
  packageName: string; name: string; version: string; description: string; category: string;
  permissions: string[]; requires: PluginRequirement[]; services: PluginService[];
  author: string; license: string; language: string; source: string; file: string; sha256: string;
  /** Only in the local hub of this server, which can install it. */
  id?: string;
}

/** A submission in the local hub of this server. */
export interface LocalPlugin extends HubPlugin { id: string; mine: boolean; reason?: string; status: 'pending' | 'approved' | 'rejected'; submittedAt: string }
export interface LocalPluginHub { items: LocalPlugin[]; canReview: boolean }

/** One card: a plugin on this server, one offered in a hub, or both. */
export interface Entry { id: string; name: string; description: string; version?: string; category: string; source: string; local?: PluginPackage; hub?: HubPlugin; submission?: LocalPlugin }

async function call(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const response = await fetch(API_BASE_URL + path, { credentials: 'include', method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || t('Das hat nicht geklappt.'));
  return result;
}

/** Plugins have sources and a repository of their own, apart from the forms. */
export const pluginHubConfig = (): Promise<HubConfig> => call('/config/plugin-hub');
export async function localPluginHub(): Promise<LocalPluginHub> {
  const { items, canReview } = await call('/plugin-hub');
  if (!Array.isArray(items)) throw new Error(t('Ungültige Einreichungsliste.'));
  return { canReview, items: items.map((item: LocalPlugin) => ({ ...item, source: t('Lokaler Hub') })) };
}
export const submitPlugin = (body: { metadata: unknown; packageName: string; screenshots?: string[] } | { metadata: unknown; plugin: unknown }) => call('/plugin-hub', body);
export const decidePlugin = (id: string, status: 'approved' | 'rejected', reason: string) => call(`/plugin-hub/${id}/decision`, { status, reason });
export const installPlugin = (id: string): Promise<PluginResponse> => call(`/plugin-hub/${id}/install`, {});
export const removePlugin = (packageName: string): Promise<PluginResponse> => call(`/plugins/packages/${encodeURIComponent(packageName)}`, undefined, 'DELETE');
export const pluginSource = (packageName: string) => call(`/plugins/packages/${encodeURIComponent(packageName)}/source`);

export const PERMISSIONS: Record<string, string> = {
  'form:read': t('Formulare lesen'),
  'form:write': t('Formulare ändern'),
  'patient:read': t('Patientendaten lesen'),
  'patient:write': t('Patienten anlegen und Stammdaten ändern'),
  'records:read': t('Alle abgesendeten Formulare lesen, über alle Patienten hinweg'),
  'ehrbase:read': t('Daten aus EHRbase lesen'),
  'ehrbase:write': t('Daten in EHRbase schreiben'),
  'network:request': t('Andere Server im Netzwerk oder Internet aufrufen'),
};

export const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** Whether something here already provides what a plugin needs. Undefined: this version cannot tell. */
export function isMet(requirement: PluginRequirement, { packages, contributions }: PluginResponse): boolean | undefined {
  if (requirement.type !== 'terminologyProvider') return requirement.plugin ? packages.some((item) => item.packageName === requirement.plugin && item.enabled) : undefined;
  return contributions.some((entry) => entry.extensionPoint === 'terminology' && entry.capabilities
    && (!requirement.capability || entry.capabilities.includes(requirement.capability)));
}

export function requirementName({ type, capability }: PluginRequirement): string {
  if (type !== 'terminologyProvider') return type;
  return capability === 'import' ? t('Terminologie-Anbieter mit Import') : t('Terminologie-Anbieter');
}

/** The plugin and everything it still needs, in the order to take them: what is needed comes first. */
export function installPlan(entry: Entry, entries: Entry[], data: PluginResponse) {
  const order: Entry[] = [], missing: PluginRequirement[] = [], seen = new Set<string>();
  const visit = (item: Entry) => {
    seen.add(item.id);
    for (const need of (item.local ?? item.hub)?.requires || []) {
      if (isMet(need, data) !== false || (need.plugin && seen.has(need.plugin))) continue;
      const helper = entries.find((other) => other.id === need.plugin);
      if (!helper) missing.push(need); else if (!helper.local?.enabled) visit(helper); else missing.push(need);
    }
    order.push(item);
  };
  visit(entry);
  return { order, missing };
}

/** A newer version in a hub than the one on this server. */
export const updateOf = ({ version, hub }: Entry) => hub && version && newer(hub.version, version) ? hub : undefined;

export interface Step { entry: Entry; install?: HubPlugin; turnOn: boolean }
/** What one click does: install or update the plugin, take along what it needs, switch it on. */
export function stepsFor(entry: Entry, entries: Entry[], data: PluginResponse, update = false): { steps: Step[]; missing: PluginRequirement[]; elsewhere: Entry[] } {
  const offer = update ? updateOf(entry) : undefined;
  const { order, missing } = installPlan(offer ? { ...entry, local: undefined, hub: offer } : entry, entries, data);
  const all = order.map((item, index): Step => index === order.length - 1
    ? { entry, install: offer ?? (entry.local ? undefined : entry.hub), turnOn: !update }
    : { entry: item, install: item.local ? undefined : item.hub, turnOn: true });
  const possible = (step: Step) => !step.install || Boolean(step.install.id);
  return { steps: all.filter(possible), missing, elsewhere: all.filter((step) => !possible(step)).map((step) => step.entry) };
}

export const serviceOf = (service: PluginService) => typeof service === 'string' ? { name: service, text: undefined, check: undefined } : service;
export type ServiceState = 'ready' | 'down' | 'unchecked';
/** Asks the server to try the service it is set up for. Needs system.configure; without it nothing is known. */
export async function checkService(check: string): Promise<ServiceState> {
  try { return (await call(`/config/check/${encodeURIComponent(check)}`, {})).state === 'error' ? 'down' : 'ready'; } catch { return 'unchecked'; }
}

const isService = (value: any) => typeof value === 'string' ? Boolean(value)
  : typeof value?.name === 'string' && [value.text, value.check].every((entry) => entry === undefined || typeof entry === 'string');
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry);

export async function pluginCatalogue(source: HubSource): Promise<HubPlugin[]> {
  const { url, data } = await readCatalogue(source);
  const plugins = data.plugins ?? [];
  const names = new Set<string>();
  if (!Array.isArray(plugins)) throw new Error(t('Unbekannter Katalog'));
  return plugins.map((entry) => {
    if (!['packageName', 'name', 'version', 'description', 'category', 'author', 'license', 'language', 'sha256', 'file'].every((key) => typeof entry?.[key] === 'string' && entry[key])
      || !/^formbuilder-[a-z0-9-]+$/.test(entry.packageName) || names.has(entry.packageName) || !/^\d+\.\d+\.\d+$/.test(entry.version)
      || !/^[a-f0-9]{64}$/.test(entry.sha256) || entry.file !== entry.sha256 + '.json'
      || !texts(entry.permissions) || !Array.isArray(entry.services) || !entry.services.every(isService)
      || ![entry.provides, entry.steps].every((list) => list === undefined || texts(list)) || !Array.isArray(entry.requires)
      || !entry.requires.every((item: PluginRequirement) => typeof item?.type === 'string')) throw new Error(t('Ungültiger Katalogeintrag'));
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
