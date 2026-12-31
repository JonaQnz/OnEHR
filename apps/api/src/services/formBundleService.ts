/**
 * Form bundles ("Komplett-Paket", bundleVersion 2.0 or 2.1): one self-contained
 * JSON document carrying a form and everything it needs to run on another
 * onEHR instance - embedded sub-forms (recursively, nested Compositions
 * included), code functions, AQL stored queries, data widgets, openEHR
 * templates (WebTemplate + OPT) and terminologies (full content for
 * self-authored ones, a reference for large external ones).
 *
 * The `manifest` is the stable, store-facing part of a bundle (a later
 * "App Store for forms" lists bundles by it); `content` carries the
 * payload, keyed by the same item keys the manifest lists.
 *
 * Every backend this touches (Postgres, EHRbase, terminology providers,
 * script connectors) is reached through `BundleDeps`, so the whole export ->
 * plan -> import cycle runs against in-memory fakes in the node tests. See
 * docs/form-bundles.md.
 */
import { t } from 'core';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { v4 as uuidv4 } from 'uuid';
import {
  COMPOSITION_EXTENSION_KEY,
  FORM_FUNCTION_IMPORTS_EXTENSION_KEY,
  getFormFunctionImportConfiguration,
  getFormScriptConnectorConfiguration,
  migrateCanonicalFormToV1,
  type TerminologyConcept,
  type TerminologyProvider,
} from 'core';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { prepareNewDefinition } from './formDefinitionPreparation';
import { nextDraftVersion, publishFormVersion, withFormLineage } from './formLifecycleService';
import { ehrbaseQueryName } from './aqlFunctionService';
import { carriedChecksum, compositionBlocks, formChecksum, isFormChecksum, localReferences, referenceNames, stableStringify, terminologyOptions } from './formChecksum';
import { BUNDLE_ORIGIN_EXTENSION_KEY, formLineageId, formUid, resolvePublishedVersion } from './formIdentity';
import {
  getRemoteTemplateOpt,
  getRemoteWebTemplate,
  listRemoteTemplates,
  listStoredQueries,
  putStoredQuery,
  uploadTemplateOpt,
} from './ehrbaseService';
import { assertWidgetConfiguration, createDataWidget, normalizeWidgetConfiguration } from './dataWidgetService';
import { createCodeFunction } from './aqlFunctionService';
import { upsertTemplateFromWebTemplate } from './templateStore';
import { pinPublishedDefinition } from './templateBindingService';
import { terminologyProviderRegistry } from './terminologyProviderRegistry';
import { scriptConnectorRegistry } from './scriptConnectorRegistry';

export const FORM_BUNDLE_VERSION = '2.0' as const;
/** Of a package with earlier versions of its form. Only those have it: older onEHR versions accept nothing but 2.0. */
export const FORM_BUNDLE_HISTORY_VERSION = '2.1' as const;
const FORM_BUNDLE_VERSIONS: readonly unknown[] = [FORM_BUNDLE_VERSION, FORM_BUNDLE_HISTORY_VERSION];
export const FORM_BUNDLE_FORMAT = 'onehr.form-bundle' as const;
/** Provenance stamped into every imported form's extensions - lets a second
 * import of the same bundle (or a newer version of it) recognise what it
 * already brought in, instead of duplicating it. */
export { BUNDLE_ORIGIN_EXTENSION_KEY, stableStringify, terminologyOptions };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BundleItemType =
  | 'form'
  | 'composition'
  | 'template'
  | 'stored-query'
  | 'widget'
  | 'code-function'
  | 'terminology'
  | 'terminology-reference'
  | 'script-connector';

export interface BundleManifestItem {
  key: string;
  type: BundleItemType;
  /** The item's id on the source instance (form id, template_id, `namespace::name`, ...). */
  id: string;
  name: string;
  version: string;
  /** `sha256:<hex>` over the item's content entry (stable key order). */
  checksum: string;
  /** false = reference only: the target must already provide it. */
  embedded: boolean;
  /** Belongs to earlier versions of the form only (2.1). */
  earlier?: true;
}

export interface BundleDependency {
  from: string;
  to: string;
}

export interface BundleManifest {
  format: typeof FORM_BUNDLE_FORMAT;
  bundleId: string;
  name: string;
  version: string;
  description: string;
  createdAt: string;
  source: { instance: string; application: 'onEHR'; formId: string; lineageId: string };
  root: string;
  items: BundleManifestItem[];
  dependencies: BundleDependency[];
  requirements: {
    scriptConnectors: string[];
    terminologyProviders: string[];
    externalTerminologies: Array<{ providerId: string; system?: string; valueSet?: string; version?: string }>;
  };
}

export interface BundleForm {
  key: string;
  id: string;
  /** Names the form on every installation (its `form_uid`), however often it is passed on. */
  lineageId: string;
  name: string;
  version: string;
  status: string;
  /** Checksum of the content. Unlike the one in the manifest it is the same on
   * every installation. Missing for drafts and in packages from before it. */
  contentChecksum?: string;
  /** An earlier version, or a section only earlier versions use. It is imported archived (2.1). */
  earlier?: true;
  /** When an earlier version was made. */
  createdAt?: string;
  isComposition: boolean;
  definition: Record<string, any>;
}

export interface BundleTemplate {
  key: string;
  templateId: string;
  version: string;
  webTemplate: unknown | null;
  opt: string | null;
}

export interface BundleStoredQuery {
  key: string;
  /** Source-local AqlFunction row id - only used to remap references. */
  id: string;
  qualifiedName: string;
  packageName: string;
  name: string;
  version: string;
  query: string;
  description: string;
  parameters: Record<string, unknown>;
  autoload: boolean;
}

export interface BundleWidget {
  key: string;
  id: string;
  name: string;
  description: string;
  storedQuery: string;
  configuration: Record<string, unknown>;
}

export interface BundleCodeFunction {
  key: string;
  packageName: string;
  name: string;
  description: string;
  source: string;
}

export interface BundleLocalTerminology {
  key: string;
  providerId: string;
  terminologyId: string;
  label: string;
  status: string;
  bindingId: string;
  bindingVersion?: string;
  namespace?: string;
  concepts: TerminologyConcept[];
}

export interface BundleTerminologyReference {
  key: string;
  providerId: string;
  label: string;
  /** Value set (FHIR ValueSet canonical, in the HAPI plugin's translation). */
  bindingId?: string;
  bindingVersion?: string;
  /** Code system URL. */
  namespace?: string;
  namespaceVersion?: string;
  /** Every field using it also works without it: codes are typed and stored
   * unchecked until the content is supplied. */
  optional?: boolean;
}

export interface BundleScriptConnector {
  key: string;
  operationId: string;
  label: string;
}

export interface FormBundle {
  bundleVersion: typeof FORM_BUNDLE_VERSION | typeof FORM_BUNDLE_HISTORY_VERSION;
  manifest: BundleManifest;
  content: {
    forms: BundleForm[];
    templates: BundleTemplate[];
    storedQueries: BundleStoredQuery[];
    widgets: BundleWidget[];
    codeFunctions: BundleCodeFunction[];
    terminologies: BundleLocalTerminology[];
    terminologyReferences: BundleTerminologyReference[];
    scriptConnectors: BundleScriptConnector[];
  };
  /** Export-time notes (e.g. EHRbase unreachable, OPT missing). Not part of the manifest. */
  warnings: string[];
}

export type PlanAction = 'create' | 'reuse' | 'conflict' | 'reference';

export interface BundlePlanEntry {
  key: string;
  type: BundleItemType;
  name: string;
  version: string;
  action: PlanAction;
  /** A blocking entry stops the import; non-blocking conflicts only warn. */
  blocking: boolean;
  message: string;
  /** Existing target id for `reuse` (and for non-blocking conflicts that fall back to the existing item). */
  targetId?: string;
  /** For forms: create the new draft inside this existing lineage. */
  targetLineageId?: string;
  /** An earlier version of a form. It is created archived, in the lineage of the form with this key. */
  earlier?: true;
  lineOf?: string;
  /** Only earlier versions need it, and it cannot be brought in here. The rest of the package can. */
  skipped?: true;
}

export interface BundlePlan {
  valid: boolean;
  bundle: { bundleId: string; name: string; version: string; description: string; createdAt: string; source: BundleManifest['source'] };
  entries: BundlePlanEntry[];
  summary: Record<PlanAction, number> & { blocking: number };
  /** Import order, by item key. */
  order: string[];
  errors: string[];
}

export interface BundleImportResult {
  plan: BundlePlan;
  rootFormId: string;
  created: Array<{ key: string; type: BundleItemType; targetId: string }>;
  reused: Array<{ key: string; type: BundleItemType; targetId: string }>;
}

/** What `publishImportedForms` did. It stops at the first form it cannot publish. */
export interface BundlePublication {
  published: Array<{ id: string; name: string; version: string }>;
  failed?: { id: string; name: string; message: string };
}

type FormRow = { id: string; parent_id: string | null; form_uid: string | null; content_checksum?: string | null; name: string; version: string; status: string; canonical_json: unknown; createdAt?: Date };
type BundleOrigin = { sourceFormId?: string; sourceVersion?: string; checksum?: string };
type AqlRow = { id: string; packageName: string; name: string; description: string; query: string; ehrbaseVersion: string | null; parameters: unknown; autoload: boolean; enabled?: boolean };
type WidgetRow = { id: string; name: string; description: string; aqlFunctionId: string; configuration: unknown; enabled?: boolean };
type CodeRow = { id?: string; packageName: string; name: string; description: string; source: string; enabled?: boolean };

/** Every outside system the bundle code touches - swapped for fakes in tests. */
export interface BundleDeps {
  sourceInstance(): string;
  now(): Date;
  newId(): string;
  // forms
  findForm(id: string): Promise<FormRow | null>;
  /** Every version of this form that is here, made or imported, newest first. */
  findVersions(sourceFormId: string, uid: string): Promise<FormRow[]>;
  nextDraftVersion(lineageId: string, imported: string): Promise<string>;
  prepareDefinition(definition: Record<string, unknown>, id: string): Record<string, any>;
  publishForm(id: string): Promise<{ version: string }>;
  /** A draft gets the next free number, an archived version is stored as it is. */
  createForm(row: { id: string; parent_id: string; form_uid: string; name: string; version: string; canonical_json: unknown }
    & ({ status: 'draft' } | { status: 'archived'; content_checksum: string; createdAt?: Date })): Promise<FormRow>;
  /** Ties a definition to its template as EHRbase holds it here, the way publishing does. */
  pinTemplate(definition: Record<string, any>): Promise<void>;
  // templates
  getWebTemplate(templateId: string): Promise<unknown>;
  getTemplateOpt(templateId: string): Promise<string>;
  listRemoteTemplates(): Promise<Array<{ template_id: string; version?: string }>>;
  findLocalTemplate(templateId: string): Promise<{ template_id: string; version: string } | null>;
  uploadTemplateOpt(opt: string): Promise<void>;
  upsertLocalTemplate(webTemplate: unknown): Promise<void>;
  // stored queries / AQL functions
  findAqlFunction(id: string): Promise<AqlRow | null>;
  findAqlFunctionByName(packageName: string, name: string): Promise<AqlRow | null>;
  listStoredQueries(): Promise<Array<{ name: string; q: string; version: string }>>;
  putStoredQuery(qualifiedName: string, query: string): Promise<{ q: string; version: string }>;
  createAqlFunctionRow(data: Omit<AqlRow, 'id'>): Promise<AqlRow>;
  // widgets
  findWidget(id: string): Promise<WidgetRow | null>;
  /** The form version a widget's actions open right now. */
  findWidgetForm(id: string): Promise<FormRow | null>;
  listWidgets(): Promise<WidgetRow[]>;
  createWidget(data: { name: string; description: string; aqlFunctionId: string; configuration: Record<string, unknown> }): Promise<{ id: string }>;
  // code functions
  listCodeFunctionsInPackages(packages: string[]): Promise<CodeRow[]>;
  findCodeFunction(packageName: string, name: string): Promise<CodeRow | null>;
  createCodeFunction(data: Omit<CodeRow, 'id'>): Promise<void>;
  // terminology + script connectors
  getTerminologyProvider(id: string): TerminologyProvider | undefined;
  getScriptConnector(operationId: string): { id: string; label: string } | undefined;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, any> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function checksumOf(entry: { key: string } & Record<string, unknown>): string {
  const { key: _key, ...rest } = entry;
  return `sha256:${createHash('sha256').update(stableStringify(rest)).digest('hex')}`;
}

/** The ID a packaged form has everywhere. Packages from before it name the
 * line on the exporting installation, and in the definition where that got it from. */
const uidOf = (form: BundleForm): string => formUid({ id: form.id, parent_id: form.lineageId, form_uid: null, canonical_json: form.definition });

function draftVersionOf(version: string): string {
  const base = version.replace(/-draft$/, '');
  return /^\d+\.\d+\.\d+/.test(base) ? `${base}-draft` : '0.1.0-draft';
}

const formKey = (id: string) => `form:${id}`;
const templateKey = (id: string) => `template:${id}`;
const queryKey = (qualifiedName: string) => `stored-query:${qualifiedName}`;
const widgetKey = (id: string) => `widget:${id}`;
/** The forms a widget's actions open: its documents' form and the one they are taken over into. */
const widgetFormIds = (configuration: unknown): string[] => {
  const actions = isRecord(configuration) && isRecord(configuration.actions) ? configuration.actions : {};
  return [actions.formId, isRecord(actions.take) ? actions.take.formId : undefined].filter((id): id is string => typeof id === 'string' && id !== '');
};
const withWidgetForms = (configuration: Record<string, unknown>, forms: Map<string, string>): Record<string, unknown> => {
  if (!widgetFormIds(configuration).length) return configuration;
  const actions = configuration.actions as Record<string, unknown>;
  const mapped = <T extends Record<string, unknown>>(entry: T): T => ({ ...entry, formId: forms.get(entry.formId as string) ?? entry.formId });
  return { ...configuration, actions: { ...mapped(actions), ...(isRecord(actions.take) ? { take: mapped(actions.take) } : {}) } };
};
const codeKey = (packageName: string, name: string) => `code-function:${packageName}.${name}`;
const terminologyKey = (providerId: string, terminologyId: string) => `terminology:${providerId}:${terminologyId}`;
export const terminologyRefKey = (option: { providerId: string; bindingId?: string; namespace?: string; bindingVersion?: string; namespaceVersion?: string }) =>
  `terminology-reference:${option.providerId}|${option.bindingId || option.namespace || ''}|${option.bindingVersion || option.namespaceVersion || ''}`;
const connectorKey = (id: string) => `script-connector:${id}`;

/** Everything an item needs, directly or through others, and itself. */
function reachable(dependencies: BundleDependency[], from: string): Set<string> {
  const found = new Set([from]);
  for (const key of found) for (const edge of dependencies) if (edge.from === key) found.add(edge.to); // grows while it is walked
  return found;
}

function sameConcepts(a: TerminologyConcept[], b: TerminologyConcept[]): boolean {
  const normalize = (list: TerminologyConcept[]) => stableStringify([...list]
    .map((concept) => ({ code: concept.code, display: concept.display ?? null, definition: concept.definition ?? null, active: concept.active !== false }))
    .sort((x, y) => x.code.localeCompare(y.code)));
  return normalize(a) === normalize(b);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** The published versions before this one, the latest first. */
async function versionsBefore(form: FormRow, deps: BundleDeps): Promise<FormRow[]> {
  const uid = formUid(form);
  const seen = new Set<string>();
  return (await deps.findVersions(form.id, uid))
    .filter((row) => ['published', 'archived'].includes(row.status) && formUid(row) === uid && compareVersions(row.version, form.version) < 0)
    .sort((a, b) => compareVersions(b.version, a.version))
    .filter((row) => {
      // The same version can be here twice, in two lineages.
      const same = `${row.version}|${row.content_checksum ?? row.id}`;
      return !seen.has(same) && Boolean(seen.add(same));
    });
}

/** Whether everything a version refers to is still here. */
async function isComplete(row: FormRow, deps: BundleDeps, seen = new Set<string>()): Promise<boolean> {
  if (seen.has(row.id)) return true;
  seen.add(row.id);
  const ids = localReferences(row.canonical_json as Record<string, any>);
  const widgets = await Promise.all(ids.widgets.map((id) => deps.findWidget(id)));
  const queries = await Promise.all([...ids.queries, ...widgets.flatMap((widget) => widget?.aqlFunctionId ?? [])].map((id) => deps.findAqlFunction(id)));
  const forms = await Promise.all([
    ...ids.forms.map((id) => deps.findForm(id)), ...widgets.flatMap((widget) => widgetFormIds(widget?.configuration)).map((id) => deps.findWidgetForm(id)),
  ]);
  if ([...widgets, ...queries, ...forms].some((found) => !found)) return false;
  for (const form of forms) if (!await isComplete(form!, deps, seen)) return false;
  return true;
}

export async function exportFormBundle(formId: string, deps: BundleDeps = defaultBundleDeps, { earlierVersions = false } = {}): Promise<FormBundle> {
  const root = await deps.findForm(formId);
  if (!root) throw new HttpError(404, 'Form not found');

  const warnings: string[] = [];
  const dependencies: BundleDependency[] = [];
  const addDependency = (from: string, to: string) => {
    if (!dependencies.some((edge) => edge.from === from && edge.to === to)) dependencies.push({ from, to });
  };

  const forms = new Map<string, BundleForm>();
  const templateIds = new Map<string, string>(); // templateId -> version declared by the form
  const aqlIds = new Set<string>();
  const widgetIds = new Set<string>();
  const widgetForms = new Map<string, string>();
  const codePackages = new Set<string>();
  const connectors = new Set<string>();
  const terminologyOptionsByForm: Array<{ from: string; option: any }> = [];

  // Depth-first over embedded forms; `forms` doubles as the visited set, so
  // a Composition that (directly or through a nested one) embeds itself is
  // exported exactly once and the walk terminates.
  const collect = async (start: FormRow, earlier: boolean) => {
    const pending: string[] = [start.id];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (forms.has(id)) continue;
      const row = id === start.id ? start : await deps.findForm(id);
      if (!row) throw new HttpError(422, t('Export nicht möglich: eingebettetes Formular {id} existiert nicht.', { id }), { code: 'BUNDLE_SUBFORM_MISSING' });
      const definition = migrateCanonicalFormToV1({ ...(row.canonical_json as any), id: row.id }, row.id) as Record<string, any>;
      // How this installation got the form means nothing elsewhere.
      const { [BUNDLE_ORIGIN_EXTENSION_KEY]: _origin, ...extensions } = definition.extensions;
      definition.extensions = extensions;
      const key = formKey(row.id);
      const blocks = compositionBlocks(definition);
      const isComposition = Boolean(definition.extensions?.[COMPOSITION_EXTENSION_KEY]);
      forms.set(id, {
        key,
        id: row.id,
        lineageId: formUid(row),
        name: row.name,
        version: row.version,
        status: row.status,
        ...(row.content_checksum ? { contentChecksum: row.content_checksum } : {}),
        ...(earlier ? { earlier: true as const, ...(row.createdAt ? { createdAt: row.createdAt.toISOString() } : {}) } : {}),
        isComposition,
        definition,
      });

      for (const block of blocks) {
        if (block?.type === 'form' && typeof block.formId === 'string') {
          addDependency(key, formKey(block.formId));
          if (!forms.has(block.formId)) pending.push(block.formId);
        }
        if (block?.type === 'data') {
          if (typeof block.widgetId === 'string' && block.widgetId) {
            addDependency(key, widgetKey(block.widgetId));
            const targetIds = widgetIds.has(block.widgetId) ? [] : widgetFormIds((await deps.findWidget(block.widgetId))?.configuration);
            widgetIds.add(block.widgetId);
            for (const targetId of targetIds) {
              const target = await deps.findWidgetForm(targetId);
              if (!target) throw new HttpError(422, t('Export nicht möglich: Zielformular {targetId} eines Widgets existiert nicht.', { targetId }), { code: 'BUNDLE_SUBFORM_MISSING' });
              widgetForms.set(targetId, target.id);
              addDependency(widgetKey(block.widgetId), formKey(target.id));
              if (!forms.has(target.id)) pending.push(target.id);
            }
          }
          else if (typeof block.aqlFunctionId === 'string' && block.aqlFunctionId) { aqlIds.add(block.aqlFunctionId); addDependency(key, `aql-id:${block.aqlFunctionId}`); }
        }
      }
      for (const template of Array.isArray(definition.sourceTemplates) ? definition.sourceTemplates : []) {
        if (typeof template?.id !== 'string' || !template.id) continue;
        if (!templateIds.has(template.id)) templateIds.set(template.id, typeof template.version === 'string' ? template.version : '');
        addDependency(key, templateKey(template.id));
      }
      const imports = getFormFunctionImportConfiguration(definition as any);
      for (const aqlId of imports.aqlFunctionIds) { aqlIds.add(aqlId); addDependency(key, `aql-id:${aqlId}`); }
      for (const pkg of imports.codePackages) { codePackages.add(pkg); addDependency(key, `code-package:${pkg}`); }
      for (const operationId of getFormScriptConnectorConfiguration(definition as any).allowedOperations) {
        connectors.add(operationId);
        addDependency(key, connectorKey(operationId));
      }
      for (const option of terminologyOptions(definition)) terminologyOptionsByForm.push({ from: key, option });
    }
  };
  await collect(root, false);
  for (const row of earlierVersions ? await versionsBefore(root, deps) : []) {
    if (await isComplete(row, deps)) await collect(row, true);
    else warnings.push(t('Version {version} ist nicht im Paket. Teile, die sie verwendet, gibt es hier nicht mehr.', { version: row.version }));
  }

  // Widgets -> their stored queries.
  const widgets: BundleWidget[] = [];
  const widgetQueryIds = new Map<string, string>();
  for (const id of [...widgetIds].sort()) {
    const widget = await deps.findWidget(id);
    if (!widget) throw new HttpError(422, t('Export nicht möglich: Widget {id} existiert nicht.', { id }), { code: 'BUNDLE_WIDGET_MISSING' });
    aqlIds.add(widget.aqlFunctionId);
    widgetQueryIds.set(id, widget.aqlFunctionId);
    widgets.push({ key: widgetKey(id), id, name: widget.name, description: widget.description || '', storedQuery: '', configuration: withWidgetForms(isRecord(widget.configuration) ? widget.configuration : {}, widgetForms) });
  }

  // Stored queries: EHRbase is the source of truth, the local row a cache.
  let remoteQueries: Array<{ name: string; q: string; version: string }> | undefined;
  try { remoteQueries = await deps.listStoredQueries(); }
  catch { warnings.push(t('EHRbase-Stored-Queries nicht abrufbar - AQL-Text stammt aus dem lokalen Cache.')); }
  const storedQueries: BundleStoredQuery[] = [];
  const queryKeyByAqlId = new Map<string, string>();
  for (const id of [...aqlIds].sort()) {
    const record = await deps.findAqlFunction(id);
    if (!record) throw new HttpError(422, t('Export nicht möglich: AQL-Funktion {id} existiert nicht.', { id }), { code: 'BUNDLE_AQL_MISSING' });
    const qualifiedName = ehrbaseQueryName(record.packageName, record.name);
    const remote = remoteQueries
      ?.filter((query) => query.name === qualifiedName)
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
    if (remoteQueries && !remote) warnings.push(t('Stored Query {qualifiedName} fehlt auf EHRbase - AQL-Text stammt aus dem lokalen Cache.', { qualifiedName }));
    const key = queryKey(qualifiedName);
    queryKeyByAqlId.set(id, key);
    storedQueries.push({
      key, id, qualifiedName, packageName: record.packageName, name: record.name,
      version: remote?.version || record.ehrbaseVersion || '',
      query: remote?.q || record.query,
      description: record.description || '',
      parameters: isRecord(record.parameters) ? record.parameters : {},
      autoload: record.autoload,
    });
  }
  for (const widget of widgets) {
    widget.storedQuery = queryKeyByAqlId.get(widgetQueryIds.get(widget.id)!)!;
    addDependency(widget.key, widget.storedQuery);
  }

  // Code functions: a form imports whole packages.
  const codeFunctions: BundleCodeFunction[] = (await deps.listCodeFunctionsInPackages([...codePackages].sort()))
    .map((record) => ({ key: codeKey(record.packageName, record.name), packageName: record.packageName, name: record.name, description: record.description || '', source: record.source }))
    .sort((a, b) => a.key.localeCompare(b.key));

  // Templates: WebTemplate + OPT from EHRbase (two GETs per template).
  const templates: BundleTemplate[] = [];
  for (const [templateId, declaredVersion] of [...templateIds.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let webTemplate: unknown = null;
    let opt: string | null = null;
    try { webTemplate = await deps.getWebTemplate(templateId); }
    catch { warnings.push(t('WebTemplate {templateId} nicht abrufbar - nur Referenz im Paket.', { templateId })); }
    try { opt = await deps.getTemplateOpt(templateId); }
    catch { warnings.push(t('OPT {templateId} nicht abrufbar - Zielsystem muss das Template bereits haben.', { templateId })); }
    const version = (isRecord(webTemplate) && typeof webTemplate.semVer === 'string' && webTemplate.semVer) || declaredVersion || '';
    templates.push({ key: templateKey(templateId), templateId, version, webTemplate, opt });
  }

  // Terminologies: self-authored (manage-capable provider lists it) -> full
  // content; anything else (ICD-10-GM, SNOMED, LOINC on a terminology
  // server) -> a reference the target must already resolve.
  const terminologies = new Map<string, BundleLocalTerminology>();
  const terminologyRefs = new Map<string, BundleTerminologyReference>();
  const managedByProvider = new Map<string, Awaited<ReturnType<NonNullable<TerminologyProvider['manage']>['listTerminologies']>>>();
  for (const { from, option } of terminologyOptionsByForm) {
    const provider = deps.getTerminologyProvider(option.providerId);
    let managed = managedByProvider.get(option.providerId);
    if (provider?.manage && !managed) {
      try { managed = await provider.manage.listTerminologies(); }
      catch { managed = []; warnings.push(t('Terminologien von {providerId} nicht abrufbar - nur Referenzen im Paket.', { providerId: option.providerId })); }
      managedByProvider.set(option.providerId, managed);
    }
    const summary = managed?.find((entry) => (option.bindingId && entry.bindingId === option.bindingId) || (option.namespace && entry.namespace === option.namespace));
    if (provider?.manage && summary) {
      const key = terminologyKey(option.providerId, summary.terminologyId);
      if (!terminologies.has(key)) {
        terminologies.set(key, {
          key, providerId: option.providerId, terminologyId: summary.terminologyId, label: summary.label, status: summary.status,
          bindingId: summary.bindingId, ...(summary.bindingVersion ? { bindingVersion: summary.bindingVersion } : {}), ...(summary.namespace ? { namespace: summary.namespace } : {}),
          concepts: (await provider.manage.listConcepts(summary.terminologyId)).map((concept) => ({ ...concept })),
        });
      }
      addDependency(from, key);
      continue;
    }
    const key = terminologyRefKey(option);
    const mandatory = !option.validationPolicy || option.validationPolicy === 'required';
    if (mandatory) delete terminologyRefs.get(key)?.optional;
    if (!terminologyRefs.has(key)) {
      terminologyRefs.set(key, {
        key, providerId: option.providerId, label: typeof option.label === 'string' ? option.label : option.id || option.providerId,
        ...(option.bindingId ? { bindingId: option.bindingId } : {}), ...(option.bindingVersion ? { bindingVersion: option.bindingVersion } : {}),
        ...(option.namespace ? { namespace: option.namespace } : {}), ...(option.namespaceVersion ? { namespaceVersion: option.namespaceVersion } : {}),
        ...(mandatory ? {} : { optional: true }),
      });
    }
    addDependency(from, key);
  }

  const scriptConnectors: BundleScriptConnector[] = [...connectors].sort().map((operationId) => ({
    key: connectorKey(operationId), operationId, label: deps.getScriptConnector(operationId)?.label || operationId,
  }));

  // Resolve placeholder dependency targets (aql ids, code packages) to item keys.
  const resolvedDependencies: BundleDependency[] = [];
  for (const edge of dependencies) {
    const targets = edge.to.startsWith('aql-id:')
      ? [queryKeyByAqlId.get(edge.to.slice('aql-id:'.length))!]
      : edge.to.startsWith('code-package:')
        ? codeFunctions.filter((fn) => fn.packageName === edge.to.slice('code-package:'.length)).map((fn) => fn.key)
        : [edge.to];
    for (const to of targets) if (to && !resolvedDependencies.some((d) => d.from === edge.from && d.to === to)) resolvedDependencies.push({ from: edge.from, to });
  }

  const formList = [...forms.values()];
  const content: FormBundle['content'] = {
    forms: formList,
    templates,
    storedQueries,
    widgets,
    codeFunctions,
    terminologies: [...terminologies.values()].sort((a, b) => a.key.localeCompare(b.key)),
    terminologyReferences: [...terminologyRefs.values()].sort((a, b) => a.key.localeCompare(b.key)),
    scriptConnectors,
  };

  const current = reachable(resolvedDependencies, formKey(root.id));
  const item = (type: BundleItemType, entry: any, id: string, name: string, version: string, embedded = true): BundleManifestItem =>
    ({ key: entry.key, type, id, name, version, checksum: checksumOf(entry), embedded, ...(current.has(entry.key) ? {} : { earlier: true }) });
  const items: BundleManifestItem[] = [
    ...content.forms.map((form) => item(form.isComposition ? 'composition' : 'form', form, form.id, form.name, form.version)),
    ...content.templates.map((template) => item('template', template, template.templateId, template.templateId, template.version, Boolean(template.opt || template.webTemplate))),
    ...content.storedQueries.map((query) => item('stored-query', query, query.qualifiedName, query.qualifiedName, query.version)),
    ...content.widgets.map((widget) => item('widget', widget, widget.id, widget.name, '')),
    ...content.codeFunctions.map((fn) => item('code-function', fn, `${fn.packageName}.${fn.name}`, `${fn.packageName}.${fn.name}`, '')),
    ...content.terminologies.map((terminology) => item('terminology', terminology, terminology.terminologyId, terminology.label, terminology.bindingVersion || '')),
    ...content.terminologyReferences.map((ref) => item('terminology-reference', ref, ref.bindingId || ref.namespace || ref.providerId, ref.label, ref.bindingVersion || ref.namespaceVersion || '', false)),
    ...content.scriptConnectors.map((connector) => item('script-connector', connector, connector.operationId, connector.label, '', false)),
  ];

  const rootForm = forms.get(root.id)!;
  const manifest: BundleManifest = {
    format: FORM_BUNDLE_FORMAT,
    bundleId: deps.newId(),
    name: rootForm.name,
    version: rootForm.version,
    description: typeof rootForm.definition.settings?.description === 'string' ? rootForm.definition.settings.description : '',
    createdAt: deps.now().toISOString(),
    source: { instance: deps.sourceInstance(), application: 'onEHR', formId: rootForm.id, lineageId: rootForm.lineageId },
    root: rootForm.key,
    items,
    dependencies: resolvedDependencies,
    requirements: {
      scriptConnectors: scriptConnectors.map((connector) => connector.operationId),
      terminologyProviders: [...new Set([...content.terminologies, ...content.terminologyReferences].map((entry) => entry.providerId))].sort(),
      externalTerminologies: content.terminologyReferences.map((ref) => ({
        providerId: ref.providerId,
        ...(ref.namespace ? { system: ref.namespace } : {}),
        ...(ref.bindingId ? { valueSet: ref.bindingId } : {}),
        ...((ref.bindingVersion || ref.namespaceVersion) ? { version: ref.bindingVersion || ref.namespaceVersion } : {}),
      })),
    },
  };

  return { bundleVersion: formList.some((form) => form.earlier) ? FORM_BUNDLE_HISTORY_VERSION : FORM_BUNDLE_VERSION, manifest, content, warnings };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const CONTENT_LISTS = ['forms', 'templates', 'storedQueries', 'widgets', 'codeFunctions', 'terminologies', 'terminologyReferences', 'scriptConnectors'] as const;

/** Structural checks + checksum verification. Returns a list of errors (empty = valid). */
export function validateFormBundle(input: unknown): { bundle?: FormBundle; errors: string[] } {
  if (!isRecord(input) || !FORM_BUNDLE_VERSIONS.includes(input.bundleVersion)) return { errors: [t('Kein Formular-Paket (bundleVersion {versions} erwartet).', { versions: FORM_BUNDLE_VERSIONS.join(', ') })] };
  const errors: string[] = [];
  const manifest = input.manifest;
  const content = input.content;
  if (!isRecord(manifest) || manifest.format !== FORM_BUNDLE_FORMAT) errors.push(t('Manifest fehlt oder hat ein unbekanntes Format.'));
  if (!isRecord(content)) errors.push(t('Inhalt (content) fehlt.'));
  if (errors.length > 0) return { errors };
  for (const list of CONTENT_LISTS) if (!Array.isArray((content as any)[list])) errors.push(t('content.{list} fehlt.', { list }));
  if (!Array.isArray((manifest as any).items)) errors.push(t('manifest.items fehlt.'));
  const dependencies = (manifest as any).dependencies;
  if (!Array.isArray(dependencies) || !dependencies.every((edge) => typeof edge?.from === 'string' && typeof edge.to === 'string')) errors.push(t('manifest.dependencies fehlt oder ist unvollständig.'));
  if (errors.length > 0) return { errors };

  const entries = new Map<string, any>();
  for (const list of CONTENT_LISTS) {
    for (const entry of (content as any)[list]) {
      if (!isRecord(entry) || typeof entry.key !== 'string') { errors.push(t('content.{list} enthält einen Eintrag ohne key.', { list })); continue; }
      if (entries.has(entry.key)) errors.push(t('Doppelter Eintrag {key}.', { key: entry.key }));
      entries.set(entry.key, entry);
    }
  }
  for (const item of (manifest as any).items as any[]) {
    const entry = entries.get(item?.key);
    if (!entry) { errors.push(t('Manifest-Eintrag {key} hat keinen Inhalt.', { key: item?.key })); continue; }
    if (item.checksum !== checksumOf(entry)) errors.push(t('Prüfsumme von {key} stimmt nicht - Paket wurde verändert oder ist beschädigt.', { key: item.key }));
  }
  if (entries.size !== (manifest as any).items.length) errors.push(t('Manifest und Inhalt passen nicht zusammen.'));
  const rootKey = (manifest as any).root;
  const rootEntry = entries.get(rootKey);
  if (!rootEntry || !(content as any).forms.includes(rootEntry)) errors.push(t('Wurzel-Formular des Pakets fehlt.'));
  for (const form of (content as any).forms as any[]) {
    if (!isRecord(form.definition) || typeof form.id !== 'string' || (form.earlier && !/^\d+\.\d+\.\d+$/.test(form.version))) errors.push(t('Formular {key} ist unvollständig.', { key: form.key }));
  }
  const current = reachable(dependencies, rootKey);
  if ((content as any).forms.some((form: any) => form.earlier && (input.bundleVersion !== FORM_BUNDLE_HISTORY_VERSION || current.has(form.key)))) errors.push(t('Das aktuelle Formular und seine früheren Versionen sind im Paket nicht sauber getrennt.'));
  for (const widget of (content as any).widgets as any[]) {
    if (!entries.has(widget.storedQuery)) errors.push(t('Widget {key} verweist auf fehlende Stored Query {storedQuery}.', { key: widget.key, storedQuery: widget.storedQuery }));
    for (const target of widgetFormIds(widget.configuration)) if (!(content as any).forms.some((form: any) => form.id === target)) errors.push(t('Widget {key} verweist auf ein fehlendes Formular {target}.', { key: widget.key, target }));
  }
  return errors.length > 0 ? { errors } : { bundle: input as unknown as FormBundle, errors };
}

// ---------------------------------------------------------------------------
// Plan (dry run)
// ---------------------------------------------------------------------------

/** Import order: terminology -> templates -> stored queries -> widgets ->
 * scripts -> sub-forms (leaves first) -> root form. A widget with actions
 * follows the form it opens and precedes the compositions using it. */
function importOrder(bundle: FormBundle): string[] {
  const { content, manifest } = bundle;
  const formOrder: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  const formKeys = new Set(content.forms.map((form) => form.key));
  const children = (key: string) => manifest.dependencies.filter((edge) => edge.from === key && formKeys.has(edge.to)).map((edge) => edge.to);
  const visit = (key: string) => {
    if (done.has(key) || visiting.has(key)) return; // visiting = cycle, ids are pre-assigned so order is irrelevant there
    visiting.add(key);
    for (const child of children(key)) visit(child);
    visiting.delete(key);
    done.add(key);
    formOrder.push(key);
  };
  for (const form of content.forms) if (form.key !== manifest.root) visit(form.key);
  visit(manifest.root);
  const withoutRoot = formOrder.filter((key) => key !== manifest.root);
  const compositions = new Set(content.forms.filter((form) => form.isComposition).map((form) => form.key));
  const withForm = new Set(content.widgets.filter((widget) => widgetFormIds(widget.configuration).length).map((widget) => widget.key));
  return [
    ...content.terminologies.map((entry) => entry.key),
    ...content.terminologyReferences.map((entry) => entry.key),
    ...content.templates.map((entry) => entry.key),
    ...content.storedQueries.map((entry) => entry.key),
    ...content.widgets.filter((entry) => !withForm.has(entry.key)).map((entry) => entry.key),
    ...content.codeFunctions.map((entry) => entry.key),
    ...content.scriptConnectors.map((entry) => entry.key),
    ...(withForm.size ? [...withoutRoot.filter((key) => !compositions.has(key)), ...withForm, ...withoutRoot.filter((key) => compositions.has(key))] : withoutRoot),
    manifest.root,
  ];
}

const leftOut = (name: string) => t('Wird ausgelassen, weil „{name}“ hier nicht verfügbar ist. Nur frühere Versionen brauchen das.', { name });

const compareVersions = (a: string, b: string): number => a.replace(/-draft$/, '').localeCompare(b.replace(/-draft$/, ''), undefined, { numeric: true });

/** Why creating this widget here would fail, halfway through the import. */
function widgetProblem(widget: BundleWidget, target: { query: string; disabled: boolean } | undefined): string | undefined {
  if (!target) return undefined; // EHRbase unreachable, already blocking
  if (target.disabled) return t('Die AQL-Funktion dieses Widgets ist hier deaktiviert. Bitte zuerst aktivieren.');
  try { assertWidgetConfiguration(widget.configuration, target.query); return undefined; }
  catch (error) { return t('Das Widget passt nicht zur hier vorhandenen Stored Query, es fehlen Spalten oder Angaben: {message}', { message: (error as Error).message }); }
}

function sameWidgetConfiguration(a: unknown, b: unknown): boolean {
  // Persistence fills defaults and omits disabled actions. Compare the same
  // representation on both sides so a second import reuses the saved widget.
  try { return stableStringify(normalizeWidgetConfiguration(a)) === stableStringify(normalizeWidgetConfiguration(b)); }
  catch { return false; }
}

export async function planFormBundleImport(input: unknown, deps: BundleDeps = defaultBundleDeps): Promise<BundlePlan> {
  const { bundle, errors } = validateFormBundle(input);
  if (!bundle) {
    const manifest = isRecord(input) && isRecord(input.manifest) ? input.manifest : {};
    return {
      valid: false,
      bundle: { bundleId: String(manifest.bundleId || ''), name: String(manifest.name || ''), version: String(manifest.version || ''), description: String(manifest.description || ''), createdAt: String(manifest.createdAt || ''), source: manifest.source as any },
      entries: [], summary: { create: 0, reuse: 0, conflict: 0, reference: 0, blocking: errors.length }, order: [], errors,
    };
  }

  const { manifest, content } = bundle;
  const itemOf = new Map(manifest.items.map((item) => [item.key, item]));
  const entries = new Map<string, BundlePlanEntry>();
  const put = (key: string, type: BundleItemType, name: string, version: string, action: PlanAction, message: string, extra: Partial<BundlePlanEntry> = {}) => {
    entries.set(key, { key, type, name, version, action, blocking: false, message, ...extra });
  };
  const planErrors: string[] = [];

  // Terminologies
  for (const terminology of content.terminologies) {
    const provider = deps.getTerminologyProvider(terminology.providerId);
    if (!provider?.manage) {
      put(terminology.key, 'terminology', terminology.label, terminology.bindingVersion || '', 'conflict',
        t('Terminologie-Anbieter "{providerId}" ist hier nicht verfügbar - die Terminologie kann nicht angelegt werden, Codesuche des Feldes funktioniert erst nach Installation des Anbieters.', { providerId: terminology.providerId }));
      continue;
    }
    let existing;
    try { existing = (await provider.manage.listTerminologies()).find((entry) => entry.terminologyId === terminology.terminologyId); }
    catch (error: any) { put(terminology.key, 'terminology', terminology.label, '', 'conflict', t('Terminologie-Anbieter nicht erreichbar: {message}', { message: error?.message || t('Fehler') }), { blocking: true }); continue; }
    if (!existing) {
      put(terminology.key, 'terminology', terminology.label, terminology.bindingVersion || '', 'create', t('Wird mit {count} Konzepten angelegt{value}.', { count: terminology.concepts.length, value: terminology.status === 'published' ? t(' und veröffentlicht') : '' }));
      continue;
    }
    const concepts = await provider.manage.listConcepts(existing.terminologyId);
    if (sameConcepts(concepts, terminology.concepts)) put(terminology.key, 'terminology', terminology.label, existing.bindingVersion || '', 'reuse', t('Identische Terminologie vorhanden - wird verwendet.'), { targetId: existing.terminologyId });
    else put(terminology.key, 'terminology', terminology.label, existing.bindingVersion || '', 'conflict', t('Terminologie mit gleicher ID, aber anderem Inhalt vorhanden - die vorhandene wird verwendet, nichts wird überschrieben.'), { targetId: existing.terminologyId });
  }

  // Reference terminologies
  for (const ref of content.terminologyReferences) {
    const provider = deps.getTerminologyProvider(ref.providerId);
    const version = ref.bindingVersion || ref.namespaceVersion || '';
    const later = t('Die Formulare funktionieren auch ohne. Codes werden dann von Hand eingegeben und nicht geprüft.');
    if (!provider && ref.optional) {
      put(ref.key, 'terminology-reference', ref.label, version, 'reference', t('Optional. Der Anbieter "{providerId}" ist hier nicht installiert. {later}', { providerId: ref.providerId, later }));
      continue;
    }
    if (!provider) {
      put(ref.key, 'terminology-reference', ref.label, version, 'conflict', t('Referenz-Terminologie benötigt den Anbieter "{providerId}", der hier nicht installiert ist.', { providerId: ref.providerId }));
      continue;
    }
    let found: boolean | undefined;
    if (provider.discover && ref.bindingId) {
      try { found = Boolean(await provider.discover.getBinding(ref.bindingId, ref.bindingVersion)); } catch { found = undefined; }
    }
    if (found === false && ref.optional) put(ref.key, 'terminology-reference', ref.label, version, 'reference', t('Optional, hier noch nicht vorhanden. {later} Unter „Terminologien“ lässt sie sich jederzeit hochladen.', { later }));
    else if (found === false) put(ref.key, 'terminology-reference', ref.label, version, 'conflict', t('Value Set {bindingId}{value} ist auf dem Terminologieserver nicht vorhanden. Codes werden erst angenommen, wenn es unter „Terminologien“ hochgeladen ist.', { bindingId: ref.bindingId, value: version ? ` (${version})` : '' }));
    else put(ref.key, 'terminology-reference', ref.label, version, 'reference', found ? t('Auf dem Terminologieserver vorhanden.') : t('Referenz - wird nicht importiert, muss vom Terminologieserver bereitgestellt werden.'));
  }

  // Templates
  let remoteTemplates: Array<{ template_id: string; version?: string }> | undefined;
  if (content.templates.length > 0) {
    try { remoteTemplates = await deps.listRemoteTemplates(); }
    catch (error: any) { planErrors.push(t('EHRbase nicht erreichbar (Templates): {message}', { message: error?.message || t('Fehler') })); }
  }
  for (const template of content.templates) {
    if (!remoteTemplates) { put(template.key, 'template', template.templateId, template.version, 'conflict', t('EHRbase nicht erreichbar - Template kann nicht geprüft werden.'), { blocking: true }); continue; }
    const remote = remoteTemplates.find((entry) => entry.template_id === template.templateId);
    const local = await deps.findLocalTemplate(template.templateId);
    if (remote) {
      const versionDiffers = Boolean(remote.version && template.version && remote.version !== template.version);
      if (versionDiffers) put(template.key, 'template', template.templateId, template.version, 'conflict', t('Template existiert in Version {version} (Paket: {version2}) - das vorhandene wird verwendet.', { version: remote.version, version2: template.version }), { targetId: template.templateId });
      else put(template.key, 'template', template.templateId, template.version, 'reuse', local ? t('Template vorhanden.') : t('Template auf EHRbase vorhanden - wird lokal registriert.'), { targetId: template.templateId });
      continue;
    }
    if (!template.opt) put(template.key, 'template', template.templateId, template.version, 'conflict', t('Template fehlt auf EHRbase und das Paket enthält kein OPT.'), { blocking: true });
    else put(template.key, 'template', template.templateId, template.version, 'create', t('OPT wird auf EHRbase hochgeladen und lokal registriert.'));
  }

  // Stored queries
  let remoteQueries: Array<{ name: string; q: string; version: string }> | undefined;
  if (content.storedQueries.length > 0) {
    try { remoteQueries = await deps.listStoredQueries(); }
    catch (error: any) { planErrors.push(t('EHRbase nicht erreichbar (Stored Queries): {message}', { message: error?.message || t('Fehler') })); }
  }
  /** What a widget created by this import will run on. */
  const widgetQueries = new Map<string, { query: string; disabled: boolean }>();
  for (const query of content.storedQueries) {
    if (!remoteQueries) { put(query.key, 'stored-query', query.qualifiedName, query.version, 'conflict', t('EHRbase nicht erreichbar - Stored Query kann nicht geprüft werden.'), { blocking: true }); continue; }
    const remote = remoteQueries.filter((entry) => entry.name === query.qualifiedName)
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
    const local = await deps.findAqlFunctionByName(query.packageName, query.name);
    if (local) widgetQueries.set(query.key, { query: local.query, disabled: local.enabled === false });
    else widgetQueries.set(query.key, { query: remote?.q ?? query.query, disabled: false });
    if (local?.enabled === false) put(query.key, 'stored-query', query.qualifiedName, remote?.version || query.version, 'conflict', t('Die AQL-Funktion ist hier vorhanden, aber deaktiviert. Sie bleibt es und liefert keine Daten.'), { targetId: local.id });
    else if (!remote) put(query.key, 'stored-query', query.qualifiedName, query.version, 'create', t('Wird als Stored Query auf EHRbase definiert.'));
    else if (remote.q.trim() === query.query.trim()) put(query.key, 'stored-query', query.qualifiedName, remote.version, 'reuse', t('Identische Stored Query vorhanden.'), { ...(local ? { targetId: local.id } : {}) });
    else put(query.key, 'stored-query', query.qualifiedName, remote.version, 'conflict', t('Stored Query existiert mit anderem AQL (Version {version}) - die vorhandene wird verwendet, nichts wird überschrieben.', { version: remote.version }), { ...(local ? { targetId: local.id } : {}) });
  }

  // Code functions
  for (const fn of content.codeFunctions) {
    const name = `${fn.packageName}.${fn.name}`;
    const existing = await deps.findCodeFunction(fn.packageName, fn.name);
    if (!existing) put(fn.key, 'code-function', name, '', 'create', t('Wird angelegt.'));
    else if (existing.enabled === false) put(fn.key, 'code-function', name, '', 'conflict', t('Funktion ist hier vorhanden, aber deaktiviert. Sie bleibt es und steht dem Formular nicht zur Verfügung.'), { ...(existing.id ? { targetId: existing.id } : {}) });
    else if (existing.source.trim() === fn.source.trim()) put(fn.key, 'code-function', name, '', 'reuse', t('Identischer Code vorhanden.'), { ...(existing.id ? { targetId: existing.id } : {}) });
    else put(fn.key, 'code-function', name, '', 'conflict', t('Funktion existiert mit anderem Code - die vorhandene wird verwendet, nichts wird überschrieben.'), { ...(existing.id ? { targetId: existing.id } : {}) });
  }

  // Script connectors (plugin operations - reference only)
  for (const connector of content.scriptConnectors) {
    if (deps.getScriptConnector(connector.operationId)) put(connector.key, 'script-connector', connector.label, '', 'reference', t('Script-Connector verfügbar.'));
    else put(connector.key, 'script-connector', connector.label, '', 'conflict', t('Script-Connector "{operationId}" fehlt - das zugehörige Plugin muss zuerst installiert werden.', { operationId: connector.operationId }), { blocking: true });
  }

  // Forms: use the version that is already here, otherwise create a draft - in
  // the lineage of the same form when there is one ("new version"), else in a
  // new lineage. Never touches an existing row. A form is recognised by its ID,
  // which it keeps from one installation to the next.
  const originOf = (row: FormRow): BundleOrigin => (row.canonical_json as any)?.extensions?.[BUNDLE_ORIGIN_EXTENSION_KEY] ?? {};
  const candidates = await Promise.all(content.forms.filter((form) => !form.earlier).map(async (form) => {
    const previous = (await deps.findVersions(form.id, uidOf(form))).filter((row) => row.status !== 'deleted');
    // A draft made from the published version still names the same origin, so
    // the published one goes first. Archived versions cannot be embedded.
    const matching = previous.filter((row) => originOf(row).checksum === itemOf.get(form.key)!.checksum
      || (row.content_checksum && row.content_checksum === form.contentChecksum && [row.version, originOf(row).sourceVersion].includes(form.version)));
    const identical = matching.find((row) => row.status === 'published') || matching.find((row) => row.status === 'draft');
    const own = identical || previous.find((row) => row.id === form.id || originOf(row).sourceFormId === form.id);
    return { form, previous, identical, lineage: own && formLineageId(own) };
  }));
  // A package may contain two versions of one form. In one lineage, publishing
  // one would archive the other, so each keeps a lineage of its own.
  const claimed = new Set(candidates.flatMap(({ lineage }) => lineage ?? []));
  for (const { form, previous, identical, ...own } of candidates) {
    const type: BundleItemType = form.isComposition ? 'composition' : 'form';
    if (identical) { put(form.key, type, form.name, identical.version, 'reuse', t('Bereits vorhanden ({status}, {version}) - wird verwendet.', { status: identical.status, version: identical.version }), { targetId: identical.id }); continue; }
    const lineage = own.lineage ?? previous.map(formLineageId).find((id) => !claimed.has(id));
    if (!lineage) { put(form.key, type, form.name, form.version, 'create', t('Wird als Entwurf angelegt.')); continue; }
    claimed.add(lineage);
    const newer = previous.filter((row) => formLineageId(row) === lineage).map((row) => originOf(row).sourceVersion ?? row.version)
      .filter((version) => compareVersions(version, form.version) > 0).sort(compareVersions).at(-1);
    put(form.key, type, form.name, form.version, 'create',
      t('Neue Version als Entwurf in der bestehenden Formularlinie.{value}', { value: newer ? t(' Achtung: Hier gibt es bereits die neuere Version {newer}.', { newer }) : '' }), { targetLineageId: lineage });
  }

  // Earlier versions join the lineage of their form. One that is here with the
  // same content stays as it is, drafts aside: nobody can look up a form in one.
  const lineages = new Map<string, Pick<BundlePlanEntry, 'targetLineageId' | 'lineOf'>>();
  for (const { form, identical } of candidates) {
    const targetLineageId = identical ? formLineageId(identical) : entries.get(form.key)!.targetLineageId;
    if (!lineages.has(uidOf(form))) lineages.set(uidOf(form), targetLineageId ? { targetLineageId } : { lineOf: form.key });
  }
  for (const form of content.forms.filter((entry) => entry.earlier)) {
    const type: BundleItemType = form.isComposition ? 'composition' : 'form';
    const previous = (await deps.findVersions(form.id, uidOf(form))).filter((row) => ['published', 'archived'].includes(row.status));
    const same = previous.find((row) => originOf(row).checksum === itemOf.get(form.key)!.checksum
      || (row.content_checksum && row.content_checksum === form.contentChecksum && [row.version, originOf(row).sourceVersion].includes(form.version)));
    const line = lineages.get(uidOf(form)) ?? (previous[0] ? { targetLineageId: formLineageId(previous[0]) } : { lineOf: form.key });
    lineages.set(uidOf(form), line);
    if (same) put(form.key, type, form.name, same.version, 'reuse', t('Frühere Version, bereits vorhanden.'), { targetId: same.id, earlier: true });
    else put(form.key, type, form.name, form.version, 'create', t('Frühere Version. Sie kommt archiviert dazu und lässt sich nicht starten.'), { ...line, earlier: true });
  }

  // Widgets - after the forms, whose reuse decides whether the actions match.
  const existingWidgets = content.widgets.length > 0 ? await deps.listWidgets() : [];
  // A widget opens the latest version of a form, so any version of it matches.
  const widgetLineages = new Map<string, string>();
  const withLineages = async (configuration: unknown): Promise<Record<string, unknown>> => {
    const config = isRecord(configuration) ? configuration : {};
    for (const id of widgetFormIds(config)) {
      if (widgetLineages.has(id)) continue;
      const row = await deps.findForm(id);
      widgetLineages.set(id, row?.parent_id || id);
    }
    return withWidgetForms(config, widgetLineages);
  };
  for (const widget of content.widgets) {
    const query = content.storedQueries.find((entry) => entry.key === widget.storedQuery)!;
    const targets = widgetFormIds(widget.configuration).map((id) => ({ id, entry: entries.get(formKey(id)) }));
    const reused = new Map(targets.flatMap(({ id, entry }) => {
      const known = entry?.action === 'reuse' ? entry.targetId : entry?.targetLineageId;
      return known ? [[id, known] as const] : [];
    }));
    const problem = widgetProblem(widget, widgetQueries.get(widget.storedQuery));
    const localQuery = await deps.findAqlFunctionByName(query.packageName, query.name);
    let match: WidgetRow | undefined;
    if (localQuery && targets.every(({ id }) => reused.has(id))) {
      const wanted = await withLineages(withWidgetForms(widget.configuration, reused));
      for (const entry of existingWidgets) {
        if (entry.name !== widget.name || entry.enabled === false || entry.aqlFunctionId !== localQuery.id) continue;
        if (sameWidgetConfiguration(await withLineages(entry.configuration), wanted)) { match = entry; break; }
      }
    }
    if (problem && !match) put(widget.key, 'widget', widget.name, '', 'conflict', problem, { blocking: true });
    else if (match) put(widget.key, 'widget', widget.name, '', 'reuse', t('Identisches Widget vorhanden.'), { targetId: match.id });
    else if (existingWidgets.some((entry) => entry.name === widget.name)) put(widget.key, 'widget', widget.name, '', 'create', t('Ein Widget gleichen Namens mit anderer Konfiguration existiert - es wird ein zusätzliches Widget angelegt.'));
    else put(widget.key, 'widget', widget.name, '', 'create', t('Wird angelegt.'));
  }

  // What only earlier versions need must not keep the current one out. Where it is missing, they are left out.
  if (content.forms.some((form) => form.earlier)) {
    const current = reachable(manifest.dependencies, manifest.root);
    for (const entry of entries.values()) if (entry.blocking && !current.has(entry.key)) Object.assign(entry, { blocking: false, skipped: true });
    for (let found = true; found;) {
      found = false;
      for (const { from, to } of manifest.dependencies) {
        const [entry, missing] = [entries.get(from), entries.get(to)];
        if (!missing?.skipped || !entry || entry.skipped || entry.action === 'reuse') continue;
        Object.assign(entry, { action: 'conflict', skipped: true, message: leftOut(missing.name) });
        found = true;
      }
    }
  }

  const order = importOrder(bundle);
  const list = order.map((key) => entries.get(key)!).filter(Boolean);
  const summary = { create: 0, reuse: 0, conflict: 0, reference: 0, blocking: 0 };
  for (const entry of list) { summary[entry.action] += 1; if (entry.blocking) summary.blocking += 1; }
  summary.blocking += planErrors.length;
  return {
    valid: summary.blocking === 0,
    bundle: { bundleId: manifest.bundleId, name: manifest.name, version: manifest.version, description: manifest.description, createdAt: manifest.createdAt, source: manifest.source },
    entries: list,
    summary,
    order,
    errors: planErrors,
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** Rewrites every cross-item reference inside a form definition onto the
 * target's ids (sub-forms, widgets, AQL functions, local terminology bindings). */
function remapDefinition(
  definition: Record<string, any>,
  maps: { forms: Map<string, string>; widgets: Map<string, string>; aql: Map<string, string>; terminology: Map<string, { bindingId?: string; bindingVersion?: string; namespace?: string }> },
): Record<string, any> {
  const copy = JSON.parse(JSON.stringify(definition));
  for (const block of compositionBlocks(copy)) {
    if (block?.type === 'form' && maps.forms.has(block.formId)) block.formId = maps.forms.get(block.formId);
    if (block?.type === 'data' && block.widgetId && maps.widgets.has(block.widgetId)) block.widgetId = maps.widgets.get(block.widgetId);
    if (block?.type === 'data' && block.aqlFunctionId && maps.aql.has(block.aqlFunctionId)) block.aqlFunctionId = maps.aql.get(block.aqlFunctionId);
  }
  const imports = copy.extensions?.[FORM_FUNCTION_IMPORTS_EXTENSION_KEY];
  if (isRecord(imports) && Array.isArray(imports.aqlFunctionIds)) {
    imports.aqlFunctionIds = imports.aqlFunctionIds.map((id: string) => maps.aql.get(id) || id);
  }
  for (const option of terminologyOptions(copy)) {
    const target = maps.terminology.get(`${option.providerId}|${option.bindingId || ''}|${option.namespace || ''}`);
    if (!target) continue;
    if (target.bindingId) option.bindingId = target.bindingId;
    if (target.bindingVersion) option.bindingVersion = target.bindingVersion;
    if (target.namespace) option.namespace = target.namespace;
  }
  return copy;
}

/** Thrown when the plan has blocking entries; carries the plan so the route can show it. */
export class BundleImportBlockedError extends HttpError {
  constructor(public readonly plan: BundlePlan) {
    super(plan.entries.length === 0 ? 400 : 409, t('Formular-Paket kann nicht importiert werden.'), {
      code: 'BUNDLE_IMPORT_BLOCKED',
      messages: [...plan.errors, ...plan.entries.filter((entry) => entry.blocking).map((entry) => `${entry.name}: ${entry.message}`)]
        .map((message) => ({ severity: 'error' as const, message })),
    });
  }
}

export async function importFormBundle(input: unknown, deps: BundleDeps = defaultBundleDeps): Promise<BundleImportResult> {
  const plan = await planFormBundleImport(input, deps);
  if (!plan.valid) throw new BundleImportBlockedError(plan);
  const bundle = input as FormBundle;
  const { content, manifest } = bundle;
  const entryOf = new Map(plan.entries.map((entry) => [entry.key, entry]));
  const itemOf = new Map(manifest.items.map((item) => [item.key, item]));
  const created: BundleImportResult['created'] = [];
  const reused: BundleImportResult['reused'] = [];
  const note = (key: string, type: BundleItemType, targetId: string, wasCreated: boolean) => (wasCreated ? created : reused).push({ key, type, targetId });

  // 1. Terminologies
  const terminologyMap = new Map<string, { bindingId?: string; bindingVersion?: string; namespace?: string }>();
  for (const terminology of content.terminologies) {
    const entry = entryOf.get(terminology.key)!;
    if (entry.skipped) continue;
    const provider = deps.getTerminologyProvider(terminology.providerId);
    if (!provider?.manage) continue;
    const sourceKey = (binding?: string, namespace?: string) => `${terminology.providerId}|${binding || ''}|${namespace || ''}`;
    let summary;
    if (entry.action === 'create') {
      summary = await provider.manage.createTerminology({ id: terminology.terminologyId, label: terminology.label });
      let revision = summary.revision;
      for (const concept of terminology.concepts) revision = (await provider.manage.upsertConcept(summary.terminologyId, concept, revision)).revision;
      if (terminology.status === 'published') summary = await provider.manage.publishVersion(summary.terminologyId);
      note(terminology.key, 'terminology', summary.terminologyId, true);
    } else {
      summary = (await provider.manage.listTerminologies()).find((candidate) => candidate.terminologyId === entry.targetId);
      if (summary) note(terminology.key, 'terminology', summary.terminologyId, false);
    }
    if (!summary) continue;
    const target = { bindingId: summary.bindingId, ...(summary.bindingVersion ? { bindingVersion: summary.bindingVersion } : {}), ...(summary.namespace ? { namespace: summary.namespace } : {}) };
    // A form option may reference the terminology by binding, by namespace or both.
    for (const combo of [[terminology.bindingId, undefined], [undefined, terminology.namespace], [terminology.bindingId, terminology.namespace]] as const) {
      terminologyMap.set(sourceKey(combo[0], combo[1]), target);
    }
  }

  // 2. Templates
  for (const template of content.templates) {
    const entry = entryOf.get(template.key)!;
    if (entry.skipped) continue;
    if (entry.action === 'create' && template.opt) {
      await deps.uploadTemplateOpt(template.opt);
      const webTemplate = template.webTemplate ?? await deps.getWebTemplate(template.templateId);
      await deps.upsertLocalTemplate(webTemplate);
      note(template.key, 'template', template.templateId, true);
      continue;
    }
    if (!(await deps.findLocalTemplate(template.templateId))) {
      await deps.upsertLocalTemplate(await deps.getWebTemplate(template.templateId).catch(() => template.webTemplate));
    }
    note(template.key, 'template', template.templateId, false);
  }

  // 3. Stored queries (+ the local AqlFunction row Forms references them by)
  const aqlMap = new Map<string, string>();
  for (const query of content.storedQueries) {
    const entry = entryOf.get(query.key)!;
    let stored: { q: string; version: string } | undefined;
    if (entry.action === 'create') stored = await deps.putStoredQuery(query.qualifiedName, query.query);
    let local = await deps.findAqlFunctionByName(query.packageName, query.name);
    const wasCreated = entry.action === 'create';
    if (!local) {
      const remote = stored || (await deps.listStoredQueries()).filter((candidate) => candidate.name === query.qualifiedName)
        .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
      local = await deps.createAqlFunctionRow({
        packageName: query.packageName, name: query.name, description: query.description,
        query: remote?.q || query.query, ehrbaseVersion: remote?.version || null,
        parameters: query.parameters, autoload: query.autoload, enabled: true,
      });
    }
    aqlMap.set(query.id, local.id);
    note(query.key, 'stored-query', local.id, wasCreated);
  }

  // 4. Widgets. Those with actions wait for the form they open.
  const formMap = new Map<string, string>();
  const widgetMap = new Map<string, string>();
  const importWidget = async (widget: BundleWidget) => {
    const entry = entryOf.get(widget.key)!;
    if (entry.skipped) return;
    if (entry.action === 'reuse' && entry.targetId) { widgetMap.set(widget.id, entry.targetId); note(widget.key, 'widget', entry.targetId, false); return; }
    const query = content.storedQueries.find((candidate) => candidate.key === widget.storedQuery)!;
    const createdWidget = await deps.createWidget({ name: widget.name, description: widget.description, aqlFunctionId: aqlMap.get(query.id)!, configuration: withWidgetForms(widget.configuration, formMap) });
    widgetMap.set(widget.id, createdWidget.id);
    note(widget.key, 'widget', createdWidget.id, true);
  };
  for (const widget of content.widgets) if (!widgetFormIds(widget.configuration).length) await importWidget(widget);

  // 5. Scripts (code functions; script connectors are references)
  for (const fn of content.codeFunctions) {
    const entry = entryOf.get(fn.key)!;
    if (entry.action === 'create') {
      await deps.createCodeFunction({ packageName: fn.packageName, name: fn.name, description: fn.description, source: fn.source, enabled: true });
      note(fn.key, 'code-function', `${fn.packageName}.${fn.name}`, true);
    } else note(fn.key, 'code-function', entry.targetId || `${fn.packageName}.${fn.name}`, false);
  }

  // 6+7. Forms: pre-assign every new id first so references (cycles
  // included) can be rewritten before anything is written.
  for (const form of content.forms) {
    const entry = entryOf.get(form.key)!;
    if (entry.skipped) continue;
    formMap.set(form.id, entry.action === 'reuse' && entry.targetId ? entry.targetId : deps.newId());
  }
  const skip = (entry: BundlePlanEntry, message: string) => { Object.assign(entry, { action: 'conflict', skipped: true, message }); };
  const maps = { forms: formMap, widgets: widgetMap, aql: aqlMap, terminology: terminologyMap };
  // The checksums the imported forms will have. Sections come first in the
  // order, and the checksum of the form around them contains theirs.
  const checksums = new Map<string, string>();
  const named = {
    form: async (id: string) => checksums.get(id) ?? (await deps.findForm(id))?.content_checksum,
    widget: (id: string) => deps.findWidget(id),
    query: (id: string) => deps.findAqlFunction(id),
  };
  for (const key of plan.order) {
    const widget = content.widgets.find((candidate) => candidate.key === key);
    if (widget && widgetFormIds(widget.configuration).length) await importWidget(widget);
    const form = content.forms.find((candidate) => candidate.key === key);
    if (!form) continue;
    const entry = entryOf.get(form.key)!;
    const missing = entry.earlier && entry.action !== 'reuse' && manifest.dependencies.find((edge) => edge.from === key && entryOf.get(edge.to)?.skipped);
    if (missing && !entry.skipped) skip(entry, leftOut(entryOf.get(missing.to)!.name));
    if (entry.skipped) continue;
    const targetId = formMap.get(form.id)!;
    if (entry.action === 'reuse') {
      const row = await deps.findForm(targetId);
      if (row) checksums.set(targetId, row.content_checksum ?? carriedChecksum(row.canonical_json as any, await referenceNames(row.canonical_json as any, named)));
      note(form.key, entry.type, targetId, false);
      continue;
    }
    const lineageId = entry.targetLineageId || (entry.lineOf ? formMap.get(content.forms.find((candidate) => candidate.key === entry.lineOf)!.id) : undefined) || targetId;
    const line = entry.targetLineageId ? await deps.findForm(entry.targetLineageId) : null;
    const version = entry.earlier ? form.version : entry.targetLineageId ? await deps.nextDraftVersion(entry.targetLineageId, form.version) : draftVersionOf(form.version);
    const remapped = remapDefinition(form.definition, maps);
    const status = entry.earlier ? 'archived' : 'draft';
    const prepare = () => deps.prepareDefinition({
      ...remapped,
      id: targetId,
      version,
      status,
      revision: 0,
      extensions: {
        ...(remapped.extensions || {}),
        [BUNDLE_ORIGIN_EXTENSION_KEY]: {
          bundleId: manifest.bundleId,
          sourceInstance: manifest.source?.instance,
          sourceFormId: form.id,
          sourceLineageId: form.lineageId,
          sourceVersion: form.version,
          checksum: itemOf.get(form.key)!.checksum,
          importedAt: deps.now().toISOString(),
        },
      },
    }, targetId);
    let definition: Record<string, any>;
    try { definition = prepare(); } catch (error) {
      // Such as an old script that is no longer allowed. That must not stop the import halfway.
      if (!entry.earlier) throw error;
      skip(entry, t('Wird ausgelassen: {message}', { message: (error as Error).message }));
      continue;
    }
    // Where the template differs, the version keeps its own pin and is recognised as made for another one.
    if (entry.earlier) await deps.pinTemplate(definition).catch(() => undefined);
    const importedChecksum = formChecksum(definition, await referenceNames(definition, named));
    const sourceChecksum = isFormChecksum(form.contentChecksum) ? form.contentChecksum : undefined;
    if (sourceChecksum) Object.assign(definition.extensions[BUNDLE_ORIGIN_EXTENSION_KEY], { sourceChecksum, importedChecksum });
    const content_checksum = sourceChecksum ?? importedChecksum;
    checksums.set(targetId, content_checksum);
    const row = { id: targetId, parent_id: lineageId, form_uid: line ? formUid(line) : uidOf(form), name: form.name, version, canonical_json: definition };
    const createdAt = new Date(form.createdAt ?? '');
    await deps.createForm(status === 'draft' ? { ...row, status } : { ...row, status, content_checksum, ...(Number.isNaN(createdAt.getTime()) ? {} : { createdAt }) });
    note(form.key, entry.type, targetId, true);
  }

  return { plan, rootFormId: formMap.get(content.forms.find((form) => form.key === manifest.root)!.id)!, created, reused };
}

/**
 * Publishes the drafts of an import in dependency order, so that a composed
 * form finds its sections published. The import itself is complete either
 * way: whatever fails here stays a draft and can be published by hand.
 */
export async function publishImportedForms(result: BundleImportResult, deps: BundleDeps = defaultBundleDeps): Promise<BundlePublication> {
  const targets = new Map([...result.created, ...result.reused].map((entry) => [entry.key, entry]));
  const publication: BundlePublication = { published: [] };
  for (const key of result.plan.order) {
    const entry = targets.get(key);
    if (!entry || (entry.type !== 'form' && entry.type !== 'composition')) continue;
    const form = await deps.findForm(entry.targetId);
    // Earlier versions are archived and stay so.
    if (!form || form.status === 'published' || form.status === 'archived') continue;
    const fail = (message: string) => ({ ...publication, failed: { id: form.id, name: form.name, message } });
    if (((form.canonical_json as { revision?: number } | null)?.revision ?? 0) > 0) return fail(t('Der Entwurf wurde hier bereits bearbeitet. Bitte prüfen und selbst veröffentlichen.'));
    try {
      const { version } = await deps.publishForm(form.id);
      publication.published.push({ id: form.id, name: form.name, version });
    } catch (error) {
      const details = error instanceof HttpError ? (error.details as { messages?: Array<{ message: string }> } | undefined)?.messages : undefined;
      return fail([(error as Error).message, ...(details || []).map((item) => item.message)].join(' '));
    }
  }
  return publication;
}

// ---------------------------------------------------------------------------
// Default (production) dependencies
// ---------------------------------------------------------------------------

export const defaultBundleDeps: BundleDeps = {
  sourceInstance: () => process.env.ONEHR_INSTANCE_NAME || process.env.WEB_ORIGIN || hostname(),
  now: () => new Date(),
  newId: () => uuidv4(),
  findForm: (id) => prisma.form.findUnique({ where: { id } }),
  findVersions: (sourceFormId, uid) => prisma.form.findMany({
    where: { OR: [
      { form_uid: uid },
      { canonical_json: { path: ['extensions', BUNDLE_ORIGIN_EXTENSION_KEY, 'sourceFormId'], equals: sourceFormId } },
      { canonical_json: { path: ['extensions', BUNDLE_ORIGIN_EXTENSION_KEY, 'sourceLineageId'], equals: uid } },
    ] },
    orderBy: { createdAt: 'desc' },
  }),
  nextDraftVersion: (lineageId, imported) => nextDraftVersion(lineageId, undefined, imported),
  prepareDefinition: (definition, id) => prepareNewDefinition(definition, id) as Record<string, any>,
  publishForm: (id) => publishFormVersion(id, 0),
  createForm: (row) => withFormLineage(row.parent_id, async tx => {
    // A designer may have allocated the proposed version during import preparation.
    const version = row.status === 'archived' || row.id === row.parent_id ? row.version : await nextDraftVersion(row.parent_id, tx, row.version);
    return tx.form.create({ data: { ...row, version, canonical_json: { ...(row.canonical_json as any), version } } });
  }),
  // For a form made of others, publishing pins which version of them it uses. An earlier version says so itself.
  pinTemplate: async (definition) => { if (!definition.extensions?.[COMPOSITION_EXTENSION_KEY]) await pinPublishedDefinition(definition as any); },
  getWebTemplate: (templateId) => getRemoteWebTemplate(templateId),
  getTemplateOpt: (templateId) => getRemoteTemplateOpt(templateId),
  listRemoteTemplates: () => listRemoteTemplates(),
  findLocalTemplate: (templateId) => prisma.template.findFirst({ where: { template_id: templateId }, select: { template_id: true, version: true } }),
  uploadTemplateOpt: (opt) => uploadTemplateOpt(opt),
  upsertLocalTemplate: async (webTemplate) => { await upsertTemplateFromWebTemplate(webTemplate); },
  findAqlFunction: (id) => prisma.aqlFunction.findUnique({ where: { id } }),
  findAqlFunctionByName: (packageName, name) => prisma.aqlFunction.findFirst({ where: { packageName, name } }),
  listStoredQueries: () => listStoredQueries(),
  putStoredQuery: (qualifiedName, query) => putStoredQuery(qualifiedName, query),
  createAqlFunctionRow: (data) => prisma.aqlFunction.create({ data: { ...data, parameters: data.parameters as any } }),
  findWidget: (id) => prisma.dataWidget.findUnique({ where: { id } }),
  findWidgetForm: async (id) => {
    const form = await prisma.form.findUnique({ where: { id } });
    return form && (await resolvePublishedVersion(form) || form);
  },
  listWidgets: () => prisma.dataWidget.findMany(),
  createWidget: (data) => createDataWidget(data),
  listCodeFunctionsInPackages: (packages) => (packages.length === 0 ? Promise.resolve([]) : prisma.codeFunction.findMany({ where: { packageName: { in: packages } }, orderBy: [{ packageName: 'asc' }, { name: 'asc' }] })),
  findCodeFunction: (packageName, name) => prisma.codeFunction.findFirst({ where: { packageName, name } }),
  createCodeFunction: async (data) => { await createCodeFunction(data); },
  getTerminologyProvider: (id) => terminologyProviderRegistry.get(id),
  getScriptConnector: (operationId) => {
    const definition = scriptConnectorRegistry.getDefinition(operationId);
    return definition ? { id: definition.id, label: definition.label } : undefined;
  },
};
