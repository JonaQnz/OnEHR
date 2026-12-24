import fs from 'fs';
import path from 'path';

/** `disabled-development-only` is intentionally explicit and is rejected in production. */
export type UserAuthMode = 'local' | 'hip' | 'disabled-development-only';
export type EhrbaseAuthPluginId = 'none' | 'basic' | 'hip-keycloak';

/** A separately selectable openEHR endpoint. Secrets are persisted server-side
 * and are masked before this model is returned through the settings API. */
export interface EhrbaseConnection {
    id: string;
    name: string;
    url: string;
    authPlugin: EhrbaseAuthPluginId;
    username?: string;
    password?: string;
    keycloakBaseUrl?: string;
    keycloakRealm?: string;
    keycloakClientId?: string;
    keycloakGrantType?: string;
    subjectNamespace?: string;
    defaultEhrId?: string;
    // FHIR CDR sibling connector (same tenant/token as EHRbase above, a
    // separate base URL) - openEHR has no Composition-level "Encounter"
    // concept for administrative visit data, and this connection's own
    // Patient-creation identity (Patient -> EHR id) also lives here rather
    // than EHRbase's plain /ehr endpoint when a HIP connection is active.
    // See ehrbaseConnectionPlugins.ts's createFhirPatient/buildIsikPatientResource.
    fhirBaseUrl?: string;
    /** e.g. "https://gematik.de/fhir/isik/StructureDefinition/ISiKPatient" - written into Patient.meta.profile. */
    fhirPatientProfile?: string;
    /** Maps this FHIR Patient builder's own field keys (firstName, lastName,
     * gender, birthDate, street, houseNumber, city, postalCode, country,
     * insuranceNumber, insuranceType) to the *Person Form's* own field
     * names (fhirPatientFormId) - so patient creation is driven by
     * whatever that Form Section actually asks for, not a hardcoded shape. */
    fhirPatientMapping?: Record<string, string>;
    /** parent_id of the Person Form Section whose submitted values feed buildIsikPatientResource. */
    fhirPatientFormId?: string;
}

export interface HubSettings { sources: { name: string; url: string }[]; submissionRepository: string }

export interface AppConfig {
    ehrbaseUrl?: string;
    ehrbaseUser?: string;
    ehrbasePass?: string;
    ehrbaseSubjectNamespace?: string;
    ehrbaseConnections?: EhrbaseConnection[];
    activeEhrbaseConnectionId?: string;
    authMode?: 'basic' | 'keycloak';
    keycloakApi?: string;
    keycloakTenantName?: string;
    keycloakClientId?: string;
    pluginSettings?: Record<string, Record<string, unknown>>;
    keycloakGrantType?: string;
    mappingServiceApi?: string;
    pluginPackages?: string[];
    userAuthMode?: UserAuthMode;
    sessionLifetimeMinutes?: number;
    bootstrapAdminUsername?: string;
    bootstrapAdminPassword?: string;
    bootstrapAdminDisplayName?: string;
    bootstrapAdminEmail?: string;
    /** Emails/subjects that are always granted ADMIN on HIP / Keycloak login,
     * regardless of what the Keycloak token's own role claims say. Forms has
     * no way to define "Forms admin" inside EHRbase/Keycloak, so this is the
     * explicit override for that gap. Comma-separated, case-insensitive. */
    hipAdminIdentities?: string[];
    localUsername?: string;
    localPassword?: string;
    defaultEhrId?: string;
    sessionCookieSecure?: boolean;
    patientSyncIntervalSeconds?: number;
    hub?: HubSettings | null;
    /** Plugins have a repository of their own, apart from the forms. Empty: local only. */
    pluginHub?: HubSettings;
    patientRegistryAql?: string;
    patientRegistryPersonTemplateId?: string;
    scriptAiBaseUrl?: string;
    scriptAiApiKey?: string;
    scriptAiModel?: string;
    /** Whether a Composition's grouped save must land as one real openEHR
     * CONTRIBUTION, or may fall back to a best-effort sequential per-form
     * save when the active provider doesn't support Contribution. This is
     * the org-wide default; an individual Composition's own
     * `requireAtomicCommit` setting (in its canonical_json extension)
     * overrides it. Defaults to `true` (never silently non-atomic) -
     * matches the behavior every Composition already had before this
     * setting existed. */
    requireAtomicCommitByDefault?: boolean;
    /** Org-wide fallback for a form's own `settings.runtime.autosaveEnabled`/
     * `autosaveDebounceMs` - see LiveForm.tsx's debounced draft autosave.
     * Defaults preserve the behavior every form already had before these
     * settings existed (autosave on, 2500ms after the last edit). */
    autosaveEnabledByDefault?: boolean;
    autosaveDebounceMsDefault?: number;
    /** Form line id (parent_id, falls back to id) of the Composition shown as the Klinisches-Cockpit tab in PatientDetail. Empty = legacy name match "Klinisches Cockpit" (transition for existing installations). */
    patientCockpitFormParentId?: string;
    /** Org-wide fallback for a form's own
     * `settings.runtime.pushDraftsToProvider` - see
     * formSessionService.ts's autosaveFormSessionDraft. Defaults to `true`
     * (never silently local-only) - matches the behavior every form already
     * had before this setting existed: every draft save, debounced or
     * manual, pushes a real provider draft composition. */
    pushDraftsToProviderByDefault?: boolean;
    /** Org-wide fallback for a form's own `storageStrategy`
     * (OPEN_EHR_FORM_EXTENSION, read via `getOpenEhrFormOptions` - see
     * resolveSessionAlwaysNew below). Defaults to `'reuse'` - matches the
     * behavior every form/Composition already had before this setting
     * existed: edit/prefill-mode sessions resume this user's own still-open
     * session for the same form+patient instead of starting a second one. */
    sessionReuseDefault?: 'reuse' | 'always-new';
}

/**
 * Whether a session launch should skip reuse and always start fresh - the
 * form/Composition's own `storageStrategy` (OPEN_EHR_FORM_EXTENSION) wins;
 * unset defers to the connection-wide `sessionReuseDefault` (itself
 * defaulting to `'reuse'` - never silently always-new unless a form/
 * Composition, or the org-wide default, explicitly opts into it). Shared by
 * formSessionService.ts's createFormSession and
 * compositionSessionService.ts's startCompositionSession so there's exactly
 * one place this default resolves, not two independently-hardcoded copies.
 *
 * Takes the resolved global default as a parameter rather than calling
 * getConfig() itself - both callers already import getConfig from this
 * module and can pass getConfig().sessionReuseDefault through, which keeps
 * that call on the normal cross-module (and so mockable-in-tests) path
 * instead of a same-module local binding that test mocking of the exported
 * getConfig couldn't intercept.
 */
export function resolveSessionAlwaysNew(perFormStorageStrategy: 'always_new' | 'update_latest' | undefined, sessionReuseDefault: AppConfig['sessionReuseDefault']): boolean {
    if (perFormStorageStrategy !== undefined) return perFormStorageStrategy === 'always_new';
    return sessionReuseDefault === 'always-new';
}

/** Comma-separated env value -> lowercase, trimmed, de-blanked list. Shared
 * shape for every "list of admin identities" env var (currently just
 * FORMS_HIP_ADMIN_EMAILS); pure so it's unit-testable on its own. */
export function parseAdminAllowlist(value: string | undefined): string[] {
  return (value || '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

function getCandidateConfigFiles(): string[] {
  const candidates: string[] = [];
  if (process.env.DATA_DIR) {
    candidates.push(path.join(process.env.DATA_DIR, 'config.json'));
  }
  candidates.push(path.resolve(__dirname, '..', '..', '..', 'data', 'config.json'));
  candidates.push(path.resolve(__dirname, '..', '..', 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), '..', 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), '.data', 'config.json'));
  return Array.from(new Set(candidates));
}

function getSaveConfigFile(): string {
  const candidates = getCandidateConfigFiles();
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  return candidates[0];
}

let persistedConfig: AppConfig = {};

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizeConnection(value: unknown): EhrbaseConnection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const id = stringValue(raw.id);
  const url = stringValue(raw.url);
  if (!id || !url) return undefined;
  const plugin = raw.authPlugin === 'basic' || raw.authPlugin === 'hip-keycloak' || raw.authPlugin === 'none'
    ? raw.authPlugin : 'none';
  return {
    id,
    name: stringValue(raw.name) || id,
    url,
    authPlugin: plugin,
    ...(stringValue(raw.username) ? { username: stringValue(raw.username) } : {}),
    ...(stringValue(raw.password) ? { password: stringValue(raw.password) } : {}),
    ...(stringValue(raw.keycloakBaseUrl) ? { keycloakBaseUrl: stringValue(raw.keycloakBaseUrl) } : {}),
    ...(stringValue(raw.keycloakRealm) ? { keycloakRealm: stringValue(raw.keycloakRealm) } : {}),
    ...(stringValue(raw.keycloakClientId) ? { keycloakClientId: stringValue(raw.keycloakClientId) } : {}),
    ...(stringValue(raw.keycloakGrantType) ? { keycloakGrantType: stringValue(raw.keycloakGrantType) } : {}),
    ...(stringValue(raw.subjectNamespace) ? { subjectNamespace: stringValue(raw.subjectNamespace) } : {}),
    ...(stringValue(raw.defaultEhrId) ? { defaultEhrId: stringValue(raw.defaultEhrId) } : {}),
    ...(stringValue(raw.fhirBaseUrl) ? { fhirBaseUrl: stringValue(raw.fhirBaseUrl) } : {}),
    ...(stringValue(raw.fhirPatientProfile) ? { fhirPatientProfile: stringValue(raw.fhirPatientProfile) } : {}),
    ...(raw.fhirPatientMapping && typeof raw.fhirPatientMapping === 'object' && !Array.isArray(raw.fhirPatientMapping)
      ? { fhirPatientMapping: Object.fromEntries(Object.entries(raw.fhirPatientMapping as Record<string, unknown>).flatMap(([k, v]) => (stringValue(v) ? [[k, stringValue(v)!]] : []))) }
      : {}),
    ...(stringValue(raw.fhirPatientFormId) ? { fhirPatientFormId: stringValue(raw.fhirPatientFormId) } : {}),
  };
}

function legacyConnection(): EhrbaseConnection {
  const url = persistedConfig.ehrbaseUrl || process.env.EHRBASE_URL || 'http://localhost:8080/ehrbase/rest/openehr/v1';
  const authPlugin: EhrbaseAuthPluginId = (persistedConfig.authMode || process.env.AUTH_MODE) === 'keycloak'
    ? 'hip-keycloak'
    : (persistedConfig.ehrbasePass || process.env.EHRBASE_PASS ? 'basic' : 'none');
  return {
    id: 'legacy-current',
    name: 'Aktuelles System',
    url,
    authPlugin,
    username: persistedConfig.ehrbaseUser || process.env.EHRBASE_USER,
    password: persistedConfig.ehrbasePass || process.env.EHRBASE_PASS,
    keycloakBaseUrl: persistedConfig.keycloakApi || process.env.KEYCLOAK_API,
    keycloakRealm: persistedConfig.keycloakTenantName || process.env.KEYCLOAK_TENANT_NAME,
    keycloakClientId: persistedConfig.keycloakClientId || process.env.KEYCLOAK_CLIENT_ID,
    keycloakGrantType: persistedConfig.keycloakGrantType || process.env.KEYCLOAK_GRANT_TYPE || 'password',
    subjectNamespace: persistedConfig.ehrbaseSubjectNamespace || process.env.EHRBASE_SUBJECT_NAMESPACE || 'default',
    defaultEhrId: persistedConfig.defaultEhrId || process.env.DEFAULT_EHR_ID || process.env.EHRBASE_DEFAULT_EHR_ID,
  };
}

function bundledTestConnection(): EhrbaseConnection | undefined {
  // TEST-only compose EHRbase, injected at runtime and never persisted.
  if (process.env.APP_ENV !== 'test') return undefined;
  const testUrl = process.env.ONEHR_TEST_EHRBASE_URL?.trim().replace(/\/$/, '');
  if (!testUrl) return undefined;
  return {
    id: 'test-ehrbase',
    name: 'TEST-EHRbase (Compose)',
    url: `${testUrl}/ehrbase/rest/openehr/v1`,
    authPlugin: 'none',
    subjectNamespace: 'default',
  };
}

/** Returns saved connections, while presenting a legacy installation as one
 * HIP/Basic/no-auth connection until it is first saved from the new settings UI. */
export function getEhrbaseConnections(): EhrbaseConnection[] {
  const saved = Array.isArray(persistedConfig.ehrbaseConnections)
    ? persistedConfig.ehrbaseConnections.map(normalizeConnection).filter((value): value is EhrbaseConnection => Boolean(value))
    : [];
  const configured = [...(saved.length ? saved : [legacyConnection()])];
  // Debug EHRbase is injected only while the explicit development profile is
  // active. It is never written into the operator-managed config file.
  const debugUrl = process.env.DEBUG_EHRBASE_URL?.trim().replace(/\/$/, '');
  if (debugUrl && !configured.some((connection) => connection.id === 'debug-ehrbase')) {
    configured.push({ id: 'debug-ehrbase', name: 'Lokale Debug-EHRbase', url: `${debugUrl}/ehrbase/rest/openehr/v1`, authPlugin: 'none', subjectNamespace: 'debug' });
  }
  const testConnection = bundledTestConnection();
  if (testConnection && !configured.some((connection) => connection.id === 'test-ehrbase')) {
    configured.push(testConnection);
  }
  return configured;
}

export function getActiveEhrbaseConnection(): EhrbaseConnection {
  const connections = getEhrbaseConnections();
  if (process.env.DEBUG_EHRBASE_ACTIVE === 'true') {
    const debug = connections.find((connection) => connection.id === 'debug-ehrbase');
    if (debug) return debug;
  }
  const testConnection = connections.find((connection) => connection.id === 'test-ehrbase');
  if (testConnection) return testConnection;
  return connections.find((connection) => connection.id === persistedConfig.activeEhrbaseConnectionId) || connections[0];
}

function mergeMaskedConnections(updates: unknown): EhrbaseConnection[] | undefined {
  if (!Array.isArray(updates)) return undefined;
  // The injected debug and TEST connections are runtime-only and must never
  // consume one of the two persisted operator connection slots.
  const persistedUpdates = updates.filter((entry) => {
    const id = (entry as Record<string, unknown>)?.id;
    return id !== 'debug-ehrbase' && id !== 'test-ehrbase';
  });
  if (persistedUpdates.length === 0 || persistedUpdates.length > 2) throw new Error('Configure one or two EHRbase connections');
  const existing = new Map(getEhrbaseConnections().map((connection) => [connection.id, connection]));
  const ids = new Set<string>();
  return persistedUpdates.map((entry) => {
    const normalized = normalizeConnection(entry);
    if (!normalized) throw new Error('Every EHRbase connection requires an id and URL');
    if (ids.has(normalized.id)) throw new Error('EHRbase connection IDs must be unique');
    ids.add(normalized.id);
    const raw = entry as Record<string, unknown>;
    const previous = existing.get(normalized.id);
    if (raw.password === '***' && previous?.password) normalized.password = previous.password;
    return normalized;
  });
}

function safeConnection(connection: EhrbaseConnection): EhrbaseConnection {
  return { ...connection, password: connection.password ? '***' : '' };
}

export function initConfig() {
  const candidates = getCandidateConfigFiles();
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
        persistedConfig = { ...persistedConfig, ...loaded };
        console.log("Loaded AppConfig overrides from file");
      } catch (e) {
        console.error("Failed to parse config file");
      }
    }
  }
}

export function getConfig(): AppConfig {
    const resolve = (persisted: string | undefined, env: string | undefined, fallback?: string) => {
        if (persisted !== undefined && persisted.trim() !== '') return persisted;
        if (env !== undefined && env.trim() !== '') return env;
        return fallback;
    };

    const activeConnection = getActiveEhrbaseConnection();
    return {
        ehrbaseUrl: activeConnection.url,
        ehrbaseUser: activeConnection.username,
        // Never ship a usable credential in source code. Operators must configure this
        // explicitly through the environment, a secret store, or the admin UI.
        ehrbasePass: activeConnection.password,
        ehrbaseSubjectNamespace: activeConnection.subjectNamespace || 'default',
        authMode: activeConnection.authPlugin === 'hip-keycloak' ? 'keycloak' : 'basic',
        keycloakApi: activeConnection.keycloakBaseUrl,
        keycloakTenantName: activeConnection.keycloakRealm,
        keycloakClientId: activeConnection.keycloakClientId,
        keycloakGrantType: activeConnection.keycloakGrantType || 'password',
        mappingServiceApi: resolve(persistedConfig.mappingServiceApi, process.env.MAPPING_SERVICE_API),
        pluginPackages: Array.isArray(persistedConfig.pluginPackages) ? persistedConfig.pluginPackages.filter((value): value is string => typeof value === 'string') : [],
        userAuthMode: resolve(persistedConfig.userAuthMode, process.env.USER_AUTH_MODE, 'local') as UserAuthMode,
        sessionLifetimeMinutes: Number(resolve(persistedConfig.sessionLifetimeMinutes?.toString(), process.env.SESSION_LIFETIME_MINUTES, '480')) || 480,
        // Legacy values are only used once by the bootstrap migration path; no
        // local credential is ever read by request-time authentication.
        localUsername: resolve(persistedConfig.localUsername, process.env.LOCAL_AUTH_USERNAME),
        localPassword: resolve(undefined, process.env.LOCAL_AUTH_PASSWORD),
        bootstrapAdminUsername: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_USERNAME),
        bootstrapAdminPassword: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_PASSWORD),
        bootstrapAdminDisplayName: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME),
        bootstrapAdminEmail: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_EMAIL),
        hipAdminIdentities: parseAdminAllowlist(resolve(undefined, process.env.FORMS_HIP_ADMIN_EMAILS)),
        defaultEhrId: activeConnection.defaultEhrId,
        sessionCookieSecure: resolve(undefined, process.env.SESSION_COOKIE_SECURE, 'false') === 'true',
        patientRegistryPersonTemplateId: resolve(persistedConfig.patientRegistryPersonTemplateId, process.env.PATIENT_REGISTRY_PERSON_TEMPLATE_ID, 'vg_Person.v1.1.1'),
        patientSyncIntervalSeconds: persistedConfig.patientSyncIntervalSeconds ?? 60,
        hub: persistedConfig.hub ?? null,
        pluginHub: persistedConfig.pluginHub ?? { sources: [], submissionRepository: '' },
        patientRegistryAql: resolve(persistedConfig.patientRegistryAql, process.env.PATIENT_REGISTRY_AQL, "SELECT e/ehr_id/value AS ehrId, c/content[openEHR-EHR-ADMIN_ENTRY.person_data.v0]/data[at0001]/items[openEHR-EHR-CLUSTER.person.v1 and name/value='Person']/items[openEHR-EHR-CLUSTER.structured_name.v1 and name/value='Name']/items[at0002]/value/value AS firstName, c/content[openEHR-EHR-ADMIN_ENTRY.person_data.v0]/data[at0001]/items[openEHR-EHR-CLUSTER.person.v1 and name/value='Person']/items[openEHR-EHR-CLUSTER.structured_name.v1 and name/value='Name']/items[at0005 and name/value='Familienname']/value/value AS lastName, c/content[openEHR-EHR-ADMIN_ENTRY.person_data.v0]/data[at0001]/items[openEHR-EHR-CLUSTER.person_birth_data_iso.v0]/items[at0001]/value/value AS birthDate, c/content[openEHR-EHR-EVALUATION.gender.v1]/data[at0002]/items[at0022]/value/value AS gender, c/context/start_time/value AS recordedAt FROM EHR e CONTAINS COMPOSITION c WHERE c/archetype_details/template_id/value = :personTemplateId ORDER BY c/context/start_time/value DESC"),
        scriptAiBaseUrl: resolve(persistedConfig.scriptAiBaseUrl, process.env.FORM_SCRIPT_AI_BASE_URL),
        scriptAiApiKey: resolve(undefined, process.env.FORM_SCRIPT_AI_API_KEY || process.env.OPENAI_API_KEY),
        scriptAiModel: resolve(persistedConfig.scriptAiModel, process.env.FORM_SCRIPT_AI_MODEL),
        ehrbaseConnections: getEhrbaseConnections(),
        activeEhrbaseConnectionId: activeConnection.id,
        requireAtomicCommitByDefault: persistedConfig.requireAtomicCommitByDefault ?? true,
        autosaveEnabledByDefault: persistedConfig.autosaveEnabledByDefault ?? true,
        autosaveDebounceMsDefault: persistedConfig.autosaveDebounceMsDefault ?? 2500,
        patientCockpitFormParentId: (persistedConfig.patientCockpitFormParentId || '').trim(),
        pushDraftsToProviderByDefault: persistedConfig.pushDraftsToProviderByDefault ?? true,
        sessionReuseDefault: persistedConfig.sessionReuseDefault ?? 'reuse',
    };
}

export function saveConfig(updates: AppConfig) {
    const cleanUpdates = { ...updates };
    const connections = mergeMaskedConnections(cleanUpdates.ehrbaseConnections);
    if (connections) {
      cleanUpdates.ehrbaseConnections = connections;
      const activeId = typeof cleanUpdates.activeEhrbaseConnectionId === 'string'
        ? cleanUpdates.activeEhrbaseConnectionId : persistedConfig.activeEhrbaseConnectionId;
      if (!activeId || !connections.some((connection) => connection.id === activeId)) {
        cleanUpdates.activeEhrbaseConnectionId = connections[0].id;
      }
    }
    // Filter out masked passwords
    Object.keys(cleanUpdates).forEach(key => {
        if ((cleanUpdates as any)[key] === '***') {
            delete (cleanUpdates as any)[key];
        }
    });
    // Authentication secrets are supplied through the environment/secret store,
    // never persisted in the editable JSON configuration.
    delete (cleanUpdates as any).localPassword;
    delete (cleanUpdates as any).hipIssuerUrl;
    delete (cleanUpdates as any).hipAuthorizationUrl;
    delete (cleanUpdates as any).hipTokenUrl;
    delete (cleanUpdates as any).hipUserInfoUrl;
    delete (cleanUpdates as any).hipClientId;
    delete (cleanUpdates as any).hipClientSecret;
    delete (cleanUpdates as any).hipRedirectUri;
    delete (cleanUpdates as any).hipScopes;
    delete (cleanUpdates as any).scriptAiApiKey;
    delete (cleanUpdates as any).bootstrapAdminPassword;

    const nextConfig = { ...persistedConfig, ...cleanUpdates };

    persist(nextConfig);
}

function persist(nextConfig: AppConfig) {
    const target = getSaveConfigFile();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(nextConfig, null, 2), 'utf8');
    persistedConfig = nextConfig;
}

export function getPluginSettings(pluginId: string): Record<string, unknown> {
    const stored = persistedConfig.pluginSettings?.[pluginId];
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
}

export function savePluginSettings(pluginId: string, updates: Record<string, unknown>): void {
    const current = getPluginSettings(pluginId);
    const next = { ...current };
    for (const [key, value] of Object.entries(updates)) {
        // A masked value means that an existing secret stays unchanged.
        if (value === '***') continue;
        next[key] = value;
    }
    persist({
        ...persistedConfig,
        pluginSettings: { ...persistedConfig.pluginSettings, [pluginId]: next },
    });
}

export function getSafePluginSettings(pluginId: string, secretKeys: readonly string[] = []): Record<string, unknown> {
    const secretSet = new Set(secretKeys);
    const stored = getPluginSettings(pluginId);
    return Object.fromEntries(Object.entries(stored).map(([key, value]) => [key, secretSet.has(key) ? (value ? '***' : '') : value]));
}

export function getSafeConfig(): Partial<AppConfig> {
    const full = getConfig();
    const activeConnection = getActiveEhrbaseConnection();
    return {
        // Legacy fields remain available to older clients but mirror the active
        // connection. New callers use ehrbaseConnections instead.
        ehrbaseUrl: activeConnection.url,
        ehrbaseUser: activeConnection.username || '',
        ehrbasePass: activeConnection.password ? '***' : '',
        ehrbaseSubjectNamespace: activeConnection.subjectNamespace || 'default',
        authMode: activeConnection.authPlugin === 'hip-keycloak' ? 'keycloak' : 'basic',
        keycloakApi: activeConnection.keycloakBaseUrl || '',
        keycloakTenantName: activeConnection.keycloakRealm || '',
        keycloakClientId: activeConnection.keycloakClientId || '',
        keycloakGrantType: activeConnection.keycloakGrantType || '',
        ehrbaseConnections: full.ehrbaseConnections?.map(safeConnection) || [],
        activeEhrbaseConnectionId: activeConnection.id,
        mappingServiceApi: full.mappingServiceApi || '',
        pluginPackages: full.pluginPackages || [],
        userAuthMode: full.userAuthMode || 'local',
        sessionLifetimeMinutes: full.sessionLifetimeMinutes || 480,
        localUsername: full.localUsername || '',
        localPassword: full.localPassword ? '***' : '',
        defaultEhrId: activeConnection.defaultEhrId || full.defaultEhrId || '',
        sessionCookieSecure: full.sessionCookieSecure || false,
        patientRegistryPersonTemplateId: full.patientRegistryPersonTemplateId || 'vg_Person.v1.1.1',
        patientSyncIntervalSeconds: full.patientSyncIntervalSeconds ?? 60,
        hub: full.hub ?? null,
        pluginHub: full.pluginHub,
        patientRegistryAql: full.patientRegistryAql || '',
        scriptAiBaseUrl: full.scriptAiBaseUrl || '',
        scriptAiApiKey: full.scriptAiApiKey ? '***' : '',
        scriptAiModel: full.scriptAiModel || '',
        requireAtomicCommitByDefault: full.requireAtomicCommitByDefault ?? true,
        autosaveEnabledByDefault: full.autosaveEnabledByDefault ?? true,
        autosaveDebounceMsDefault: full.autosaveDebounceMsDefault ?? 2500,
        patientCockpitFormParentId: full.patientCockpitFormParentId || '',
        pushDraftsToProviderByDefault: full.pushDraftsToProviderByDefault ?? true,
        sessionReuseDefault: full.sessionReuseDefault ?? 'reuse',
    };
}
