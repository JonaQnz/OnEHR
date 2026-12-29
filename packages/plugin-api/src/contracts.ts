import type {
  JsonObject as CoreJsonObject,
  JsonPrimitive as CoreJsonPrimitive,
  JsonValue as CoreJsonValue,
  FormIssue as CoreFormIssue,
  ValidationIssue as CoreValidationIssue,
  FormDataProvider,
  TerminologyProvider,
  TerminologySource,
} from 'core';
import type { ConnectionMapping, Principal } from 'core';
import type { PLUGIN_API_VERSION, PluginHostInfo, PluginManifest, PluginPermission } from './manifest';

export type { ConnectionMapping, FormDataProvider, TerminologyProvider, TerminologySource, TerminologySourceContent, TerminologySourceVersion } from 'core';

export type JsonPrimitive = CoreJsonPrimitive;
export type JsonValue = CoreJsonValue;
export type JsonObject = CoreJsonObject;
export type ValidationIssue = CoreValidationIssue;

export type MaybePromise<T> = T | Promise<T>;

/**
 * Framework-neutral frontend extension contract. Components are intentionally
 * opaque here: the web host owns React and validates/renders them at its edge.
 */
export interface FrontendExtensionContribution {
  pluginId: string;
  slot: string;
  component: unknown;
}

export interface FrontendFieldContribution {
  pluginId: string;
  key: string;
  component: unknown;
  toolboxItem: Record<string, unknown>;
}

export interface FrontendRendererContribution {
  pluginId: string;
  uiElement: string;
  renderer: unknown;
}

export interface FrontendPluginRegistrar {
  registerExtension(extension: FrontendExtensionContribution): void;
  registerField(field: FrontendFieldContribution): void;
  registerRenderer(renderer: FrontendRendererContribution): void;
}

export type FrontendPluginRegistration = (registrar: FrontendPluginRegistrar) => MaybePromise<void>;

export interface FrontendPluginModule {
  registerFrontendPlugin?: FrontendPluginRegistration;
}

/**
 * Goes to the server's log. onEHR names the plugin there and, if the details
 * hold an error as `cause`, that error's type and where it came from. The text
 * and all other details are left out, since they may carry clinical content.
 */
export interface PluginLogger {
  debug(message: string, details?: Record<string, unknown>): void;
  info(message: string, details?: Record<string, unknown>): void;
  warn(message: string, details?: Record<string, unknown>): void;
  error(message: string, details?: Record<string, unknown>): void;
}

export interface FieldContribution {
  extensionPoint: 'field';
  key: string;
  fieldType: string;
  label: string;
  propertySchema?: JsonObject;
}

export interface SettingsContribution {
  extensionPoint: 'settings';
  key: string;
  panelId: string;
  label: string;
  /**
   * The settings as `properties`. Besides the usual keywords a setting may name
   * its `group` (a heading) and, for a secret or a consent, with `boundTo` the
   * setting it was given for, usually an address: once that one changes, the
   * secret has to be entered and the consent to be given again.
   */
  propertySchema?: JsonObject;
  actionId?: string;
  /** Button text for `actionId` next to global settings, e.g. "Testereignis senden". */
  actionLabel?: string;
  scope?: 'global' | 'form';
  secretKeys?: readonly string[];
  formSettingsPath?: string;
  /** Optional read-only action (typically a hidden `registerRuntimeAction`,
   * so it's dispatchable via POST /plugins/actions but never rendered as
   * its own button) whose `{ data: { active: boolean } }` result reflects
   * whether `actionId`'s own provisioned resource still genuinely exists on
   * the remote side - not just whether this form's settings still
   * *reference* one. Lets the host render `actionId`'s button as a live
   * toggle instead of a static "configure" button (P0.x, 2026-09-09):
   * without this, deleting a provisioned resource out-of-band (e.g. an
   * n8n workflow removed directly in n8n) left the Form Builder side none
   * the wiser - the button still claimed the integration was configured,
   * and re-running `actionId` failed trying to update a resource that no
   * longer existed, instead of transparently provisioning a fresh one. */
  statusActionId?: string;
}

export interface FormContribution {
  extensionPoint: 'form';
  key: string;
  actionId: string;
  label: string;
  placement?: 'toolbar' | 'footer' | 'context' | 'hidden';
}

export interface RendererContribution {
  extensionPoint: 'renderer';
  key: string;
  rendererId: string;
  fieldTypes: readonly string[];
}

export interface DesignerPanelContribution {
  extensionPoint: 'designer';
  key: string;
  panelId: string;
  label: string;
  placement: 'left' | 'right' | 'bottom';
  propertySchema?: JsonObject;
}

export interface RuntimeActionContribution {
  extensionPoint: 'runtime';
  key: string;
  actionId: string;
  label: string;
  placement?: 'toolbar' | 'footer' | 'context' | 'hidden';
  /** The action only reads the form (e.g. prints it), so it stays available once the form is sent. */
  readsOnly?: boolean;
}

export interface ScriptingOperationContribution {
  extensionPoint: 'scripting';
  key: string;
  operationId: string;
  actionId: string;
  label: string;
  description?: string;
  permissions?: readonly PluginPermission[];
  inputSchema: JsonObject;
  outputSchema: JsonObject;
}

export interface DataProviderContribution {
  extensionPoint: 'dataProvider';
  key: string;
  providerId: string;
  label: string;
  capabilities: readonly ('load' | 'submit')[];
}

export interface TerminologyProviderContribution {
  extensionPoint: 'terminology';
  key: string;
  providerId: string;
  label: string;
  capabilities: readonly ('search' | 'lookup' | 'validate' | 'discover' | 'manage' | 'import')[];
}

/** A catalogue that can be loaded into a terminology provider. */
export interface TerminologySourceContribution {
  extensionPoint: 'terminology';
  key: string;
  sourceId: string;
  label: string;
}

export interface WorkflowContribution {
  extensionPoint: 'workflow';
  key: string;
  workflowId: string;
  label: string;
  trigger: 'beforeLoad' | 'afterLoad' | 'beforeSave' | 'afterSave' | 'beforeValidate' | 'afterValidate' | 'beforeSubmit' | 'afterSubmit';
}

export interface UIExtensionContribution {
  extensionPoint: 'ui';
  key: string;
  slot: string;
  /** Set by `registerView`: heading, the action that draws the view, and what its buttons may run. */
  label?: string;
  actionId?: string;
  actions?: readonly { actionId: string; readsOnly?: boolean }[];
}

/** Where a plugin's own view appears: on its page under Plugins (needs `plugin.configure`), or next to an open form. */
export type PluginViewSlot = 'plugin' | 'session';
export type PluginViewTone = 'neutral' | 'good' | 'warning' | 'bad';
export type PluginViewCell = string | number | { text: string; tone?: PluginViewTone };

/** A button in a view. It runs one of the actions the view was registered with, then the view is drawn again. */
export interface PluginViewButton {
  actionId: string;
  label: string;
  input?: JsonObject;
  /** Asked before it runs, e.g. "Wirklich verwerfen?". */
  confirm?: string;
  primary?: boolean;
}
export interface PluginViewField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'date' | 'checkbox' | 'select';
  options?: readonly { value: string; label: string }[];
  value?: string | number | boolean;
  required?: boolean;
  description?: string;
}
/** Building blocks onEHR draws in its own style. */
export type PluginViewBlock =
  | { type: 'text'; text: string; tone?: PluginViewTone }
  | { type: 'stats'; items: readonly { label: string; value: string | number; tone?: PluginViewTone }[] }
  | { type: 'table'; title?: string; columns: readonly string[]; rows: readonly { cells: readonly PluginViewCell[]; buttons?: readonly PluginViewButton[] }[]; empty?: string }
  | { type: 'form'; title?: string; fields: readonly PluginViewField[]; submit: PluginViewButton }
  | { type: 'buttons'; buttons: readonly PluginViewButton[] };
/**
 * What a view shows: building blocks, or a page of the plugin's own (HTML, CSS
 * and script). The page runs in a closed frame: no access to onEHR, its session
 * or the network. Its script reaches the plugin only through
 * `await onehr.run(actionId, input)`, limited to the view's own actions.
 */
export type PluginView = { blocks: readonly PluginViewBlock[] } | { html: string };

export interface PluginViewRegistration {
  key: string;
  viewId: string;
  label: string;
  slot: PluginViewSlot;
  render(context: PluginActionContext): MaybePromise<PluginView>;
  /** For `render`, if it needs longer than the usual ten seconds. */
  timeoutMs?: number;
  /** What the view's buttons (or `onehr.run`) may call. `readsOnly` ones also work once the form is sent. */
  actions?: Record<string, PluginAction | ({ run: PluginAction; readsOnly?: boolean } & PluginActionOptions)>;
}

/** A plugin may publish several reusable clinical widgets as one package. */
export interface WidgetPackageContribution {
  extensionPoint: 'widget'; key: string; packageId: string; label: string;
  widgets: readonly { id: string; title: string; aqlFunction: { packageName: string; name: string }; requiredContext: readonly ['ehrId']; columns: { value: string; label?: string; time?: string; unit?: string }; chart: { type: 'line' | 'area' | 'bar' | 'metric' | 'table' | 'text'; x?: string; y?: string } }[];
}

/**
 * How onEHR signs in to EHRbase (and, optionally, signs users in) for a
 * system connection whose `authPlugin` names this provider. The core only
 * knows "no authentication" and HTTP Basic Auth; anything else - such as
 * a platform with its own token service - comes from a plugin through this contract.
 */
export interface ConnectionAuthContribution {
  extensionPoint: 'connection';
  key: string;
  providerId: string;
  label: string;
  capabilities: readonly ('login' | 'fhirPatient')[];
}

/** The stored system connection, as the host hands it to a provider. Provider-specific fields (e.g. Keycloak realm) live on it as plain values. */
export interface ConnectionAuthConnection {
  id: string;
  name: string;
  url: string;
  authPlugin: string;
  username?: string;
  password?: string;
  [field: string]: unknown;
}

export interface ConnectionLoginIdentity {
  /** `<id of the provider>:<address>`, so that an account always leads back to the sign-in method that vouched for it. */
  issuer: string;
  subject: string;
  displayName?: string;
  email?: string;
  /** 'ADMIN' or 'USER'. */
  roles?: string[];
}

export interface ConnectionFhirPatientResult {
  fhirPatientId: string;
  /** The openEHR EHR id the FHIR side linked to the patient, if it returned one. */
  ehrId?: string;
  resource: Record<string, unknown>;
}

/** Host services a connection provider may use. */
export interface ConnectionAuthHost {
  /** Identities (e-mail, subject or user name, lower case) that are always ADMIN on login. */
  adminIdentities: readonly string[];
  /** Records an outbound call in the integration log shown to admins. */
  logIntegrationCall(entry: Record<string, unknown>): void;
}

/** A field the provider needs on the connection; drives the settings form and validation. */
export interface ConnectionAuthField {
  key: string;
  label: string;
  required?: boolean;
  type?: 'text' | 'url' | 'secret';
  placeholder?: string;
  description?: string;
}

export interface ConnectionAuthProvider {
  id: string;
  displayName: string;
  description?: string;
  /** Extra connection fields this provider reads, in display order. */
  fields?: readonly ConnectionAuthField[];
  createRequestConfig(connection: ConnectionAuthConnection): Promise<{ headers: Record<string, string>; auth?: { username: string; password: string } }>;
  /**
   * Present if users can sign in to onEHR through this connection. Check exactly
   * the given name and password, never the connection's own account. Any error
   * counts as a wrong password, except one with `code: 'LOGIN_UNAVAILABLE'`: the
   * service could not be asked, which is not the person's fault.
   */
  authenticateLogin?(connection: ConnectionAuthConnection, credentials: { username: string; password: string }, host: ConnectionAuthHost): Promise<ConnectionLoginIdentity>;
  /** Present if patients are created on a FHIR server instead of EHRbase's /ehr endpoint. */
  createFhirPatient?(connection: ConnectionAuthConnection, values: Record<string, unknown>, host: ConnectionAuthHost): Promise<ConnectionFhirPatientResult>;
  /**
   * Present if the system says which formats it converts into which. Read only.
   * An error with `code: 'NOT_CONFIGURED'` means that the address is missing.
   */
  listMappings?(connection: ConnectionAuthConnection): Promise<ConnectionMapping[]>;
  /** Forgets cached tokens, e.g. after the connection was changed. */
  clearCache?(): void;
}

/** A way for someone without an account to open exactly one form (e.g. a patient by link). */
export interface GuestAccessContribution {
  extensionPoint: 'guestAccess';
  key: string;
  providerId: string;
  label: string;
}

/** What a valid code opens. The host serves only this session, and only while it can still be edited. */
export interface GuestAccessGrant {
  sessionId: string;
  expiresAt: string;
  /** Shown above the form, e.g. who asks and why. */
  intro?: string;
  /** Who asks, e.g. the practice name. */
  organisation?: string;
}

/**
 * Checks codes handed to people without an account. The provider keeps the
 * codes (ideally only their hashes); the host never learns how they are made.
 */
export interface GuestAccessProvider {
  id: string;
  displayName: string;
  /** The grant for a code, or nothing if it is unknown, expired, used or withdrawn. */
  resolve(token: string): Promise<GuestAccessGrant | undefined>;
  /** The person sent the form: the code must not open it again. */
  complete(token: string): Promise<void>;
}

/** Signing in to onEHR through another service, e.g. OpenID Connect. */
export interface LoginContribution {
  extensionPoint: 'login';
  key: string;
  providerId: string;
  label: string;
}

/**
 * Sends people to another service to sign in and reads who came back. The host
 * makes and checks everything that ties the way back to the same browser
 * (state, nonce, PKCE), creates the session and keeps the account.
 */
export interface LoginProvider {
  id: string;
  displayName: string;
  /** Text of the button and the address people open onEHR at. Nothing while it is not set up: no button then. */
  config(): { label: string; publicUrl: string } | undefined;
  /** Where the browser goes to sign in. */
  begin(request: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<string>;
  /**
   * Checks what came back and says who it is. `issuer` is the address of the
   * service. Leave `roles` out to keep the roles given in onEHR. Errors may carry
   * `code: 'LOGIN_UNAVAILABLE'` (service not reachable) or `'LOGIN_NOT_ALLOWED'`
   * (known, but not meant to use onEHR); any other error is a failed sign-in.
   */
  complete(request: { redirectUri: string; params: Record<string, string>; nonce: string; codeVerifier: string }): Promise<ConnectionLoginIdentity>;
}

/** Someone in the patient list. */
export interface PluginPatient {
  id: string;
  patientId: string;
  namespace: string;
  firstName: string;
  lastName: string;
  birthDate?: string;
  gender?: string;
}
export interface PluginPatientInput {
  /** The number other systems know the patient by; unique within `namespace`. */
  patientId: string;
  /** Left out: the one of the active EHRbase connection. */
  namespace?: string;
  firstName: string;
  lastName: string;
  /** YYYY-MM-DD */
  birthDate?: string;
  gender?: 'male' | 'female' | 'other' | 'unknown';
}
/** The patient list. Reading needs `patient:read`, saving `patient:write`. */
export interface PluginPatients {
  find(patientId: string, namespace?: string): Promise<PluginPatient | undefined>;
  /** Creates the patient (with an EHR in EHRbase) or updates name, birth date and gender. */
  save(input: PluginPatientInput): Promise<{ patient: PluginPatient; result: 'created' | 'updated' | 'unchanged' }>;
}

export interface PluginRecordForm {
  id: string;
  /** Versions of the same form share it. */
  familyId: string;
  name: string;
  version: string;
  /** How many documents were sent with this version. */
  count: number;
}
/** A document as it was sent: the latest version, nothing that was withdrawn. */
export interface PluginRecord {
  id: string;
  formId: string;
  formVersion: string;
  patientId: string;
  patientNamespace?: string;
  values: JsonObject;
  createdAt: string;
  submittedAt: string;
}
/** Documents sent from onEHR, across patients. Needs `records:read`; every reading is written to the audit log. */
export interface PluginRecords {
  forms(): Promise<PluginRecordForm[]>;
  definition(formId: string): Promise<JsonObject | undefined>;
  list(query: { formIds: readonly string[]; from?: string; to?: string; limit?: number }, reader: { userId?: string; purpose: string }): Promise<{ records: PluginRecord[]; more: boolean }>;
}

/** What the host offers beyond the plugin's own settings and storage. */
export interface PluginHostServices {
  patients?: PluginPatients;
  records?: PluginRecords;
}

export type PluginContribution =
  | GuestAccessContribution
  | LoginContribution
  | FieldContribution
  | SettingsContribution
  | FormContribution
  | RendererContribution
  | DesignerPanelContribution
  | RuntimeActionContribution
  | ScriptingOperationContribution
  | DataProviderContribution
  | TerminologyProviderContribution
  | TerminologySourceContribution
  | WorkflowContribution
  | UIExtensionContribution
  | WidgetPackageContribution
  | ConnectionAuthContribution;

export type RegisteredContribution = PluginContribution & {
  pluginId: string;
};

export type PluginHookName =
  | 'beforeFormLoad'
  | 'afterFormLoad'
  | 'beforeFormSave'
  | 'afterFormSave'
  | 'beforeLoad'
  | 'afterLoad'
  | 'beforeSave'
  | 'afterSave'
  | 'beforeValidate'
  | 'afterValidate'
  | 'beforeSubmit'
  | 'afterSubmit';

export interface PluginHookContext {
  formId?: string;
  patientId?: string;
  sessionId?: string;
  userId?: string;
  /** Trusted server-side caller context. Frontend plugins never construct it. */
  principal?: Principal;
  form: JsonObject;
  data?: JsonObject;
  metadata?: JsonObject;
}

export interface FunctionDefinition {
  name: string;
  description: string;
  parameters: Record<string, string>;
  returns: string;
  execute: (...args: any[]) => any;
}

export interface FunctionPackageDefinition {
  id: string;
  version: string;
  functions: FunctionDefinition[];
}

export function defineFunctionPackage(pkg: FunctionPackageDefinition): FunctionPackageDefinition {
  return pkg;
}

export interface PluginValidationError extends CoreFormIssue {
  code?: string;
}

export type PluginNoticeSeverity = 'info' | 'warning' | 'error';

export interface PluginNotice {
  severity: PluginNoticeSeverity;
  message: string;
  code?: string;
  path?: string;
  details?: JsonObject;
}

export interface PluginHookResult {
  data?: JsonObject;
  errors?: readonly PluginValidationError[];
  warnings?: readonly PluginNotice[];
  notices?: readonly PluginNotice[];
  stop?: boolean;
  stopMessage?: string;
}

export type PluginHook = (context: PluginHookContext) => MaybePromise<PluginHookResult | void>;
export interface PluginActionContext extends PluginHookContext {
  /** The open form session, checked to belong to `userId`. Only with it are `patientId`, `form` and the state in
   * `metadata` set, and then they come from the stored session. Without it `form` and `data` are what the browser sent. */
  sessionId?: string;
  userId?: string;
  /** What a button or form of the plugin's own view sent along. Comes from the browser: check it. */
  input?: JsonObject;
}
/** A file an action hands back; the browser offers it to open or save. */
export interface PluginActionDownload {
  fileName: string;
  mediaType: string;
  base64: string;
}
/** A link an action made for someone else; a path is completed with the address the app runs at. */
export interface PluginActionShare {
  url: string;
  label?: string;
}
export interface PluginActionResult {
  data?: JsonObject;
  message?: string;
  /** Values for fields of the open form. They appear in the form, where the person checks and saves them. */
  formValues?: JsonObject;
  download?: PluginActionDownload;
  share?: PluginActionShare;
  /** Set by the host for `registerView`. */
  view?: PluginView;
  errors?: readonly PluginValidationError[];
  warnings?: readonly PluginNotice[];
  notices?: readonly PluginNotice[];
  stop?: boolean;
  stopMessage?: string;
}
export interface PluginActionOptions {
  /** How long onEHR waits for it, at most two minutes. Without it the usual ten seconds apply. */
  timeoutMs?: number;
}
export type PluginAction = (context: PluginActionContext) => MaybePromise<PluginActionResult | void>;

export interface PluginActivationContext {
  manifest: PluginManifest;
  host: PluginHostInfo;
  logger: PluginLogger;
  permissions: readonly PluginPermission[];
  hasPermission(permission: PluginPermission): boolean;
  requirePermission(permission: PluginPermission): void;
  /**
   * This plugin's own persisted settings (whatever was saved through its
   * `settings` contribution's property schema) - read fresh on every call,
   * not just a snapshot from `activate()` time. The generic replacement for
   * a plugin reaching for its settings via a host-injected, per-plugin-id
   * hardcoded metadata key (see `[[hardcoded-example-plugin-settings-fix]]`
   * memory for the exact bug this replaced) - every registered hook/action
   * closure already has `context` in scope, so this is always available
   * without the host needing to know which plugin is asking.
   */
  getSettings(): Record<string, unknown>;
  /** Small JSON documents only this plugin reads and writes, kept across restarts (e.g. a queue). */
  storage: PluginStorage;
  patients: PluginPatients;
  records: PluginRecords;
  registerContribution(contribution: PluginContribution): void;
  registerFieldType(contribution: Omit<FieldContribution, 'extensionPoint'>): void;
  registerSettingsPanel(contribution: Omit<SettingsContribution, 'extensionPoint'>): void;
  registerFormAction(contribution: Omit<FormContribution, 'extensionPoint'>): void;
  registerRenderer(contribution: Omit<RendererContribution, 'extensionPoint'>): void;
  registerDesignerPanel(contribution: Omit<DesignerPanelContribution, 'extensionPoint'>): void;
  registerRuntimeAction(contribution: Omit<RuntimeActionContribution, 'extensionPoint'>): void;
  registerScriptingOperation(
    contribution: Omit<ScriptingOperationContribution, 'extensionPoint' | 'actionId'>,
    handler: PluginAction,
  ): void;
  registerDataProvider(contribution: Omit<DataProviderContribution, 'extensionPoint'>): void;
  /**
   * Registers a live, callable `FormDataProvider` implementation - not just
   * the `DataProviderContribution` metadata `registerDataProvider` above
   * declares. This is what makes a provider actually reachable via
   * `getDataProvider(id)` on the host; the metadata contribution is derived
   * from the provider automatically (id/displayName/capabilities), so a
   * plugin never has to declare the same information twice. Use this (not a
   * hardcoded host-side registration) for any provider that only makes sense
   * when this plugin is actually installed and configured - e.g. a
   * workflow-engine submission target a form can only be switched to via
   * this same plugin's own settings panel.
   */
  registerFormDataProvider(provider: FormDataProvider): void;
  /**
   * Registers a live, callable `TerminologyProvider` implementation -
   * exactly the same shape/purpose as `registerFormDataProvider` above,
   * mirrored for terminology search/lookup/validate/discover/manage. Core
   * and `apps/api`'s generic terminology routes know only the neutral
   * `TerminologyProvider` contract (packages/core/terminology) - never a
   * concrete backend like HAPI/FHIR. See the HAPI terminology plugin for
   * the reference implementation.
   */
  registerTerminologyProvider(provider: TerminologyProvider): void;
  /** Offers a published catalogue, e.g. ICD-10-GM, for loading into a terminology provider. */
  registerTerminologySource(source: TerminologySource): void;
  registerWidgetPackage(contribution: Omit<WidgetPackageContribution, 'extensionPoint'>): void;
  /** Registers how onEHR signs in to EHRbase for connections that name this provider. */
  registerConnectionAuthProvider(provider: ConnectionAuthProvider): void;
  registerGuestAccessProvider(provider: GuestAccessProvider): void;
  /** Offers another way to sign in to onEHR, next to name and password. Needs extension point 'login'. */
  registerLoginProvider(provider: LoginProvider): void;
  registerWorkflow(contribution: Omit<WorkflowContribution, 'extensionPoint'>): void;
  registerUIExtension(contribution: Omit<UIExtensionContribution, 'extensionPoint'>): void;
  /** Adds a view of the plugin's own, e.g. a status page or a panel next to the form. Needs extension point 'ui'. */
  registerView(view: PluginViewRegistration): void;
  registerHook(name: PluginHookName, handler: PluginHook): void;
  registerAction(actionId: string, handler: PluginAction, options?: PluginActionOptions): void;
}

/** Keys are short names like "outbox"; values must be JSON. */
export interface PluginStorage {
  read(key: string): Promise<JsonValue | undefined>;
  write(key: string, value: JsonValue): Promise<void>;
}

export interface FormBuilderPlugin {
  manifest: PluginManifest;
  activate(context: PluginActivationContext): MaybePromise<void>;
  /** Called when the plugin is switched off: stop timers, close connections. */
  deactivate?(): MaybePromise<void>;
}

export interface PluginSnapshot {
  apiVersion: typeof PLUGIN_API_VERSION;
  host: PluginHostInfo;
  plugins: PluginManifest[];
  contributions: RegisteredContribution[];
}
