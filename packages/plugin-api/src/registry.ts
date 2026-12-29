import type {
  ConnectionAuthProvider,
  FormBuilderPlugin,
  FormDataProvider,
  GuestAccessProvider,
  JsonValue,
  LoginProvider,
  PluginAction,
  PluginActionContext,
  PluginActionResult,
  PluginActivationContext,
  PluginContribution,
  PluginHook,
  PluginHookContext,
  PluginHookName,
  PluginHookResult,
  PluginHostServices,
  PluginLogger,
  PluginNotice,
  PluginSnapshot,
  PluginStorage,
  PluginValidationError,
  RegisteredContribution,
  TerminologyProvider,
  TerminologySource,
} from './contracts';
import { PLUGIN_API_VERSION, PLUGIN_EXTENSION_POINTS, PLUGIN_HOST_INFO, PLUGIN_PERMISSIONS } from './manifest';
import type { PluginManifest, PluginPermission } from './manifest';

const HOOK_NAMES: readonly PluginHookName[] = [
  'beforeFormLoad',
  'afterFormLoad',
  'beforeFormSave',
  'afterFormSave',
  'beforeLoad',
  'afterLoad',
  'beforeSave',
  'afterSave',
  'beforeValidate',
  'afterValidate',
  'beforeSubmit',
  'afterSubmit',
];

const extensionPointSet = new Set<string>(PLUGIN_EXTENSION_POINTS);
const permissionSet = new Set<string>(PLUGIN_PERMISSIONS);
const hookNameSet = new Set<string>(HOOK_NAMES);

function validateManifest(manifest: PluginManifest): void {
  if (!manifest || typeof manifest !== 'object') throw new Error('Plugin manifest is required');
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(manifest.id)) {
    throw new Error('Plugin manifest id must be a lowercase namespace identifier');
  }
  if (!manifest.name || !manifest.version) throw new Error('Plugin manifest name and version are required');
  if (manifest.apiVersion !== PLUGIN_API_VERSION) {
    throw new Error(`Plugin API version "${PLUGIN_API_VERSION}" is required`);
  }
  if (!Array.isArray(manifest.extensionPoints) || manifest.extensionPoints.length === 0) {
    throw new Error('Plugin manifest must declare at least one extension point');
  }
  if (new Set(manifest.extensionPoints).size !== manifest.extensionPoints.length) {
    throw new Error('Plugin manifest extension points must be unique');
  }
  for (const point of manifest.extensionPoints) {
    if (!extensionPointSet.has(point)) throw new Error(`Unsupported plugin extension point: ${point}`);
  }
  for (const permission of manifest.permissions || []) {
    if (!permissionSet.has(permission)) throw new Error(`Unsupported plugin permission: ${permission}`);
  }
  if (new Set(manifest.permissions || []).size !== (manifest.permissions || []).length) {
    throw new Error('Plugin manifest permissions must be unique');
  }
}

function validateContribution(contribution: PluginContribution): void {
  if (!contribution || typeof contribution !== 'object') throw new Error('Plugin contribution is required');
  if (!extensionPointSet.has(contribution.extensionPoint)) {
    throw new Error(`Unsupported plugin extension point: ${contribution.extensionPoint}`);
  }
  if (!contribution.key || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(contribution.key)) {
    throw new Error('Plugin contribution key must be a lowercase namespace identifier');
  }
  if (contribution.extensionPoint === 'widget') {
    if (!contribution.packageId || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(contribution.packageId)) throw new Error('Widget packageId must be a lowercase namespace identifier');
    if (!contribution.label?.trim() || !Array.isArray(contribution.widgets) || contribution.widgets.length === 0) throw new Error('Widget package must declare a label and at least one widget');
    const widgetIds = new Set<string>();
    for (const widget of contribution.widgets) {
      if (!widget || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(widget.id) || widgetIds.has(widget.id)) throw new Error('Widget package widget ids must be unique lowercase namespace identifiers');
      widgetIds.add(widget.id);
      if (!widget.title?.trim() || !widget.aqlFunction?.packageName?.trim() || !widget.aqlFunction?.name?.trim()) throw new Error('Widget package widgets require a title and qualified AQL function');
      if (widget.requiredContext.length !== 1 || widget.requiredContext[0] !== 'ehrId') throw new Error('Widget package widgets must require ehrId context');
      if (!widget.columns?.value?.trim() || !widget.chart || !['line', 'area', 'bar', 'metric', 'table', 'text'].includes(widget.chart.type)) throw new Error('Widget package widgets require named columns and a supported chart type');
    }
  }
}

/** Plugins run in-process with no sandbox (see pluginRegistry.ts on the host
 * side) - there is no way to forcibly stop a plugin's code once it's
 * running, only to stop *waiting* on it. A real fix is isolating plugin
 * execution in its own process/worker, which is a bigger architectural step;
 * until then, racing a timeout at least keeps one hung plugin from stalling
 * every request or the whole server startup indefinitely. The original
 * promise is left to settle in the background - this bounds the wait, not
 * the work.
 * Default of 10s mirrors the existing script-connector timeout (see
 * scriptConnectorRegistry.ts), which is the only other place in this
 * codebase that already had to solve the same problem for plugin code. */
const DEFAULT_PLUGIN_TIMEOUT_MS = 10_000;

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, describe: () => string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${describe()} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

const MAX_ACTION_TIMEOUT_MS = 120_000;
const STORAGE_KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function storageFor(pluginId: string, storageFn?: (pluginId: string) => PluginStorage): PluginStorage {
  const memory = new Map<string, JsonValue>();
  const backing = storageFn?.(pluginId);
  const check = (key: string) => { if (!STORAGE_KEY.test(key)) throw new Error(`Plugin storage key "${key}" must be a short lowercase name`); };
  return {
    read: async (key) => { check(key); return backing ? backing.read(key) : structuredClone(memory.get(key)); },
    write: async (key, value) => { check(key); if (backing) await backing.write(key, value); else memory.set(key, structuredClone(value)); },
  };
}

export class PluginRegistry {
  private readonly plugins = new Map<string, FormBuilderPlugin>();
  private readonly contributions = new Map<string, RegisteredContribution>();
  private readonly hooks = new Map<PluginHookName, Array<{ pluginId: string; handler: PluginHook }>>();
  private readonly actions = new Map<string, { pluginId: string; handler: PluginAction; timeoutMs?: number }>();
  private readonly dataProviders = new Map<string, { pluginId: string; provider: FormDataProvider }>();
  private readonly terminologyProviders = new Map<string, { pluginId: string; provider: TerminologyProvider }>();
  private readonly terminologySources = new Map<string, { pluginId: string; source: TerminologySource }>();
  private readonly connectionAuthProviders = new Map<string, { pluginId: string; provider: ConnectionAuthProvider }>();
  private readonly guestAccessProviders = new Map<string, { pluginId: string; provider: GuestAccessProvider }>();
  private readonly loginProviders = new Map<string, { pluginId: string; provider: LoginProvider }>();

  public constructor(
    private readonly logger: PluginLogger = console,
    private readonly pluginTimeoutMs: number = DEFAULT_PLUGIN_TIMEOUT_MS,
    /** Reads one plugin's own persisted settings by id - backs
     * `PluginActivationContext.getSettings()`. Optional so a host that has
     * no persisted-settings concept at all (e.g. a test harness) can still
     * construct a registry; `getSettings()` then just returns `{}`. */
    private readonly getPluginSettingsFn?: (pluginId: string) => Record<string, unknown>,
    /** Backs `PluginActivationContext.storage`; without it each plugin keeps its documents in memory. */
    private readonly storageFn?: (pluginId: string) => PluginStorage,
    /** Backs `context.patients` and `context.records`; the registry checks the permission before every call. */
    private readonly servicesFn?: (pluginId: string) => PluginHostServices,
  ) {}

  public async register(plugin: FormBuilderPlugin): Promise<void> {
    validateManifest(plugin?.manifest);
    if (typeof plugin.activate !== 'function') throw new Error(`Plugin ${plugin.manifest.id} must export activate()`);
    if (this.plugins.has(plugin.manifest.id)) throw new Error(`Plugin ${plugin.manifest.id} is already registered`);

    const pendingContributions: PluginContribution[] = [];
    const pendingHooks: Array<{ name: PluginHookName; handler: PluginHook }> = [];
    const pendingActions: Array<{ actionId: string; handler: PluginAction; timeoutMs?: number }> = [];
    const pendingDataProviders: FormDataProvider[] = [];
    const pendingTerminologyProviders: TerminologyProvider[] = [];
    const pendingTerminologySources: TerminologySource[] = [];
    const pendingConnectionAuthProviders: ConnectionAuthProvider[] = [];
    const pendingGuestAccessProviders: GuestAccessProvider[] = [];
    const pendingLoginProviders: LoginProvider[] = [];
    const services = this.servicesFn?.(plugin.manifest.id) || {};
    const allowed = <T>(permission: PluginPermission, service: T | undefined): T => {
      if (!(plugin.manifest.permissions || []).includes(permission)) throw new Error(`Plugin ${plugin.manifest.id} requires permission ${permission}`);
      if (!service) throw new Error('This host does not offer that service');
      return service;
    };
    const context: PluginActivationContext = {
      manifest: plugin.manifest,
      host: PLUGIN_HOST_INFO,
      logger: this.loggerFor(plugin.manifest.id),
      permissions: Object.freeze([...(plugin.manifest.permissions || [])]),
      hasPermission: (permission) => (plugin.manifest.permissions || []).includes(permission),
      requirePermission: (permission) => {
        if (!(plugin.manifest.permissions || []).includes(permission)) throw new Error(`Plugin ${plugin.manifest.id} requires permission ${permission}`);
      },
      getSettings: () => (this.getPluginSettingsFn ? this.getPluginSettingsFn(plugin.manifest.id) : {}),
      storage: storageFor(plugin.manifest.id, this.storageFn),
      patients: {
        find: async (...args) => allowed('patient:read', services.patients).find(...args),
        save: async (...args) => allowed('patient:write', services.patients).save(...args),
      },
      records: {
        forms: async () => allowed('records:read', services.records).forms(),
        definition: async (...args) => allowed('records:read', services.records).definition(...args),
        list: async (...args) => allowed('records:read', services.records).list(...args),
      },
      registerContribution: (contribution) => {
        validateContribution(contribution);
        if (!plugin.manifest.extensionPoints.includes(contribution.extensionPoint)) {
          throw new Error(`Plugin ${plugin.manifest.id} has not declared ${contribution.extensionPoint}`);
        }
        if (contribution.extensionPoint === 'scripting') {
          if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(contribution.operationId)) {
            throw new Error('Scripting operation id must be a lowercase namespace identifier');
          }
          for (const permission of contribution.permissions || []) {
            if (!(plugin.manifest.permissions || []).includes(permission)) {
              throw new Error(`Plugin ${plugin.manifest.id} scripting operation requires undeclared permission ${permission}`);
            }
          }
        }
        pendingContributions.push(contribution);
      },
      registerFieldType: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'field' }),
      registerSettingsPanel: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'settings' }),
      registerFormAction: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'form' }),
      registerRenderer: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'renderer' }),
      registerDesignerPanel: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'designer' }),
      registerRuntimeAction: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'runtime' }),
      registerScriptingOperation: (contribution, handler) => {
        if (typeof handler !== 'function') throw new Error(`Scripting operation ${contribution.operationId} must have a handler`);
        const actionId = `scripting.${contribution.operationId}`;
        context.registerContribution({ ...contribution, actionId, extensionPoint: 'scripting' });
        pendingActions.push({ actionId, handler });
      },
      registerDataProvider: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'dataProvider' }),
      registerFormDataProvider: (provider) => {
        if (!provider || typeof provider.id !== 'string' || !provider.id) throw new Error(`Plugin ${plugin.manifest.id} registered a data provider with no id`);
        if (typeof provider.load !== 'function' || typeof provider.submit !== 'function') {
          throw new Error(`Plugin ${plugin.manifest.id} data provider ${provider.id} must implement load() and submit()`);
        }
        if (this.dataProviders.has(provider.id)) throw new Error(`Data provider ${provider.id} is already registered`);
        if (pendingDataProviders.some((existing) => existing.id === provider.id)) throw new Error(`Data provider ${provider.id} is already registered`);
        // Derive the metadata contribution from the provider itself - a
        // plugin author never has to declare id/displayName/capabilities
        // twice. `draft` has no DataProviderContribution equivalent (that
        // capability list predates it); load/submit are the only ones any
        // host-side listing currently needs to show.
        context.registerContribution({
          extensionPoint: 'dataProvider',
          key: provider.id,
          providerId: provider.id,
          label: provider.displayName,
          capabilities: provider.capabilities.filter((capability): capability is 'load' | 'submit' => capability === 'load' || capability === 'submit'),
        });
        pendingDataProviders.push(provider);
      },
      registerTerminologyProvider: (provider) => {
        if (!provider || typeof provider.id !== 'string' || !provider.id) throw new Error(`Plugin ${plugin.manifest.id} registered a terminology provider with no id`);
        if (typeof provider.search !== 'function' || typeof provider.lookup !== 'function' || typeof provider.validate !== 'function') {
          throw new Error(`Plugin ${plugin.manifest.id} terminology provider ${provider.id} must implement search(), lookup() and validate()`);
        }
        if (this.terminologyProviders.has(provider.id)) throw new Error(`Terminology provider ${provider.id} is already registered`);
        if (pendingTerminologyProviders.some((existing) => existing.id === provider.id)) throw new Error(`Terminology provider ${provider.id} is already registered`);
        // Same derive-the-metadata-from-the-provider pattern as
        // registerFormDataProvider just above - a plugin author never
        // declares id/displayName/capabilities twice.
        context.registerContribution({
          extensionPoint: 'terminology',
          key: provider.id,
          providerId: provider.id,
          label: provider.displayName,
          capabilities: provider.capabilities,
        });
        pendingTerminologyProviders.push(provider);
      },
      registerTerminologySource: (source) => {
        if (!source || typeof source.id !== 'string' || !source.id) throw new Error(`Plugin ${plugin.manifest.id} registered a terminology source with no id`);
        if (typeof source.listVersions !== 'function' || typeof source.download !== 'function' || typeof source.read !== 'function') {
          throw new Error(`Plugin ${plugin.manifest.id} terminology source ${source.id} must implement listVersions(), download() and read()`);
        }
        if (this.terminologySources.has(source.id) || pendingTerminologySources.some((existing) => existing.id === source.id)) throw new Error(`Terminology source ${source.id} is already registered`);
        context.registerContribution({ extensionPoint: 'terminology', key: `source.${source.id}`, sourceId: source.id, label: source.label });
        pendingTerminologySources.push(source);
      },
      registerWidgetPackage: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'widget' }),
      registerConnectionAuthProvider: (provider) => {
        if (!provider || typeof provider.id !== 'string' || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(provider.id)) throw new Error(`Plugin ${plugin.manifest.id} registered a connection provider without a valid id`);
        if (provider.id === 'none' || provider.id === 'basic') throw new Error(`Connection provider ${provider.id} is built in`);
        if (typeof provider.createRequestConfig !== 'function') throw new Error(`Plugin ${plugin.manifest.id} connection provider ${provider.id} must implement createRequestConfig()`);
        if (this.connectionAuthProviders.has(provider.id) || pendingConnectionAuthProviders.some((existing) => existing.id === provider.id)) throw new Error(`Connection provider ${provider.id} is already registered`);
        const capabilities: ('login' | 'fhirPatient')[] = [];
        if (typeof provider.authenticateLogin === 'function') capabilities.push('login');
        if (typeof provider.createFhirPatient === 'function') capabilities.push('fhirPatient');
        context.registerContribution({ extensionPoint: 'connection', key: provider.id, providerId: provider.id, label: provider.displayName, capabilities });
        pendingConnectionAuthProviders.push(provider);
      },
      registerGuestAccessProvider: (provider) => {
        if (!provider || typeof provider.id !== 'string' || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(provider.id)) throw new Error(`Plugin ${plugin.manifest.id} registered a guest access provider without a valid id`);
        if (typeof provider.resolve !== 'function' || typeof provider.complete !== 'function') throw new Error(`Guest access provider ${provider.id} must implement resolve() and complete()`);
        if (this.guestAccessProviders.has(provider.id) || pendingGuestAccessProviders.some((existing) => existing.id === provider.id)) throw new Error(`Guest access provider ${provider.id} is already registered`);
        context.registerContribution({ extensionPoint: 'guestAccess', key: provider.id, providerId: provider.id, label: provider.displayName });
        pendingGuestAccessProviders.push(provider);
      },
      registerLoginProvider: (provider) => {
        if (!provider || typeof provider.id !== 'string' || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(provider.id)) throw new Error(`Plugin ${plugin.manifest.id} registered a login provider without a valid id`);
        if (['config', 'begin', 'complete'].some((name) => typeof provider[name as 'config'] !== 'function')) throw new Error(`Login provider ${provider.id} must implement config(), begin() and complete()`);
        if (this.loginProviders.has(provider.id) || pendingLoginProviders.some((existing) => existing.id === provider.id)) throw new Error(`Login provider ${provider.id} is already registered`);
        context.registerContribution({ extensionPoint: 'login', key: provider.id, providerId: provider.id, label: provider.displayName });
        pendingLoginProviders.push(provider);
      },
      registerWorkflow: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'workflow' }),
      registerUIExtension: (contribution) => context.registerContribution({ ...contribution, extensionPoint: 'ui' }),
      registerView: (view) => {
        if (!view || !['plugin', 'session'].includes(view.slot)) throw new Error(`Plugin ${plugin.manifest.id} registered a view for an unknown place`);
        if (!view.label?.trim() || typeof view.render !== 'function') throw new Error(`Plugin view ${view.viewId} needs a label and render()`);
        const actions = Object.entries(view.actions || {}).map(([actionId, entry]) => (typeof entry === 'function' ? { actionId, run: entry, readsOnly: false, timeoutMs: undefined } : { actionId, run: entry.run, readsOnly: entry.readsOnly === true, timeoutMs: entry.timeoutMs }));
        context.registerContribution({
          extensionPoint: 'ui', key: view.key, slot: view.slot, label: view.label, actionId: view.viewId,
          actions: actions.map(({ actionId, readsOnly }) => ({ actionId, readsOnly })),
        });
        context.registerAction(view.viewId, async (action) => ({ view: await view.render(action) }), { timeoutMs: view.timeoutMs });
        for (const { actionId, run, timeoutMs } of actions) context.registerAction(actionId, run, { timeoutMs });
      },
      registerHook: (name, handler) => {
        if (!hookNameSet.has(name)) throw new Error(`Unsupported plugin hook: ${name}`);
        if (!plugin.manifest.extensionPoints.includes('lifecycle')) {
          throw new Error(`Plugin ${plugin.manifest.id} has not declared lifecycle`);
        }
        if (typeof handler !== 'function') throw new Error(`Plugin hook ${name} must be a function`);
        pendingHooks.push({ name, handler });
      },
      registerAction: (actionId, handler, options) => {
        if (!actionId || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(actionId)) throw new Error('Plugin action id must be a lowercase namespace identifier');
        if (typeof handler !== 'function') throw new Error(`Plugin action ${actionId} must be a function`);
        pendingActions.push({ actionId, handler, ...(options?.timeoutMs ? { timeoutMs: Math.min(options.timeoutMs, MAX_ACTION_TIMEOUT_MS) } : {}) });
      },
    };

    await withTimeout(
      Promise.resolve(plugin.activate(context)),
      this.pluginTimeoutMs,
      () => `Plugin ${plugin.manifest.id} activate()`,
    );
    const pendingKeys = new Set<string>();
    for (const contribution of pendingContributions) {
      const key = `${contribution.extensionPoint}:${contribution.key}`;
      if (pendingKeys.has(key)) throw new Error(`Plugin contribution ${key} is already registered`);
      if (this.contributions.has(key)) throw new Error(`Plugin contribution ${key} is already registered`);
      pendingKeys.add(key);
    }
    const pendingActionIds = new Set<string>();
    for (const action of pendingActions) {
      if (pendingActionIds.has(action.actionId) || this.actions.has(`${plugin.manifest.id}:${action.actionId}`)) throw new Error(`Plugin action ${action.actionId} is already registered`);
      pendingActionIds.add(action.actionId);
    }
    for (const contribution of pendingContributions) {
      const key = `${contribution.extensionPoint}:${contribution.key}`;
      this.contributions.set(key, { ...contribution, pluginId: plugin.manifest.id });
    }
    this.plugins.set(plugin.manifest.id, plugin);
    for (const hook of pendingHooks) {
      const handlers = this.hooks.get(hook.name) || [];
      handlers.push({ pluginId: plugin.manifest.id, handler: hook.handler });
      this.hooks.set(hook.name, handlers);
    }
    for (const action of pendingActions) {
      this.actions.set(`${plugin.manifest.id}:${action.actionId}`, { pluginId: plugin.manifest.id, handler: action.handler, ...(action.timeoutMs ? { timeoutMs: action.timeoutMs } : {}) });
    }
    for (const provider of pendingLoginProviders) this.loginProviders.set(provider.id, { pluginId: plugin.manifest.id, provider });
    for (const provider of pendingDataProviders) {
      this.dataProviders.set(provider.id, { pluginId: plugin.manifest.id, provider });
    }
    for (const provider of pendingTerminologyProviders) {
      this.terminologyProviders.set(provider.id, { pluginId: plugin.manifest.id, provider });
    }
    for (const source of pendingTerminologySources) this.terminologySources.set(source.id, { pluginId: plugin.manifest.id, source });
    for (const provider of pendingConnectionAuthProviders) this.connectionAuthProviders.set(provider.id, { pluginId: plugin.manifest.id, provider });
    for (const provider of pendingGuestAccessProviders) this.guestAccessProviders.set(provider.id, { pluginId: plugin.manifest.id, provider });
  }

  public getDataProvider(id: string): FormDataProvider | undefined {
    return this.dataProviders.get(id)?.provider;
  }

  public listDataProviders(): FormDataProvider[] {
    return Array.from(this.dataProviders.values(), (entry) => entry.provider);
  }

  public getConnectionAuthProvider(id: string): ConnectionAuthProvider | undefined {
    return this.connectionAuthProviders.get(id)?.provider;
  }

  public listGuestAccessProviders(): GuestAccessProvider[] {
    return Array.from(this.guestAccessProviders.values(), (entry) => entry.provider);
  }

  public listLoginProviders(): LoginProvider[] {
    return Array.from(this.loginProviders.values(), (entry) => entry.provider);
  }

  public listConnectionAuthProviders(): ConnectionAuthProvider[] {
    return Array.from(this.connectionAuthProviders.values(), (entry) => entry.provider);
  }

  public getTerminologyProvider(id: string): TerminologyProvider | undefined {
    return this.terminologyProviders.get(id)?.provider;
  }

  public listTerminologyProviders(): TerminologyProvider[] {
    return Array.from(this.terminologyProviders.values(), (entry) => entry.provider);
  }

  public getTerminologySource(id: string): TerminologySource | undefined {
    return this.terminologySources.get(id)?.source;
  }

  public listTerminologySources(): TerminologySource[] {
    return Array.from(this.terminologySources.values(), (entry) => entry.source);
  }

  private async deactivate(plugin: FormBuilderPlugin): Promise<void> {
    try {
      // Never within the caller's own step, whatever the plugin does first.
      await Promise.resolve();
      await plugin.deactivate?.();
    } catch (error) {
      this.logger.warn('Plugin deactivate failed', { pluginId: plugin.manifest.id, error: error instanceof Error ? error.message : String(error), cause: error });
    }
  }

  /** For the end of the process: resolves once every plugin has stopped what it runs. One that fails does not hold up the others. */
  public async deactivateAll(): Promise<void> {
    await Promise.all(Array.from(this.plugins.values(), (plugin) => this.deactivate(plugin)));
  }

  public unregister(pluginId: string): boolean {
    const plugin = this.plugins.get(pluginId);
    if (!this.plugins.delete(pluginId)) return false;
    if (plugin) void this.deactivate(plugin);
    for (const [id, entry] of this.dataProviders.entries()) {
      if (entry.pluginId === pluginId) this.dataProviders.delete(id);
    }
    for (const [id, entry] of this.terminologyProviders.entries()) {
      if (entry.pluginId === pluginId) this.terminologyProviders.delete(id);
    }
    for (const [id, entry] of this.terminologySources.entries()) {
      if (entry.pluginId === pluginId) this.terminologySources.delete(id);
    }
    for (const [id, entry] of this.connectionAuthProviders.entries()) {
      if (entry.pluginId === pluginId) this.connectionAuthProviders.delete(id);
    }
    for (const [id, entry] of this.guestAccessProviders.entries()) {
      if (entry.pluginId === pluginId) this.guestAccessProviders.delete(id);
    }
    for (const [id, entry] of this.loginProviders.entries()) {
      if (entry.pluginId === pluginId) this.loginProviders.delete(id);
    }
    for (const [key, contribution] of this.contributions.entries()) {
      if (contribution.pluginId === pluginId) this.contributions.delete(key);
    }
    for (const [name, handlers] of this.hooks.entries()) {
      const remaining = handlers.filter((handler) => handler.pluginId !== pluginId);
      if (remaining.length === 0) this.hooks.delete(name);
      else this.hooks.set(name, remaining);
    }
    for (const [key, action] of this.actions.entries()) {
      if (action.pluginId === pluginId) this.actions.delete(key);
    }
    return true;
  }

  public getManifests(): PluginManifest[] {
    return Array.from(this.plugins.values(), (plugin) => ({ ...plugin.manifest }));
  }

  public getContributions(): RegisteredContribution[] {
    return Array.from(this.contributions.values(), (contribution) => ({ ...contribution }));
  }

  public snapshot(): PluginSnapshot {
    return { apiVersion: PLUGIN_API_VERSION, host: PLUGIN_HOST_INFO, plugins: this.getManifests(), contributions: this.getContributions() };
  }

  /**
   * What a plugin writes itself is named after it. Its text goes into the
   * details, so a host can tell it from the registry's own fixed messages and
   * keep it out of a log that must not hold clinical content.
   */
  private loggerFor(pluginId: string): PluginLogger {
    const details = (text: string, more?: Record<string, unknown>) => ({ ...more, pluginId, text });
    return {
      debug: (message, more) => this.logger.debug('Plugin message', details(message, more)),
      info: (message, more) => this.logger.info('Plugin message', details(message, more)),
      warn: (message, more) => this.logger.warn('Plugin message', details(message, more)),
      error: (message, more) => this.logger.error('Plugin message', details(message, more)),
    };
  }

  public async runHook(name: PluginHookName, context: PluginHookContext): Promise<PluginHookResult> {
    let data = context.data;
    const errors: PluginValidationError[] = [];
    const notices: PluginNotice[] = [];
    let stop = false;
    let stopMessage: string | undefined;
    for (const registered of this.hooks.get(name) || []) {
      try {
        const result = await withTimeout(
          Promise.resolve(registered.handler({ ...context, data })),
          this.pluginTimeoutMs,
          () => `Plugin ${registered.pluginId} hook ${name}`,
        );
        if (result?.data) data = result.data;
        if (result?.errors) errors.push(...result.errors);
        if (result?.errors) notices.push(...result.errors.map((error) => ({ severity: 'error' as const, path: error.path, message: error.message })));
        if (result?.warnings) notices.push(...result.warnings);
        if (result?.notices) notices.push(...result.notices);
        if (result?.stop) {
          stop = true;
          stopMessage = result.stopMessage;
          break;
        }
      } catch (error) {
        this.logger.error('Plugin lifecycle hook failed', { pluginId: registered.pluginId, hook: name, error: error instanceof Error ? error.message : String(error), cause: error });
        const message = `Plugin ${registered.pluginId} failed during ${name}`;
        errors.push({ path: `plugin:${registered.pluginId}`, message });
        notices.push({ severity: 'error', path: `plugin:${registered.pluginId}`, message });
      }
    }
    return { data, errors, notices, stop, ...(stopMessage ? { stopMessage } : {}) };
  }
  public async runAction(pluginId: string, actionId: string, context: PluginActionContext): Promise<PluginActionResult> {
    const action = this.actions.get(`${pluginId}:${actionId}`);
    if (!action) throw new Error(`Plugin action ${pluginId}:${actionId} is not registered`);
    try {
      return (await withTimeout(
        Promise.resolve(action.handler(context)),
        action.timeoutMs || this.pluginTimeoutMs,
        () => `Plugin ${pluginId} action ${actionId}`,
      )) || {};
    } catch (error) {
      this.logger.error('Plugin action failed', { pluginId, actionId, error: error instanceof Error ? error.message : String(error), cause: error });
      return { errors: [{ path: `plugin:${pluginId}`, message: `Plugin ${pluginId} failed during action ${actionId}` }] };
    }
  }
}
