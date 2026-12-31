import { DEFAULT_LANGUAGE, languageCode, t } from 'core';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** `disabled-development-only` is intentionally explicit and is rejected in production. */
export type UserAuthMode = 'local' | 'platform' | 'disabled-development-only';
/** 'none' and 'basic' are built in; any other id comes from a plugin. */
export type EhrbaseAuthPluginId = 'none' | 'basic' | (string & {});

/** A separately selectable openEHR endpoint. Secrets are persisted server-side
 * and are masked before this model is returned through the settings API. */
export interface EhrbaseConnection {
    id: string;
    name: string;
    url: string;
    authPlugin: EhrbaseAuthPluginId;
    username?: string;
    password?: string;
    // Read only by the plugin of the sign-in method; stored here so a connection keeps
    // its settings while that plugin is switched off.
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
    // than EHRbase's plain /ehr endpoint when the active
    // sign-in method can create FHIR patients (createFhirPatient).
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
    /** What the system is there for. Only a system marked as a test system may receive test documents. */
    systemPurpose?: SystemPurpose;
}

export const SYSTEM_PURPOSES = ['test', 'production'] as const;
export type SystemPurpose = typeof SYSTEM_PURPOSES[number];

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
    pluginPackages?: string[];
    userAuthMode?: UserAuthMode;
    sessionLifetimeMinutes?: number;
    bootstrapAdminUsername?: string;
    bootstrapAdminPassword?: string;
    bootstrapAdminDisplayName?: string;
    bootstrapAdminEmail?: string;
    /** Emails/subjects that are always granted ADMIN on a platform login,
     * regardless of what the Keycloak token's own role claims say. Forms has
     * no way to define "Forms admin" inside EHRbase/Keycloak, so this is the
     * explicit override for that gap. Comma-separated, case-insensitive. */
    platformAdminIdentities?: string[];
    localUsername?: string;
    localPassword?: string;
    defaultEhrId?: string;
    /** From SESSION_COOKIE_SECURE. Not set: the cookie is Secure whenever the browser uses HTTPS. */
    sessionCookieSecure?: boolean;
    patientSyncIntervalSeconds?: number;
    hub?: HubSettings | null;
    /** Plugins have a repository of their own, apart from the forms. Empty: local only. */
    pluginHub?: HubSettings;
    patientRegistryAql?: string;
    /** Template of the document with a patient's name and birth date. Empty: patients are listed by their EHR only. */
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
    /** Language of the interface for everybody who has not chosen one, e.g. 'de' or 'en'. */
    language?: string;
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

/** "true" or "false" from the environment; anything else counts as not set. */
export function optionalBoolean(value: string | undefined): boolean | undefined {
    const text = value?.trim().toLowerCase();
    return text === 'true' ? true : text === 'false' ? false : undefined;
}

/** Comma-separated env value -> lowercase, trimmed, de-blanked list. Shared
 * shape for every "list of admin identities" env var (currently just
 * FORMS_PLATFORM_ADMIN_EMAILS); pure so it's unit-testable on its own. */
export function parseAdminAllowlist(value: string | undefined): string[] {
  return (value || '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

/** Stands in for DATA_DIR in a test that names none. Nothing lies there. */
const testDirectory = path.join(os.tmpdir(), `onehr-test-${randomUUID()}`);

function getCandidateConfigFiles(): string[] {
  const candidates: string[] = [];
  if (process.env.DATA_DIR) {
    candidates.push(path.join(process.env.DATA_DIR, 'config.json'));
  }
  // Node sets this for every file it runs as a test. The config.json of a checkout often leads
  // to a real system, so a test must neither read nor replace it.
  if (process.env.NODE_TEST_CONTEXT) return candidates.length ? candidates : [path.join(testDirectory, 'config.json')];
  candidates.push(path.resolve(__dirname, '..', '..', '..', 'data', 'config.json'));
  candidates.push(path.resolve(__dirname, '..', '..', 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), '..', 'data', 'config.json'));
  candidates.push(path.resolve(process.cwd(), '.data', 'config.json'));
  return Array.from(new Set(candidates));
}

function getSaveConfigFile(): string {
  const candidates = getCandidateConfigFiles();
  // A folder that was named explicitly wins, also before its first save. Otherwise a new
  // installation (or a test) would write into whichever config.json happens to lie around.
  if (process.env.DATA_DIR) return candidates[0];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  return candidates[0];
}

/** The folder config.json lives in; plugins keep their own files below it. */
export function dataDirectory(): string {
  return path.dirname(getSaveConfigFile());
}

let persistedConfig: AppConfig = {};

/** Asked for each text, so it does without the rest of the configuration. */
export const configuredLanguage = (): string => languageCode(persistedConfig.language) ?? languageCode(process.env.APP_LANGUAGE) ?? DEFAULT_LANGUAGE;

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

const OWN_CONNECTION_FIELDS = new Set(['id', 'name', 'url', 'authPlugin', 'username', 'password', 'keycloakBaseUrl', 'keycloakRealm', 'keycloakClientId',
  'keycloakGrantType', 'subjectNamespace', 'defaultEhrId', 'fhirBaseUrl', 'fhirPatientProfile', 'fhirPatientMapping', 'fhirPatientFormId', 'systemPurpose']);
/** Fields a sign-in plugin declared for its connections (`ConnectionAuthProvider.fields`) beyond the ones listed above. */
function pluginConnectionFields(raw: object): [string, string][] {
  return Object.entries(raw).flatMap(([key, value]) => (!OWN_CONNECTION_FIELDS.has(key) && /^[a-z][A-Za-z0-9]{0,63}$/.test(key) && stringValue(value) ? [[key, stringValue(value)!] as [string, string]] : []));
}
let readableFields: (authPlugin: string) => readonly string[] = () => [];
/** Tells which plugin fields may be shown again. All others are masked, also while the plugin is switched off. */
export function setReadableConnectionFields(lookup: (authPlugin: string) => readonly string[]): void { readableFields = lookup; }

function normalizeConnection(value: unknown): EhrbaseConnection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const id = stringValue(raw.id);
  const url = stringValue(raw.url);
  if (!id || !url) return undefined;
  // Keep a plugin's method even while the plugin is off; the connection then reports it as unavailable instead of silently losing it.
  const plugin = typeof raw.authPlugin === 'string' && /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(raw.authPlugin) ? raw.authPlugin : 'none';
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
    ...(SYSTEM_PURPOSES.includes(raw.systemPurpose as SystemPurpose) ? { systemPurpose: raw.systemPurpose as SystemPurpose } : {}),
    ...Object.fromEntries(pluginConnectionFields(raw)),
  };
}

/** Whether a plugin signs in to this connection, rather than onEHR itself. */
const usesPlugin = (connection: Pick<EhrbaseConnection, 'authPlugin'>): boolean => !['none', 'basic'].includes(connection.authPlugin);

/**
 * How people sign in. Older settings name the platform itself instead of
 * 'platform', so any other value means the platform if a plugin signs in to the
 * active connection. Without such a connection nobody could get in that way.
 */
export function readUserAuthMode(value: string | undefined, connection: Pick<EhrbaseConnection, 'authPlugin'>): UserAuthMode {
  const mode = value?.trim();
  if (mode === 'platform' || mode === 'disabled-development-only') return mode;
  return mode && mode !== 'local' && usesPlugin(connection) ? 'platform' : 'local';
}

function legacyConnection(): EhrbaseConnection {
  const url = persistedConfig.ehrbaseUrl || process.env.EHRBASE_URL || 'http://localhost:8080/ehrbase/rest/openehr/v1';
  const authPlugin: EhrbaseAuthPluginId = (persistedConfig.authMode || process.env.AUTH_MODE) === 'keycloak'
    ? 'keycloak'
    : (persistedConfig.ehrbasePass || process.env.EHRBASE_PASS ? 'basic' : 'none');
  return {
    id: 'legacy-current',
    name: t('Aktuelles System'),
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
 * plugin/Basic/no-auth connection until it is first saved from the new settings UI. */
export function getEhrbaseConnections(): EhrbaseConnection[] {
  const saved = Array.isArray(persistedConfig.ehrbaseConnections)
    ? persistedConfig.ehrbaseConnections.map(normalizeConnection).filter((value): value is EhrbaseConnection => Boolean(value))
    : [];
  const configured = [...(saved.length ? saved : [legacyConnection()])];
  // Debug EHRbase is injected only while the explicit development profile is
  // active. It is never written into the operator-managed config file.
  const debugUrl = process.env.DEBUG_EHRBASE_URL?.trim().replace(/\/$/, '');
  if (debugUrl && !configured.some((connection) => connection.id === 'debug-ehrbase')) {
    configured.push({ id: 'debug-ehrbase', name: t('Lokale Debug-EHRbase'), url: `${debugUrl}/ehrbase/rest/openehr/v1`, authPlugin: 'none', subjectNamespace: 'debug' });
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
    // "Test system" was said about the old address. A new one has to be marked again.
    if (previous && (previous.url !== normalized.url || previous.fhirBaseUrl !== normalized.fhirBaseUrl)) delete normalized.systemPurpose;
    for (const [key, entry] of pluginConnectionFields(raw)) {
      if (entry !== '***') continue;
      const kept = (previous as Record<string, unknown> | undefined)?.[key];
      if (kept) (normalized as unknown as Record<string, unknown>)[key] = kept;
      else delete (normalized as unknown as Record<string, unknown>)[key];
    }
    return normalized;
  });
}

function safeConnection(connection: EhrbaseConnection): EhrbaseConnection {
  const readable = readableFields(connection.authPlugin);
  return {
    ...connection, password: connection.password ? '***' : '',
    ...Object.fromEntries(pluginConnectionFields(connection).filter(([key]) => !readable.includes(key)).map(([key]) => [key, '***'])),
  };
}

/**
 * The file the settings come from, if there is one. It is the one that is saved to. Another place
 * only counts while that file does not exist yet, so older installations keep their settings
 * until the first save.
 */
export function settingsFile(): string | undefined {
  return [getSaveConfigFile(), ...getCandidateConfigFiles()].find((candidate) => fs.existsSync(candidate));
}

export function initConfig() {
  const own = getSaveConfigFile();
  const file = settingsFile();
  if (!file) return;
  try {
    persistedConfig = { ...persistedConfig, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    console.log(file === own ? 'Loaded AppConfig overrides from file' : `Loaded AppConfig overrides from ${file}; the next save goes to ${own}`);
  } catch (e) {
    // The next save replaces the file, so what is in it now is kept beside it.
    const copy = `${file}.unreadable`;
    try { fs.copyFileSync(file, copy); fs.chmodSync(copy, 0o600); } catch { /* a read-only folder: nothing will be replaced either */ }
    console.error(`Failed to parse config file ${file}: onEHR starts without its settings. A copy is in ${copy}.`);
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
        authMode: usesPlugin(activeConnection) ? 'keycloak' : 'basic',
        keycloakApi: activeConnection.keycloakBaseUrl,
        keycloakTenantName: activeConnection.keycloakRealm,
        keycloakClientId: activeConnection.keycloakClientId,
        keycloakGrantType: activeConnection.keycloakGrantType || 'password',
        pluginPackages: Array.isArray(persistedConfig.pluginPackages) ? persistedConfig.pluginPackages.filter((value): value is string => typeof value === 'string') : [],
        userAuthMode: readUserAuthMode(resolve(persistedConfig.userAuthMode, process.env.USER_AUTH_MODE), activeConnection),
        sessionLifetimeMinutes: Number(resolve(persistedConfig.sessionLifetimeMinutes?.toString(), process.env.SESSION_LIFETIME_MINUTES, '480')) || 480,
        // Legacy values are only used once by the bootstrap migration path; no
        // local credential is ever read by request-time authentication.
        localUsername: resolve(persistedConfig.localUsername, process.env.LOCAL_AUTH_USERNAME),
        localPassword: resolve(undefined, process.env.LOCAL_AUTH_PASSWORD),
        bootstrapAdminUsername: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_USERNAME),
        bootstrapAdminPassword: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_PASSWORD),
        bootstrapAdminDisplayName: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME),
        bootstrapAdminEmail: resolve(undefined, process.env.FORMS_BOOTSTRAP_ADMIN_EMAIL),
        platformAdminIdentities: parseAdminAllowlist(resolve(undefined, process.env.FORMS_PLATFORM_ADMIN_EMAILS)),
        defaultEhrId: activeConnection.defaultEhrId,
        sessionCookieSecure: optionalBoolean(process.env.SESSION_COOKIE_SECURE),
        patientRegistryPersonTemplateId: resolve(persistedConfig.patientRegistryPersonTemplateId, process.env.PATIENT_REGISTRY_PERSON_TEMPLATE_ID, ''),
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
        language: configuredLanguage(),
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
    delete (cleanUpdates as any).scriptAiApiKey;
    delete (cleanUpdates as any).bootstrapAdminPassword;

    const nextConfig = { ...persistedConfig, ...cleanUpdates };

    persist(nextConfig);
}

function persist(nextConfig: AppConfig) {
    const target = getSaveConfigFile();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const content = JSON.stringify(nextConfig, null, 2);
    // The file holds credentials: readable by its owner only, and replaced in one step so that a
    // crash while writing cannot leave half a configuration behind.
    const temporary = `${target}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600 });
        try { const { uid, gid } = fs.statSync(target); fs.chownSync(temporary, uid, gid); } catch { /* new file, or not ours to change */ }
        fs.renameSync(temporary, target);
    } catch (error) {
        fs.rmSync(temporary, { force: true });
        // A single file mounted into a container cannot be replaced, only written to.
        if (!['EBUSY', 'EXDEV'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        fs.writeFileSync(target, content, 'utf8');
    }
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
        authMode: usesPlugin(activeConnection) ? 'keycloak' : 'basic',
        keycloakApi: activeConnection.keycloakBaseUrl || '',
        keycloakTenantName: activeConnection.keycloakRealm || '',
        keycloakClientId: activeConnection.keycloakClientId || '',
        keycloakGrantType: activeConnection.keycloakGrantType || '',
        ehrbaseConnections: full.ehrbaseConnections?.map(safeConnection) || [],
        activeEhrbaseConnectionId: activeConnection.id,
        pluginPackages: full.pluginPackages || [],
        userAuthMode: full.userAuthMode || 'local',
        sessionLifetimeMinutes: full.sessionLifetimeMinutes || 480,
        localUsername: full.localUsername || '',
        localPassword: full.localPassword ? '***' : '',
        defaultEhrId: activeConnection.defaultEhrId || full.defaultEhrId || '',
        sessionCookieSecure: full.sessionCookieSecure,
        patientRegistryPersonTemplateId: full.patientRegistryPersonTemplateId || '',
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
        language: configuredLanguage(),
    };
}
