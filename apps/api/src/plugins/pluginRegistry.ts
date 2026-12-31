import fs from 'fs';
import path from 'path';
import { FormBuilderPlugin, PLUGIN_PERMISSIONS, PluginLogger, PluginManifest, PluginRegistry, type PluginHostServices, type PluginStorage } from 'plugin-api';
import { errorOrigin } from '../middleware/diagnostics';
import { dataDirectory, getConfig, getPluginSettings } from '../services/configService';
import { loadPluginMessages } from '../services/languageService';
import { newerVersion } from './pluginVersions';

/**
 * What the log says about a plugin: the registry's fixed message, which plugin
 * it was and where an error came from. A plugin's own text and all other
 * details are left out, since they may carry clinical content.
 */
export function pluginLogLine(message: string, details: Record<string, unknown> = {}): string {
  const named = Object.fromEntries(['pluginId', 'hook', 'actionId'].flatMap((key) => (typeof details[key] === 'string' ? [[key, details[key]]] : [])));
  return `[PLUGIN] ${message} ${JSON.stringify({ ...named, ...errorOrigin(details.cause) })}`;
}
const logger: PluginLogger = {
  debug: (message, details) => console.debug(pluginLogLine(message, details)),
  info: (message, details) => console.info(pluginLogLine(message, details)),
  warn: (message, details) => console.warn(pluginLogLine(message, details)),
  error: (message, details) => console.error(pluginLogLine(message, details)),
};

/** Something else that has to run here before the plugin is of any use. */
export interface PluginRequirement { type: string; capability?: string; plugin?: string }

/** A service outside onEHR. `check` names the probe that tells whether it answers (settingsChecks.ts). */
export type PluginService = string | { name: string; text?: string; check?: string };

/** Read from package.json, because a manifest is only known after running the plugin's code. */
export interface PluginPackageInfo {
  label?: string;
  description?: string;
  version?: string;
  author?: string;
  license?: string;
  category?: string;
  /** Undefined if the package does not say. */
  permissions?: string[];
  requires?: PluginRequirement[];
  services?: PluginService[];
  /** What it adds to onEHR, one sentence each. */
  provides?: string[];
  /** How to set it up and start using it, in order. */
  steps?: string[];
  /** Where to go in onEHR once it is switched on. */
  openAt?: string;
  /** Part of the web app; there is nothing to switch. */
  builtIn?: boolean;
  /** Installed from the local hub, not part of the image. */
  fromHub?: boolean;
  /** Ids of the sign-in methods for system connections it brings along. */
  connectionAuth?: string[];
}

export interface PluginPackageStatus extends PluginPackageInfo {
  packageName: string;
  enabled: boolean;
  /** Listed in FORM_BUILDER_PLUGINS, so it is on again after a restart. */
  fromEnvironment: boolean;
  /** Name of a system connection that signs in through this plugin; it cannot be switched off meanwhile. */
  requiredByConnection?: string;
  manifest?: PluginManifest;
  error?: string;
}

// Wires each plugin's `context.getSettings()` to this app's own persisted
// plugin-settings store, keyed generically by the calling plugin's own id -
// no plugin gets special-cased here (see the
// `[[hardcoded-example-plugin-settings-fix]]` memory for the bug this
// replaced: a shared hook dispatcher used to hardcode one specific plugin's
// id instead of using this exact mechanism).
/** `context.storage`: one JSON file per key under data/plugins/<plugin id>/, replaced atomically. */
function pluginStorage(pluginId: string): PluginStorage {
  const folder = () => path.join(dataDirectory(), 'plugins', pluginId.replace(/[^a-zA-Z0-9._-]/g, '_'));
  return {
    async read(key) {
      try { return JSON.parse(await fs.promises.readFile(path.join(folder(), `${key}.json`), 'utf8')); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async write(key, value) {
      await fs.promises.mkdir(folder(), { recursive: true });
      const target = path.join(folder(), `${key}.json`);
      const temporary = `${target}.${process.pid}.tmp`;
      await fs.promises.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
      await fs.promises.rename(temporary, target);
    },
  };
}

/** Loaded on first use: the patient service itself needs this registry (connection plugins). */
const pluginServices = (pluginId: string): PluginHostServices => {
  const load = () => (require('../services/pluginHostServices') as typeof import('../services/pluginHostServices')).pluginHostServices(pluginId);
  return {
    patients: { find: (...args) => load().patients!.find(...args), save: (...args) => load().patients!.save(...args) },
    records: { forms: () => load().records!.forms(), definition: (...args) => load().records!.definition(...args), list: (...args) => load().records!.list(...args) },
  };
};

export const pluginRegistry = new PluginRegistry(logger, undefined, getPluginSettings, pluginStorage, pluginServices);
const loadedPackages = new Map<string, string>();
const failedPackages = new Map<string, string>();
const packageNamePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

function normalizePackageName(value: string): string {
  const packageName = value.trim();
  if (!packageNamePattern.test(packageName)) {
    throw new Error('Plugin package names must be npm package names, not file paths');
  }
  return packageName;
}

function parsePackageNames(configured?: string): string[] {
  return Array.from(new Set((configured || '').split(',').map((name) => name.trim()).filter(Boolean).map(normalizePackageName)));
}

/** The installed package that announces a sign-in method for system connections (`onehr.connectionAuth` in its package.json). */
export function connectionAuthPackage(method: string): { packageName: string; label?: string } | undefined {
  const [packageName, found] = [...installedPluginPackages()].find(([, { info }]) => info.connectionAuth?.includes(method)) || [];
  return packageName ? { packageName, label: found?.info.label } : undefined;
}

/** Sign-in methods of the stored connections that are not built in. */
const connectionsWithPluginSignIn = () => (getConfig().ehrbaseConnections || []).filter(({ authPlugin }) => authPlugin && authPlugin !== 'none' && authPlugin !== 'basic');

/**
 * Plugins that a stored system connection signs in with, and the name of
 * the first such connection. They load at start and cannot be switched off
 * while a connection uses them: without them onEHR could not reach EHRbase
 * and, where people sign in through the platform, nobody could sign in.
 */
export function pluginsRequiredBySettings(): Map<string, string> {
  const required = new Map<string, string>();
  for (const connection of connectionsWithPluginSignIn()) {
    const packageName = connectionAuthPackage(connection.authPlugin)?.packageName;
    if (packageName && !required.has(packageName)) required.set(packageName, connection.name);
  }
  return required;
}

export function getConfiguredPluginPackages(): string[] {
  const persisted = (getConfig().pluginPackages || []).map(normalizePackageName);
  const fromEnvironment = parsePackageNames(process.env.FORM_BUILDER_PLUGINS);
  return Array.from(new Set([...persisted, ...fromEnvironment, ...pluginsRequiredBySettings().keys()]));
}

function resolvePlugin(moduleValue: unknown, packageName: string): FormBuilderPlugin {
  const moduleRecord = moduleValue as { default?: unknown; plugin?: unknown };
  const candidate = moduleRecord?.default || moduleRecord?.plugin || moduleValue;
  if (!candidate || typeof candidate !== 'object') {
    throw new Error(`Package ${packageName} does not export a Form Builder plugin`);
  }
  return candidate as FormBuilderPlugin;
}

export async function loadPluginPackage(packageName: string): Promise<PluginManifest> {
  const normalizedName = normalizePackageName(packageName);
  const alreadyLoadedId = loadedPackages.get(normalizedName);
  if (alreadyLoadedId) {
    const existing = pluginRegistry.getManifests().find((manifest) => manifest.id === alreadyLoadedId);
    if (existing) return existing;
    loadedPackages.delete(normalizedName);
    failedPackages.delete(normalizedName);
  }

  let loaded: unknown;
  try {
    const installed = installedPluginPackages().get(normalizedName);
    if (installed?.info.fromHub) linkServerModules();
    if (installed) loadPluginMessages(normalizedName, installed.folder);
    loaded = require(installed?.info.fromHub ? installed.folder : normalizedName);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown module error';
    const failure = `Unable to load plugin ${normalizedName}: ${message}`;
    // Or the next attempt would run the same code again, whatever has replaced it on disk.
    clearPluginRequireCache(normalizedName);
    failedPackages.set(normalizedName, failure);
    throw Object.assign(new Error(failure), { cause: error });
  }

  try {
    const plugin = resolvePlugin(loaded, normalizedName);
    const announced = installedPluginPackages().get(normalizedName)?.info.permissions;
    const hidden = announced && (plugin.manifest?.permissions || []).filter((permission) => !announced.includes(permission));
    if (hidden?.length) throw new Error(`package.json does not announce the permissions ${hidden.join(', ')}`);
    await pluginRegistry.register(plugin);
    loadedPackages.set(normalizedName, plugin.manifest.id);
    failedPackages.delete(normalizedName);
    return plugin.manifest;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown activation error';
    const failure = `Unable to activate plugin ${normalizedName}: ${message}`;
    clearPluginRequireCache(normalizedName);
    failedPackages.set(normalizedName, failure);
    throw Object.assign(new Error(failure), { cause: error });
  }
}

/** Node caches every file a `require()`d package pulls in (not just its
 * entry point), keyed by resolved absolute path - so without this, unloading
 * a plugin and loading it again would silently keep running the exact same
 * cached code, not whatever changed on disk since. Only the plugin's own
 * package directory is cleared, not its private node_modules if it has one,
 * to avoid disturbing dependencies that may be shared elsewhere. */
function clearPluginRequireCache(packageName: string): void {
  let packageRoot: string;
  const installed = installedPluginPackages().get(packageName);
  if (installed) packageRoot = installed.folder;
  else try {
    packageRoot = path.dirname(require.resolve(`${packageName}/package.json`));
  } catch {
    try { packageRoot = path.dirname(require.resolve(packageName)); }
    catch { return; }
  }
  for (const cachedPath of Object.keys(require.cache)) {
    if (cachedPath === packageRoot || cachedPath.startsWith(packageRoot + path.sep)) {
      delete require.cache[cachedPath];
    }
  }
}

export function unloadPluginPackage(packageName: string): boolean {
  const normalizedName = normalizePackageName(packageName);
  const pluginId = loadedPackages.get(normalizedName);
  if (!pluginId) return false;
  loadedPackages.delete(normalizedName);
  failedPackages.delete(normalizedName);
  clearPluginRequireCache(normalizedName);
  return pluginRegistry.unregister(pluginId);
}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const texts = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => Boolean(text(entry))) : undefined;

function packageInfo(source: any): PluginPackageInfo {
  const store = source.onehr && typeof source.onehr === 'object' ? source.onehr : {};
  return {
    label: text(source.displayName), description: text(source.description), version: text(source.version),
    author: text(source.author) || text(source.author?.name), license: text(source.license),
    category: text(store.category), provides: texts(store.provides), steps: texts(store.steps),
    services: Array.isArray(store.services) ? store.services.filter((entry: any) => text(entry) || text(entry?.name))
      .map((entry: any) => typeof entry === 'string' ? entry : { name: entry.name, text: text(entry.text), check: text(entry.check) }) : undefined,
    permissions: texts(store.permissions)?.filter((entry) => (PLUGIN_PERMISSIONS as readonly string[]).includes(entry)),
    requires: Array.isArray(store.requires) ? store.requires.filter((entry: any) => text(entry?.type))
      .map((entry: any) => ({ type: entry.type, capability: text(entry.capability), plugin: text(entry.plugin) })) : undefined,
    openAt: /^\/[a-z]/.test(store.openAt) ? store.openAt : undefined,
    connectionAuth: texts(store.connectionAuth),
    ...(store.builtIn === true ? { builtIn: true } : {}),
  };
}

/** Where plugins from the local hub are installed. Under DATA_DIR, so they outlast a new image, and apart from
 * data/plugins, where the plugins keep their own files: replacing or removing the code must not touch those. */
export const hubPluginRoot = () => path.join(process.env.DATA_DIR || path.resolve(__dirname, '../../../../data'), 'plugin-packages');

/** The node_modules folder with the libraries of this server. */
export function serverModules(): string {
  const found = (require.resolve.paths('plugin-api') || []).find((root) => fs.existsSync(path.join(root, 'plugin-api')));
  if (!found) throw new Error('plugin-api is not installed');
  return found;
}

/** Lets plugins under DATA_DIR use the server's own libraries, the very same instances. The path differs between images. */
export function linkServerModules(): void {
  const link = path.join(hubPluginRoot(), 'node_modules');
  const target = serverModules();
  try { if (fs.readlinkSync(link) === target) return; fs.unlinkSync(link); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  fs.symlinkSync(target, link, 'dir');
}

/** Packages next to this app or from the local hub that are built for the plugin API, switched on or not. */
function installedPluginPackages(): Map<string, { folder: string; info: PluginPackageInfo }> {
  const found = new Map<string, { folder: string; info: PluginPackageInfo }>();
  const hubRoot = hubPluginRoot();
  for (const root of [...(require.resolve.paths('plugin-api') || []), hubRoot]) {
    const fromHub = root === hubRoot;
    let names: string[];
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith('formbuilder-') || (found.has(name) && !fromHub)) continue;
      try {
        const folder = fs.realpathSync(path.join(root, name));
        const source = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
        if (source.name !== name || !(source.dependencies?.['plugin-api'] || source.peerDependencies?.['plugin-api'])) continue;
        // The image may have caught up with, or overtaken, what the hub once delivered.
        const shipped = found.get(name)?.info;
        if (shipped && (shipped.builtIn || !newerVersion(source.version, shipped.version || '0'))) continue;
        found.set(name, { folder, info: { ...packageInfo(source), ...(fromHub ? { fromHub } : {}) } });
      } catch { /* not a package */ }
    }
  }
  return found;
}

/** Loading runs the package's code, so only plugins found here or named by the operator qualify. */
export function canSwitchOnPluginPackage(packageName: string): boolean {
  const installed = installedPluginPackages().get(packageName);
  return installed ? !installed.info.builtIn : getConfiguredPluginPackages().includes(packageName);
}

/** The folder a listed plugin was installed from. */
export const pluginPackageFolder = (packageName: string): string | undefined => installedPluginPackages().get(packageName)?.folder;

export function getPluginPackageStatuses(): PluginPackageStatus[] {
  const manifests = pluginRegistry.getManifests();
  const installed = installedPluginPackages();
  for (const [name, { folder }] of installed) loadPluginMessages(name, folder);
  const fromEnvironment = parsePackageNames(process.env.FORM_BUILDER_PLUGINS);
  const required = pluginsRequiredBySettings();
  return Array.from(new Set([...getConfiguredPluginPackages(), ...[...installed.keys()].sort()])).map((packageName) => {
    const pluginId = loadedPackages.get(packageName);
    const manifest = manifests.find((entry) => entry.id === pluginId);
    return {
      ...installed.get(packageName)?.info, packageName, enabled: Boolean(manifest), fromEnvironment: fromEnvironment.includes(packageName),
      ...(required.has(packageName) ? { requiredByConnection: required.get(packageName) } : {}),
      manifest, error: manifest ? undefined : failedPackages.get(packageName),
    };
  });
}

export async function loadConfiguredPlugins(configured?: string): Promise<void> {
  const packageNames = configured === undefined ? getConfiguredPluginPackages() : parsePackageNames(configured);
  for (const packageName of packageNames) {
    try {
      await loadPluginPackage(packageName);
    } catch (error) {
      const { cause = error } = error as { cause?: unknown };
      console.error('[PLUGIN] Configuration load failed', JSON.stringify({ packageName, ...errorOrigin(cause) }));
    }
  }
  if (configured !== undefined) return;
  // Otherwise this only shows once a request to EHRbase, or a sign-in, fails.
  for (const method of new Set(connectionsWithPluginSignIn().map(({ authPlugin }) => authPlugin))) {
    if (!pluginRegistry.getConnectionAuthProvider(method)) console.error('[PLUGIN] A system connection uses a sign-in method that no running plugin offers', JSON.stringify({ method, plugin: connectionAuthPackage(method)?.packageName ?? 'not installed' }));
  }
}
