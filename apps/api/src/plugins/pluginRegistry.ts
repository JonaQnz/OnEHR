import fs from 'fs';
import path from 'path';
import { FormBuilderPlugin, PluginLogger, PluginManifest, PluginRegistry } from 'plugin-api';
import { getConfig, getPluginSettings } from '../services/configService';

const logger: PluginLogger = {
  debug: () => console.debug('[PLUGIN] Event'),
  info: () => console.info('[PLUGIN] Event'),
  warn: () => console.warn('[PLUGIN] Event'),
  error: () => console.error('[PLUGIN] Event'),
};

export interface PluginPackageStatus {
  packageName: string;
  enabled: boolean;
  manifest?: PluginManifest;
  error?: string;
  /** From package.json, for packages that are installed but switched off. */
  label?: string;
  description?: string;
  version?: string;
}

// Wires each plugin's `context.getSettings()` to this app's own persisted
// plugin-settings store, keyed generically by the calling plugin's own id -
// no plugin gets special-cased here (see the
// `[[hardcoded-example-plugin-settings-fix]]` memory for the bug this
// replaced: a shared hook dispatcher used to hardcode one specific plugin's
// id instead of using this exact mechanism).
export const pluginRegistry = new PluginRegistry(logger, undefined, getPluginSettings);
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

export function getConfiguredPluginPackages(): string[] {
  const persisted = (getConfig().pluginPackages || []).map(normalizePackageName);
  const fromEnvironment = parsePackageNames(process.env.FORM_BUILDER_PLUGINS);
  return Array.from(new Set([...persisted, ...fromEnvironment]));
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
    loaded = require(normalizedName);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown module error';
    const failure = `Unable to load plugin ${normalizedName}: ${message}`;
    failedPackages.set(normalizedName, failure);
    throw new Error(failure);
  }

  try {
    const plugin = resolvePlugin(loaded, normalizedName);
    await pluginRegistry.register(plugin);
    loadedPackages.set(normalizedName, plugin.manifest.id);
    failedPackages.delete(normalizedName);
    return plugin.manifest;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown activation error';
    const failure = `Unable to activate plugin ${normalizedName}: ${message}`;
    failedPackages.set(normalizedName, failure);
    throw new Error(failure);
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
  try {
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

/** Packages next to this app that are built for the plugin API, switched on or not. */
function installedPluginPackages(): Map<string, Pick<PluginPackageStatus, 'label' | 'description' | 'version'>> {
  const found = new Map<string, Pick<PluginPackageStatus, 'label' | 'description' | 'version'>>();
  for (const folder of require.resolve.paths('plugin-api') || []) {
    let names: string[];
    try { names = fs.readdirSync(folder); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith('formbuilder-') || found.has(name)) continue;
      try {
        const info = JSON.parse(fs.readFileSync(path.join(folder, name, 'package.json'), 'utf8'));
        if (info.name === name && (info.dependencies?.['plugin-api'] || info.peerDependencies?.['plugin-api'])) found.set(name, { label: info.displayName, description: info.description, version: info.version });
      } catch { /* not a package */ }
    }
  }
  return found;
}

export function getPluginPackageStatuses(): PluginPackageStatus[] {
  const manifests = pluginRegistry.getManifests();
  const installed = installedPluginPackages();
  return Array.from(new Set([...getConfiguredPluginPackages(), ...[...installed.keys()].sort()])).map((packageName) => {
    const pluginId = loadedPackages.get(packageName);
    const manifest = manifests.find((entry) => entry.id === pluginId);
    return { ...installed.get(packageName), packageName, enabled: Boolean(manifest), manifest, error: manifest ? undefined : failedPackages.get(packageName) };
  });
}

export async function loadConfiguredPlugins(configured?: string): Promise<void> {
  const packageNames = configured === undefined ? getConfiguredPluginPackages() : parsePackageNames(configured);
  for (const packageName of packageNames) {
    try {
      await loadPluginPackage(packageName);
    } catch (error) {
      console.error('[PLUGIN] Configuration load failed');
    }
  }
}
