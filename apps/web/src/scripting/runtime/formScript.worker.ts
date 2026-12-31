// Deep-imports the one submodule this worker actually needs instead of
// `from 'core'` (core's full barrel index.ts) - something transitively
// pulled in by that barrel trips the same CJS/ESM interop failure the
// root vite.config.ts's `core` source alias exists to avoid in the first
// place ("Uncaught ReferenceError: exports is not defined", confirmed
// live: this worker is bundled as its own module graph, separate from
// the main app's, and apparently doesn't get the same clean resolution
// for every one of core's submodules). aql-runtime has no dependencies
// of its own, so importing just this path sidesteps whatever the culprit
// elsewhere in the barrel is.
import { applyLanguagePack, t, type LanguagePack } from 'core/i18n';
import { resolveAqlResultPath } from 'core/aql-runtime';
import { everyRow, rowsIn, rowsOf, withRows, type GroupParents, type RowStep } from '../../utils/groupRows';
import { buildGlobalFunctionsObject } from './registeredFunctions';
import { SCRIPT_LOCKDOWN } from './scriptLockdown';

export interface FormScriptUiState {
  visible?: boolean;
  enabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  loading?: boolean;
  label?: string;
  placeholder?: string;
  helpText?: string;
  options?: Array<{ value: string; label: string }>;
}

type ChangeSource = 'user' | 'script' | 'load' | 'api' | 'computed';
type LifecycleName =
  | 'beforeLoad'
  | 'afterLoad'
  | 'beforeSave'
  | 'afterSave'
  | 'beforeSubmit'
  | 'afterSubmit'
  | 'onInit'
  | 'onReset'
  | 'onValidation'
  | 'onDestroy';

interface ChangePayload {
  id: string;
  value: unknown;
  previousValue: unknown;
  source: ChangeSource;
  initialLoad: boolean;
}

interface GroupChangePayload {
  groupId: string;
  index: number;
  /** The outer rows an inner group is in. */
  outer?: RowStep[];
  fieldId: string;
  field?: string;
  value: unknown;
  previousValue: unknown;
  source: ChangeSource;
}

interface InitMessage {
  type: 'init';
  language: LanguagePack;
  compiled: string;
  values: Record<string, unknown>;
  ids: {
    fields: string[];
    groups: string[];
    repeatableGroups: string[];
    groupFields: Record<string, string[]>;
    groupParents: GroupParents;
    sections: string[];
    tabs: string[];
    buttons: string[];
    /** Fields that belong to the stored document, unlike those only shown. */
    saved: string[];
  };
  /** The values are a finalized document, see showStored(). */
  stored: boolean;
  requiredFields: string[];
  context: Record<string, unknown>;
  runtimeFunctions: Array<{ packageName: string; name: string; source: string }>;
}

type HostMessage =
  | InitMessage
  | { type: 'change'; change: ChangePayload }
  | { type: 'group-change'; change: GroupChangePayload }
  | { type: 'group-add'; groupId: string; index: number; item: Record<string, unknown>; outer?: RowStep[] }
  | { type: 'group-remove'; groupId: string; index: number; item: Record<string, unknown>; outer?: RowStep[] }
  | { type: 'values'; values: Record<string, unknown>; source: ChangeSource; emitChanges: boolean; stored?: boolean }
  | { type: 'lifecycle'; name: LifecycleName; requestId: string; values: Record<string, unknown> }
  | { type: 'validate'; requestId: string; values: Record<string, unknown> }
  | { type: 'api:response'; requestId: string; result?: unknown; error?: string; code?: string; durationMs?: number }
  | { type: 'prefill:resolve'; requestId: string; apply: boolean }
  | { type: 'ui-event'; event: 'focus' | 'blur'; id: string }
  | { type: 'button'; id: string }
  | { type: 'destroy'; requestId: string };

type Handler<T = unknown> = (event: T) => void | Promise<void>;
type LifecycleHandler = Handler<{ cancel(message?: string): void }>;
// A validator's return value - a plain string (or throw) is always a
// blocking error, unchanged from before; the object form is new, for a
// non-blocking warning shown at the field without preventing submit. Mirrors
// packages/core/src/form-scripting's generated-types `FieldValidatorResult`.
type ValidatorResult = string | { message: string; severity?: 'error' | 'warning' } | null | undefined;
type Validator = (value: unknown, context: { form: unknown }) => ValidatorResult | Promise<ValidatorResult>;
// source is always 'script' here - every FieldMessage this worker produces
// comes from a Form Script validator or form.setErrors(). Fixed rather than
// a plain string so it can't drift from RuntimeValidationIssue.source's
// literal union (packages/core/form-runtime).
interface FieldMessage { message: string; severity: 'error' | 'warning'; source: 'script'; }
interface ComputedDefinition {
  id: string;
  dependsOn: string[];
  persist: boolean;
  calculate: (values: Record<string, unknown>) => unknown | Promise<unknown>;
  lastDependencies?: Record<string, unknown>;
  /** Holds a stored value the inputs at hand cannot explain. */
  kept?: boolean;
}
interface ChangeHandlerRegistration {
  handler: Handler<ChangePayload & { signal: AbortSignal }>;
  debounce: number;
  cancelPrevious: boolean;
  timer?: ReturnType<typeof setTimeout>;
  controller?: AbortController;
}
interface PendingApiRequest {
  operation: string;
  startedAt: number;
  event?: string;
  componentId?: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
}

interface FieldProvenance {
  kind: 'prefill';
  source: string;
  timestamp?: string;
}

interface PendingPrefillRequest {
  resolve(apply: boolean): void;
}

const workerScope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent<HostMessage>) => void) | null;
};

const EMPTY_IDS: InitMessage['ids'] = {
  fields: [],
  groups: [],
  repeatableGroups: [],
  groupFields: {},
  groupParents: {},
  sections: [],
  tabs: [],
  buttons: [],
  saved: [],
};

let values: Record<string, unknown> = {};
let context: Record<string, unknown> = {};
let knownIds: InitMessage['ids'] = EMPTY_IDS;
let requiredFields = new Set<string>();
let uiRequiredFields = new Map<string, boolean>();
const uiHiddenFields = new Set<string>();
let activeEvent: string | undefined;
let activeComponentId: string | undefined;
/** What a finalized document holds, by id; undefined while the form is being filled in. */
let storedIds: Set<string> | undefined;
/** Opened only to look at a finalized document. */
let viewing = false;
const stateValues = new Map<string, unknown>();
const changeHandlers = new Map<string, ChangeHandlerRegistration[]>();
const groupAddHandlers = new Map<string, Handler<{ index: number; item: Record<string, unknown> }>[]>();
const groupRemoveHandlers = new Map<string, Handler<{ index: number; item: Record<string, unknown> }>[]>();
const groupChangeHandlers = new Map<string, Handler<GroupChangePayload>[]>();
const uiHandlers = new Map<string, Handler[]>();
const lifecycleHandlers = new Map<LifecycleName, LifecycleHandler[]>();
const validators = new Map<string, Validator[]>();
const computedDefinitions = new Map<string, ComputedDefinition>();
const manualErrors = new Map<string, string>();
const validatorErrors = new Map<string, FieldMessage>();
/** Fields whose check waits for something, a connector for instance. */
const waitingValidators = new Set<string>();
const pendingChanges: ChangePayload[] = [];
const pendingApiRequests = new Map<string, PendingApiRequest>();
const apiButtonPending = new Map<string, number>();
// Tracks, per field id, whether the current value came from an AQL
// prefill run rather than a clinician's own entry - lets a repeated
// prefill() call refresh its own previously-set value silently (no
// conflict), while still catching a real collision with something the
// clinician actually typed. Cleared whenever the field changes through
// any other path (plain setValue(), or a 'change' message reporting a
// real user edit) - see setFieldValue()/the 'change' message handler.
const provenance = new Map<string, FieldProvenance>();
const pendingPrefillRequests = new Map<string, PendingPrefillRequest>();
let changePump: Promise<void> | undefined;
let changePumpSuspended = 0;
let logSequence = 0;
let apiSequence = 0;
let prefillSequence = 0;
let lastPostedErrors = '';

const equal = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
};

const printable = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

/** For the person filling in the form: what went wrong, without the stack. That one is in the script log. */
const plainMessage = (error: unknown) => (error instanceof Error ? error.message : printable(error));

function post(type: string, payload: Record<string, unknown> = {}): void {
  workerScope.postMessage({ type, ...payload });
}

function log(
  level: 'debug' | 'info' | 'warn' | 'error',
  message: unknown,
  error?: unknown,
  durationMs?: number,
): void {
  logSequence += 1;
  post('log', {
    entry: {
      id: `script-log-${Date.now()}-${logSequence}`,
      timestamp: new Date().toISOString(),
      level,
      ...(activeEvent ? { event: activeEvent } : {}),
      ...(activeComponentId ? { componentId: activeComponentId } : {}),
      message: printable(message) || '',
      ...(error !== undefined ? { error: printable(error) } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    },
  });
}

async function safeHandler<T>(handler: Handler<T>, event: T, label: string): Promise<void> {
  const started = performance.now();
  try {
    await handler(event);
    log('debug', label, undefined, Math.round((performance.now() - started) * 100) / 100);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      log('debug', t('{label} abgebrochen.', { label }), undefined, Math.round((performance.now() - started) * 100) / 100);
      return;
    }
    log('error', t('Fehler in {label}', { label }), error, Math.round((performance.now() - started) * 100) / 100);
  }
}

function assertKnown(kind: keyof InitMessage['ids'], id: string): void {
  const ids = knownIds[kind];
  if (!Array.isArray(ids) || !ids.includes(id)) {
    throw new Error(t('Unbekannte {kind}-ID "{id}".', { kind, id }));
  }
}

function groupForField(id: string): string | undefined {
  return Object.entries(knownIds.groupFields).find(([, fieldIds]) => fieldIds.includes(id))?.[0];
}

/** A group and the groups inside it. */
function groupsWithin(groupId: string): string[] {
  return [groupId, ...Object.keys(knownIds.groupParents).filter((id) => knownIds.groupParents[id] === groupId).flatMap(groupsWithin)];
}

/** At the top the rows of an inner group belong to no outer row and are not saved. */
function assertOutermost(groupId: string): void {
  const parent = knownIds.groupParents[groupId];
  if (parent) throw new Error(t('„{groupId}“ gehört zu den Einträgen von „{parent}“ und lässt sich nur dort ändern: form.group("{parent2}").', { groupId, parent, parent2: parent }));
}

function allErrors(): Record<string, FieldMessage> {
  // form.setErrors() (manualErrors) has no severity concept in its own SDK
  // signature - Partial<Record<FieldId, string|null|undefined>> - so every
  // entry it sets is, as before, always a blocking error.
  const fromManual: Record<string, FieldMessage> = Object.fromEntries(
    [...manualErrors.entries()].map(([path, message]) => [path, { message, severity: 'error' as const, source: 'script' as const }]),
  );
  return { ...fromManual, ...Object.fromEntries(validatorErrors) };
}

function postErrors(): void {
  const errors = allErrors();
  const serialized = JSON.stringify(errors);
  if (serialized === lastPostedErrors) return;
  lastPostedErrors = serialized;
  post('validation:errors', { errors });
}

function setManualErrors(errors: Record<string, unknown>): void {
  Object.entries(errors).forEach(([path, message]) => {
    if (typeof message === 'string' && message.trim()) manualErrors.set(path, message);
    else manualErrors.delete(path);
  });
  postErrors();
}

/**
 * From here on the form shows a finalized document. Its script may show and
 * hide parts and compute what the document does not contain, but it changes no
 * value of it: what is on the screen has to be what is stored.
 */
function showStored(document: Record<string, unknown>): void {
  storedIds = new Set(Object.keys(document).filter((id) => !isEmpty(document[id])));
}

/** A result the document could contain is only ever shown as stored, even if it is missing there. */
function belongsToStored({ id, persist }: ComputedDefinition): boolean {
  return Boolean(storedIds && (storedIds.has(id) || (persist && knownIds.saved.includes(id))));
}

function dependencySnapshot(definition: ComputedDefinition): Record<string, unknown> {
  return Object.fromEntries(definition.dependsOn.map((id) => [id, values[id]]));
}

function assertNoComputedCycle(): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const path: string[] = [];

  const visit = (id: string): void => {
    if (visiting.has(id)) {
      const cycleStart = path.indexOf(id);
      const cycle = [...path.slice(cycleStart), id].join(' -> ');
      throw new Error(t('Zyklus in berechneten Feldern erkannt: {cycle}', { cycle }));
    }
    if (visited.has(id)) return;
    visiting.add(id);
    path.push(id);
    const definition = computedDefinitions.get(id);
    definition?.dependsOn.filter((dependency) => computedDefinitions.has(dependency)).forEach(visit);
    path.pop();
    visiting.delete(id);
    visited.add(id);
  };

  computedDefinitions.forEach((_, id) => visit(id));
}

function registerComputed(id: string, config: Record<string, unknown>): void {
  assertKnown('fields', id);
  if (computedDefinitions.has(id)) throw new Error(t('Das berechnete Feld "{id}" wurde mehrfach registriert.', { id }));
  if (!Array.isArray(config.dependsOn) || config.dependsOn.some((dependency) => typeof dependency !== 'string')) {
    throw new Error(t('form.computed("{id}") benötigt ein dependsOn-Array.', { id }));
  }
  const dependsOn = [...new Set(config.dependsOn as string[])];
  dependsOn.forEach((dependency) => assertKnown('fields', dependency));
  if (typeof config.calculate !== 'function') {
    throw new Error(t('form.computed("{id}") benötigt eine calculate-Funktion.', { id }));
  }
  const definition: ComputedDefinition = {
    id,
    dependsOn,
    persist: config.persist !== false,
    calculate: config.calculate as ComputedDefinition['calculate'],
  };
  computedDefinitions.set(id, definition);
  try {
    assertNoComputedCycle();
  } catch (error) {
    computedDefinitions.delete(id);
    throw error;
  }
}

function dependsOn(definition: ComputedDefinition, id: string): boolean {
  return definition.dependsOn.some((dependency) => {
    const computed = computedDefinitions.get(dependency);
    return dependency === id || Boolean(computed && dependsOn(computed, id));
  });
}

async function runComputed(definition: ComputedDefinition, force = false, loading = false): Promise<void> {
  if (belongsToStored(definition)) return;
  const dependencies = dependencySnapshot(definition);
  if (!force && definition.lastDependencies && equal(definition.lastDependencies, dependencies)) return;
  definition.lastDependencies = dependencies;
  // An input the document does not contain (a field without a template
  // binding) is empty when it is opened again. Calculating without it would
  // replace the stored result, so that stays until the user changes an input.
  definition.kept = loading && !isEmpty(values[definition.id]) && Object.values(dependencies).some(isEmpty);
  if (definition.kept) return;
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = `${definition.id}.computed`;
  activeComponentId = definition.id;
  const started = performance.now();
  try {
    const nextValue = await definition.calculate({ ...dependencies });
    setFieldValue(definition.id, nextValue, { emitChange: true, initialLoad: loading }, 'computed', definition.persist);
    log(
      'debug',
      t('{id} neu berechnet{value}.', { id: definition.id, value: definition.persist ? '' : t(' (nicht persistent)') }),
      undefined,
      Math.round((performance.now() - started) * 100) / 100,
    );
  } catch (error) {
    log('error', t('Berechnung für "{id}" fehlgeschlagen.', { id: definition.id }), error);
  } finally {
    activeEvent = previousEvent;
    activeComponentId = previousComponent;
  }
}

async function recomputeDependents(dependencyId: string, loading: boolean): Promise<void> {
  for (const definition of computedDefinitions.values()) {
    if (definition.dependsOn.includes(dependencyId)) await runComputed(definition, false, loading);
  }
  if (loading) return;
  // A computed value in between may stay the same, but the kept result no
  // longer belongs to these inputs.
  for (const definition of computedDefinitions.values()) {
    if (definition.kept && dependsOn(definition, dependencyId)) await runComputed(definition, true);
  }
}

async function runAllComputed(): Promise<void> {
  const visited = new Set<string>();
  const run = async (id: string): Promise<void> => {
    if (visited.has(id)) return;
    const definition = computedDefinitions.get(id);
    if (!definition) return;
    for (const dependency of definition.dependsOn) await run(dependency);
    await runComputed(definition, true, true);
    visited.add(id);
  };
  changePumpSuspended += 1;
  try {
    for (const id of computedDefinitions.keys()) await run(id);
  } finally {
    changePumpSuspended -= 1;
    if (pendingChanges.length > 0) void ensureChangePump();
  }
}

async function runValidatorHandlers(path: string, value: unknown, fieldId: string): Promise<void> {
  validatorErrors.delete(path);
  const fieldValidators = validators.get(fieldId) || [];
  for (const validator of fieldValidators) {
    try {
      const outcome = validator(value, { form: createSdk().form });
      if (typeof (outcome as Promise<unknown> | null)?.then === 'function') waitingValidators.add(fieldId);
      const result = await outcome;
      // A bare string is always an error, exactly as before this feature -
      // the object form is the only new shape, and only there is a
      // 'warning' severity possible.
      const normalized: FieldMessage | undefined = typeof result === 'string' && result.trim()
        ? { message: result, severity: 'error', source: 'script' }
        : (result && typeof result === 'object' && typeof result.message === 'string' && result.message.trim())
          ? { message: result.message, severity: result.severity === 'warning' ? 'warning' : 'error', source: 'script' }
          : undefined;
      if (normalized) {
        validatorErrors.set(path, normalized);
        // A warning never masks a later validator's error for the same
        // field - keep checking the rest; an error still short-circuits,
        // same as before.
        if (normalized.severity === 'error') break;
      }
    } catch (error) {
      // A check that asks a connector has nothing to say about a finalized document.
      if (viewing) break;
      log('error', t('Validierung für "{path}" fehlgeschlagen.', { path }), error);
      validatorErrors.set(path, { message: t('Die Script-Validierung konnte nicht ausgeführt werden.'), severity: 'error', source: 'script' });
      break;
    }
  }
}

async function runValidatorsForField(fieldId: string): Promise<void> {
  const groupId = groupForField(fieldId);
  if (groupId) {
    [...validatorErrors.keys()]
      .filter((path) => path.endsWith(`].${fieldId}`))
      .forEach((path) => validatorErrors.delete(path));
    for (const { row, path } of everyRow(values, groupId, knownIds.groupParents)) {
      await runValidatorHandlers(`${path}.${fieldId}`, row[fieldId], fieldId);
    }
  } else {
    await runValidatorHandlers(fieldId, values[fieldId], fieldId);
  }
  postErrors();
}

/**
 * A check may look at other fields ("enter at least one measurement"), so a
 * message that is showing is checked again whenever anything changes. Checks
 * that wait are left out: they would call their connector on every keystroke.
 */
async function recheckShownMessages(changedId: string): Promise<void> {
  const shown = new Set([...validatorErrors.keys()].map((path) => path.split('.').pop() as string));
  for (const fieldId of shown) {
    if (fieldId !== changedId && validators.has(fieldId) && !waitingValidators.has(fieldId)) await runValidatorsForField(fieldId);
  }
}

/** Also of the groups inside: their paths begin with the row of this one. */
async function runValidatorsForGroup(groupId: string): Promise<void> {
  for (const id of groupsWithin(groupId)) {
    for (const fieldId of knownIds.groupFields[id] || []) await runValidatorsForField(fieldId);
  }
}

async function runAllValidators(): Promise<Record<string, FieldMessage>> {
  for (const fieldId of validators.keys()) await runValidatorsForField(fieldId);
  postErrors();
  return allErrors();
}

async function dispatchChangeHandler(
  registration: ChangeHandlerRegistration,
  change: ChangePayload,
): Promise<void> {
  if (registration.timer) {
    clearTimeout(registration.timer);
    registration.timer = undefined;
  }
  if (registration.cancelPrevious) {
    registration.controller?.abort();
    registration.controller = undefined;
  }

  const invoke = async () => {
    const controller = new AbortController();
    if (registration.cancelPrevious) registration.controller = controller;
    const previousEvent = activeEvent;
    const previousComponent = activeComponentId;
    activeEvent = `${change.id}.onChange`;
    activeComponentId = change.id;
    try {
      await safeHandler(
        registration.handler,
        { ...change, signal: controller.signal },
        `${change.id}.onChange`,
      );
    } finally {
      if (registration.controller === controller) registration.controller = undefined;
      activeEvent = previousEvent;
      activeComponentId = previousComponent;
    }
  };

  if (registration.debounce > 0) {
    registration.timer = setTimeout(() => {
      registration.timer = undefined;
      void invoke();
    }, registration.debounce);
    return;
  }
  await invoke();
}

async function drainChanges(): Promise<void> {
  const repeated = new Map<string, number>();
  let processed = 0;
  while (pendingChanges.length > 0) {
    const change = pendingChanges.shift() as ChangePayload;
    processed += 1;
    if (processed > 100) {
      log('error', t('Event-Loop-Schutz: Mehr als 100 Feldänderungen in einer Transaktion.'));
      pendingChanges.length = 0;
      break;
    }
    const signature = `${change.id}:${printable(change.value)}`;
    const count = (repeated.get(signature) || 0) + 1;
    repeated.set(signature, count);
    if (count > 2) {
      log('error', t('Event-Loop-Schutz: Wiederholte identische Änderung für "{id}".', { id: change.id }));
      continue;
    }

    const previousEvent = activeEvent;
    const previousComponent = activeComponentId;
    activeEvent = `${change.id}.onChange`;
    activeComponentId = change.id;
    log('debug', t('{id} geändert ({source}).', { id: change.id, source: change.source }));
    for (const registration of changeHandlers.get(change.id) || []) {
      await dispatchChangeHandler(registration, change);
    }
    await recomputeDependents(change.id, change.initialLoad);
    await runValidatorsForField(change.id);
    await recheckShownMessages(change.id);
    activeEvent = previousEvent;
    activeComponentId = previousComponent;
  }
}

function ensureChangePump(): Promise<void> {
  if (changePumpSuspended > 0) return Promise.resolve();
  if (!changePump) {
    changePump = drainChanges()
      .catch((error) => log('error', t('Transaktion fehlgeschlagen.'), error))
      .finally(() => {
        changePump = undefined;
        if (pendingChanges.length > 0) void ensureChangePump();
      });
  }
  return changePump;
}

function enqueueChange(change: ChangePayload): void {
  pendingChanges.push(change);
  if (changePumpSuspended === 0) void ensureChangePump();
}

function enqueueChanges(changes: ChangePayload[]): void {
  if (changes.length === 0) return;
  pendingChanges.push(...changes);
  if (changePumpSuspended === 0) void ensureChangePump();
}

async function waitForIdle(): Promise<void> {
  while (changePump || pendingChanges.length > 0) {
    await (changePump || ensureChangePump());
  }
}

function setFieldValue(
  id: string,
  value: unknown,
  options: { emitChange?: boolean; initialLoad?: boolean } = {},
  source: ChangeSource = 'script',
  persist = true,
): void {
  assertKnown('fields', id);
  if (storedIds && source !== 'computed') return;
  const previousValue = values[id];
  if (equal(previousValue, value)) return;
  values[id] = value;
  // Reflects provenance.get(id) as of THIS call - prefillFieldValue()
  // sets it before calling setFieldValue(), the plain setValue()/clear()
  // SDK methods clear it before calling setFieldValue(), so whichever ran
  // last is what gets posted here.
  post('form:set-value', { id, value, persist, provenance: provenance.get(id) || null });
  if (options.emitChange !== false) {
    enqueueChange({ id, value, previousValue, source, initialLoad: options.initialLoad === true });
  }
}

/**
 * Applies (or, on conflict, offers to apply) an AQL-sourced value to a
 * field. An empty field, or one whose current value already came from a
 * previous prefill() call (a refresh, not an overwrite), is updated
 * directly. Anything else - a clinician's own entry already sitting there
 * - is never silently overwritten: this asks the host, which shows one
 * dialog per field, or batches several concurrent conflicts (e.g. a
 * beforeLoad loop prefilling many fields at once) into a single dialog -
 * see FormRuntime.tsx's usePrefillConflicts. Mirrors the existing
 * api:call/api:response request pattern above (callApi()) rather than
 * inventing a new protocol.
 */
function prefillFieldValue(
  id: string,
  value: unknown,
  meta: { source: string; timestamp?: string },
): Promise<{ applied: boolean }> {
  assertKnown('fields', id);
  if (storedIds) return Promise.resolve({ applied: false });
  const previousValue = values[id];
  const isEmpty = previousValue === undefined || previousValue === null || previousValue === '';
  const isRefreshOfPriorPrefill = provenance.get(id)?.kind === 'prefill';
  const apply = () => {
    provenance.set(id, { kind: 'prefill', source: meta.source, ...(meta.timestamp ? { timestamp: meta.timestamp } : {}) });
    setFieldValue(id, value, undefined, 'script');
  };
  if (isEmpty || isRefreshOfPriorPrefill || equal(previousValue, value)) {
    apply();
    return Promise.resolve({ applied: true });
  }
  const requestId = `prefill-${Date.now()}-${++prefillSequence}`;
  return new Promise<{ applied: boolean }>((resolve) => {
    pendingPrefillRequests.set(requestId, {
      resolve: (shouldApply) => {
        if (shouldApply) apply();
        resolve({ applied: shouldApply });
      },
    });
    post('prefill:conflict', {
      requestId,
      fieldId: id,
      currentValue: previousValue,
      prefillValue: value,
      source: meta.source,
      ...(meta.timestamp ? { timestamp: meta.timestamp } : {}),
    });
  });
}

function resolvePrefillConflict(message: Extract<HostMessage, { type: 'prefill:resolve' }>): void {
  const pending = pendingPrefillRequests.get(message.requestId);
  if (!pending) return;
  pendingPrefillRequests.delete(message.requestId);
  pending.resolve(message.apply);
}

function setGroupItems(id: string, items: readonly Record<string, unknown>[]): void {
  assertKnown('repeatableGroups', id);
  assertOutermost(id);
  if (storedIds) return;
  values[id] = items.map((item) => ({ ...item }));
  post('form:set-value', { id, value: values[id], persist: true });
}

function updateValues(nextValues: Record<string, unknown>, source: ChangeSource = 'script'): void {
  const changes: ChangePayload[] = [];
  const changedValues: Record<string, unknown> = {};
  Object.entries(nextValues).forEach(([id, value]) => {
    const isField = knownIds.fields.includes(id);
    const isGroup = knownIds.repeatableGroups.includes(id);
    if (!isField && !isGroup) throw new Error(t('Unbekannte Formularwert-ID "{id}".', { id }));
    const previousValue = values[id];
    if (equal(previousValue, value)) return;
    if (isGroup) assertOutermost(id);
    if (storedIds) return;
    values[id] = value;
    changedValues[id] = value;
    if (isField) changes.push({ id, value, previousValue, source, initialLoad: false });
  });
  if (Object.keys(changedValues).length === 0) return;
  post('form:update-values', { values: changedValues, persist: true });
  enqueueChanges(changes);
}

function uiComponent(kind: 'fields' | 'groups' | 'sections' | 'tabs' | 'buttons', id: string) {
  assertKnown(kind, id);
  const patch = (state: Record<string, unknown>) => {
    if (kind === 'fields' && typeof state.required === 'boolean') uiRequiredFields.set(id, state.required);
    if (kind === 'fields' && typeof state.visible === 'boolean') {
      if (state.visible) uiHiddenFields.delete(id);
      else uiHiddenFields.add(id);
    }
    post('ui:set-state', { kind, id, state });
  };
  return {
    show: () => patch({ visible: true }),
    hide: () => patch({ visible: false }),
    enable: () => patch({ enabled: true }),
    disable: () => patch({ enabled: false }),
    setVisible: (visible: boolean) => patch({ visible }),
    setEnabled: (enabled: boolean) => patch({ enabled }),
    setReadonly: (readonly: boolean) => patch({ readonly }),
    setRequired: (required: boolean) => patch({ required }),
    setState: (state: Record<string, unknown>) => patch(state),
  };
}

function registerUiHandler(id: string, event: 'focus' | 'blur', handler: Handler): void {
  const key = `${id}:${event}`;
  uiHandlers.set(key, [...(uiHandlers.get(key) || []), handler]);
}

function lifecycleRegistrar(name: LifecycleName) {
  return (handler: LifecycleHandler) => {
    lifecycleHandlers.set(name, [...(lifecycleHandlers.get(name) || []), handler]);
  };
}

function isEmpty(value: unknown): boolean {
  return value === undefined
    || value === null
    || value === ''
    || (Array.isArray(value) && value.length === 0)
    // A coded text keeps its codes when the text itself is emptied.
    || (typeof value === 'object' && 'value' in value && isEmpty(value.value))
    // A quantity starts out with its unit only.
    || (typeof value === 'object' && 'magnitude' in value && isEmpty(value.magnitude));
}

function callApi(
  operation: string,
  input: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<unknown> {
  if (typeof operation !== 'string' || !operation.trim()) {
    return Promise.reject(new Error('API operation must be a non-empty string.'));
  }
  if (viewing) {
    log('debug', t('API {operation} wird beim Ansehen nicht aufgerufen.', { operation }));
    return Promise.reject(new DOMException(t('API {operation} wird beim Ansehen nicht aufgerufen.', { operation }), 'AbortError'));
  }
  const requestId = `script-api-${Date.now()}-${++apiSequence}`;
  const loadingButtonId = activeComponentId && knownIds.buttons.includes(activeComponentId)
    ? activeComponentId
    : undefined;
  if (loadingButtonId) {
    const pendingCount = (apiButtonPending.get(loadingButtonId) || 0) + 1;
    apiButtonPending.set(loadingButtonId, pendingCount);
    post('ui:set-state', { kind: 'buttons', id: loadingButtonId, state: { loading: true } });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let cleaned = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      pendingApiRequests.delete(requestId);
      post('api:cancel', { requestId });
      const error = new DOMException(t('API-Aufruf {operation} wurde abgebrochen.', { operation }), 'AbortError');
      log('debug', t('API {operation} abgebrochen.', { operation }));
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      options.signal?.removeEventListener('abort', abort);
      if (loadingButtonId) {
        const pendingCount = Math.max((apiButtonPending.get(loadingButtonId) || 1) - 1, 0);
        if (pendingCount === 0) {
          apiButtonPending.delete(loadingButtonId);
          post('ui:set-state', { kind: 'buttons', id: loadingButtonId, state: { loading: false } });
        } else {
          apiButtonPending.set(loadingButtonId, pendingCount);
        }
      }
    };
    if (options.signal?.aborted) {
      abort();
      cleanup();
      return;
    }
    options.signal?.addEventListener('abort', abort, { once: true });
    pendingApiRequests.set(requestId, {
      operation,
      startedAt: performance.now(),
      event: activeEvent,
      componentId: activeComponentId,
      resolve: (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      reject: (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
      cleanup,
    });
    log('info', t('API {operation} gestartet.', { operation }));
    try {
      post('api:call', {
        requestId,
        operation,
        input,
        ...(typeof options.timeoutMs === 'number' ? { timeoutMs: options.timeoutMs } : {}),
      });
    } catch (error) {
      pendingApiRequests.delete(requestId);
      cleanup();
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function completeApiRequest(message: Extract<HostMessage, { type: 'api:response' }>): void {
  const pending = pendingApiRequests.get(message.requestId);
  if (!pending) return;
  pendingApiRequests.delete(message.requestId);
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = pending.event;
  activeComponentId = pending.componentId;
  const durationMs = message.durationMs
    ?? Math.round((performance.now() - pending.startedAt) * 100) / 100;
  try {
    if (message.error) {
      const error = new Error(message.error);
      error.name = message.code || 'ScriptConnectorError';
      log('error', t('API {operation} fehlgeschlagen.', { operation: pending.operation }), error, durationMs);
      pending.reject(error);
      return;
    }
    log('info', t('API {operation} abgeschlossen.', { operation: pending.operation }), undefined, durationMs);
    pending.resolve(message.result);
  } finally {
    pending.cleanup();
    activeEvent = previousEvent;
    activeComponentId = previousComponent;
  }
}

function createSdk(functions: Record<string, any> = buildGlobalFunctionsObject()) {
  const form = {
    get values() {
      return { ...values };
    },
    get errors() {
      return allErrors();
    },
    field(id: string) {
      assertKnown('fields', id);
      return {
        get value() {
          return values[id];
        },
        setValue: (value: unknown, options?: { emitChange?: boolean }) => { provenance.delete(id); setFieldValue(id, value, options); },
        clear: (options?: { emitChange?: boolean }) => { provenance.delete(id); setFieldValue(id, null, options); },
        // See prefillFieldValue() above for the conflict-handling behavior.
        // Returns a Promise the script can await to know whether the value
        // actually landed (a clinician can decline a conflicting prefill).
        prefill: (value: unknown, meta: { source: string; timestamp?: string }) => prefillFieldValue(id, value, meta),
        onChange: (
          handler: Handler<ChangePayload & { signal: AbortSignal }>,
          options: { debounce?: number; cancelPrevious?: boolean } = {},
        ) => {
          const debounce = options.debounce === undefined ? 0 : Number(options.debounce);
          if (!Number.isFinite(debounce) || debounce < 0 || debounce > 10_000) {
            throw new Error(t('onChange debounce für "{id}" muss zwischen 0 und 10000 ms liegen.', { id }));
          }
          changeHandlers.set(id, [
            ...(changeHandlers.get(id) || []),
            {
              handler,
              debounce: Math.round(debounce),
              cancelPrevious: options.cancelPrevious === true,
            },
          ]);
        },
        validate: (handler: Validator) => {
          validators.set(id, [...(validators.get(id) || []), handler]);
        },
      };
    },
    group(id: string) {
      assertKnown('repeatableGroups', id);
      return {
        get items() {
          return everyRow(values, id, knownIds.groupParents).map(({ row }) => ({ ...row }));
        },
        addItem(initial: Record<string, unknown> = {}) {
          const rows = rowsOf(values[id]);
          const index = rows.length;
          const item = { ...initial };
          setGroupItems(id, [...rows, item]);
          if (storedIds) return index;
          for (const handler of groupAddHandlers.get(id) || []) {
            void safeHandler(handler, { index, item }, `${id}.onAddItem`);
          }
          return index;
        },
        removeItem(index: number) {
          assertOutermost(id);
          const rows = rowsOf(values[id]);
          if (!Number.isInteger(index) || index < 0 || index >= rows.length) {
            throw new Error(t('Ungültiger Index {index} für Gruppe "{id}".', { index, id }));
          }
          const item = rows[index];
          setGroupItems(id, rows.filter((_, itemIndex) => itemIndex !== index));
          if (storedIds) return;
          for (const handler of groupRemoveHandlers.get(id) || []) {
            void safeHandler(handler, { index, item }, `${id}.onRemoveItem`);
          }
        },
        replaceItems(items: readonly Record<string, unknown>[]) {
          if (!Array.isArray(items)) throw new Error(t('replaceItems für "{id}" erwartet ein Array.', { id }));
          setGroupItems(id, items);
        },
        onAddItem(handler: Handler<{ index: number; item: Record<string, unknown> }>) {
          groupAddHandlers.set(id, [...(groupAddHandlers.get(id) || []), handler]);
        },
        onRemoveItem(handler: Handler<{ index: number; item: Record<string, unknown> }>) {
          groupRemoveHandlers.set(id, [...(groupRemoveHandlers.get(id) || []), handler]);
        },
        onItemChange(handler: Handler<GroupChangePayload>) {
          groupChangeHandlers.set(id, [...(groupChangeHandlers.get(id) || []), handler]);
        },
      };
    },
    updateValues: (nextValues: Record<string, unknown>) => updateValues(nextValues),
    computed: (id: string, config: Record<string, unknown>) => registerComputed(id, config),
    setErrors: (errors: Record<string, unknown>) => setManualErrors(errors),
    isValid: () => {
      const allRequired = new Set(requiredFields);
      uiRequiredFields.forEach((required, id) => {
        if (required) allRequired.add(id);
        else allRequired.delete(id);
      });
      // The same rule the form itself applies: hidden fields are not asked
      // for, and warnings do not stop anything.
      const requiredValid = [...allRequired].every((id) => {
        if (uiHiddenFields.has(id)) return true;
        const groupId = groupForField(id);
        return groupId
          ? everyRow(values, groupId, knownIds.groupParents).every(({ row }) => !isEmpty(row[id]))
          : !isEmpty(values[id]);
      });
      return requiredValid && !Object.values(allErrors()).some((entry) => entry.severity === 'error');
    },
  };

  const ui = {
    field(id: string) {
      const base = uiComponent('fields', id);
      return {
        ...base,
        setLabel: (label: string) => post('ui:set-state', { kind: 'fields', id, state: { label } }),
        setPlaceholder: (placeholder: string) => post('ui:set-state', { kind: 'fields', id, state: { placeholder } }),
        setHelpText: (helpText: string) => post('ui:set-state', { kind: 'fields', id, state: { helpText } }),
        setOptions: (options: readonly { value: string; label: string }[]) => {
          if (!Array.isArray(options) || options.some((option) => (
            !option || typeof option.value !== 'string' || typeof option.label !== 'string'
          ))) {
            throw new Error(t('setOptions für "{id}" erwartet { value, label }-Einträge.', { id }));
          }
          post('ui:set-state', { kind: 'fields', id, state: { options: options.map((option) => ({ ...option })) } });
        },
        onFocus: (handler: Handler) => registerUiHandler(id, 'focus', handler),
        onBlur: (handler: Handler) => registerUiHandler(id, 'blur', handler),
      };
    },
    group: (id: string) => uiComponent('groups', id),
    section: (id: string) => uiComponent('sections', id),
    tab: (id: string) => uiComponent('tabs', id),
    button(id: string) {
      const base = uiComponent('buttons', id);
      return {
        ...base,
        onClick: (handler: Handler) => {
          uiHandlers.set(`${id}:click`, [...(uiHandlers.get(`${id}:click`) || []), handler]);
        },
        setLoading: (loading: boolean) => post('ui:set-state', { kind: 'buttons', id, state: { loading } }),
      };
    },
    toast: {
      success: (message: string) => post('ui:toast', { level: 'success', message }),
      error: (message: string) => post('ui:toast', { level: 'error', message }),
      info: (message: string) => post('ui:toast', { level: 'info', message }),
      warning: (message: string) => post('ui:toast', { level: 'warning', message }),
    },
  };

  const events = {
    beforeLoad: lifecycleRegistrar('beforeLoad'),
    afterLoad: lifecycleRegistrar('afterLoad'),
    beforeSave: lifecycleRegistrar('beforeSave'),
    afterSave: lifecycleRegistrar('afterSave'),
    beforeSubmit: lifecycleRegistrar('beforeSubmit'),
    afterSubmit: lifecycleRegistrar('afterSubmit'),
    onInit: lifecycleRegistrar('onInit'),
    onReset: lifecycleRegistrar('onReset'),
    onValidation: lifecycleRegistrar('onValidation'),
    onDestroy: lifecycleRegistrar('onDestroy'),
  };

  return {
    form,
    ui,
    events,
    context,
    functions,
    // Built-in, core (not plugin) AQL result helper - resolves an
    // openEHR-flavored path (archetype-node-id/name predicates included)
    // out of an imported context.aql[...] result. See
    // docs/features/aql-prefill.md and packages/core/src/aql-runtime.
    aql: { resolvePath: resolveAqlResultPath },
    state: {
      get: (key: string) => stateValues.get(key),
      set: (key: string, value: unknown) => stateValues.set(key, value),
      delete: (key: string) => stateValues.delete(key),
    },
    logger: {
      debug: (message: string, details?: unknown) => log('debug', message, details),
      info: (message: string, details?: unknown) => log('info', message, details),
      warn: (message: string, details?: unknown) => log('warn', message, details),
      error: (message: unknown, error?: unknown) => log('error', message, error),
    },
    api: {
      call: (
        operation: string,
        input: unknown,
        options?: { signal?: AbortSignal; timeoutMs?: number },
      ) => callApi(operation, input, options),
      request: (
        request: { connector: string; operation: string; input: unknown },
        options?: { signal?: AbortSignal; timeoutMs?: number },
      ) => {
        if (!request || typeof request.connector !== 'string' || typeof request.operation !== 'string') {
          return Promise.reject(new Error('api.request requires connector and operation.'));
        }
        return callApi(`${request.connector}.${request.operation}`, request.input, options);
      },
    },
  };
}

function setNestedFunction(target: Record<string, any>, packageName: string, name: string, fn: unknown): void {
  if (typeof fn !== 'function') throw new Error(`Custom function ${packageName}.${name} does not export a function.`);
  if (!target[packageName]) target[packageName] = {};
  target[packageName][name] = fn;
}

async function loadRuntimeFunctions(definitions: InitMessage['runtimeFunctions']): Promise<Record<string, any>> {
  const functions = buildGlobalFunctionsObject();
  for (const definition of definitions) {
    const moduleUrl = URL.createObjectURL(new Blob([definition.source], { type: 'text/javascript' }));
    try {
      const module = await import(/* @vite-ignore */ moduleUrl);
      setNestedFunction(functions, definition.packageName, definition.name, module[definition.name]);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
  }
  return functions;
}

async function runLifecycle(name: LifecycleName): Promise<{ cancelled: boolean; message?: string }> {
  const previousEvent = activeEvent;
  activeEvent = name;
  const started = performance.now();
  let cancelled = false;
  let message: string | undefined;
  const lifecycleEvent = {
    cancel(reason?: string) {
      cancelled = true;
      message = reason;
    },
  };
  log('debug', name);
  for (const handler of lifecycleHandlers.get(name) || []) {
    await safeHandler(handler, lifecycleEvent, name);
    if (cancelled) break;
  }
  await waitForIdle();
  log('debug', t('{name} abgeschlossen.', { name }), undefined, Math.round((performance.now() - started) * 100) / 100);
  activeEvent = previousEvent;
  return { cancelled, ...(message ? { message } : {}) };
}

async function loadScript(message: InitMessage): Promise<void> {
  values = { ...message.values };
  context = { ...message.context };
  knownIds = {
    ...EMPTY_IDS,
    ...message.ids,
    repeatableGroups: message.ids.repeatableGroups || [],
    groupFields: message.ids.groupFields || {},
    groupParents: message.ids.groupParents || {},
    saved: message.ids.saved || [],
  };
  viewing = message.stored === true;
  if (viewing) showStored(values);
  requiredFields = new Set(message.requiredFields);
  const prelude = `
const defineFormScript = (setup) => setup;
${SCRIPT_LOCKDOWN}`;
  const functions = await loadRuntimeFunctions(message.runtimeFunctions || []);
  const moduleUrl = URL.createObjectURL(new Blob([prelude, '\n', message.compiled], { type: 'text/javascript' }));
  try {
    const loaded = await import(/* @vite-ignore */ moduleUrl);
    if (typeof loaded.default !== 'function') {
      throw new Error(t('Das Form Script muss defineFormScript(...) als Default Export bereitstellen.'));
    }
    await loaded.default(createSdk(functions));
    assertNoComputedCycle();
    await runAllComputed();
    await waitForIdle();
    await runAllValidators();
    await runLifecycle('onInit');
    post('ready');
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}

async function dispatchUiEvent(id: string, event: 'focus' | 'blur' | 'click'): Promise<void> {
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = `${id}.${event}`;
  activeComponentId = id;
  for (const handler of uiHandlers.get(`${id}:${event}`) || []) {
    await safeHandler(handler, undefined, `${id}.${event}`);
  }
  await waitForIdle();
  activeEvent = previousEvent;
  activeComponentId = previousComponent;
}

async function dispatchGroupChange(change: GroupChangePayload): Promise<void> {
  assertKnown('repeatableGroups', change.groupId);
  const rows = rowsIn(values, change.outer ?? [], change.groupId);
  const row = rows[change.index];
  if (!row) throw new Error(t('Ungültiger Index {index} für Gruppe "{groupId}".', { index: change.index, groupId: change.groupId }));
  rows[change.index] = { ...row, [change.fieldId]: change.value };
  values = withRows(values, change.outer ?? [], change.groupId, rows);
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = `${change.groupId}.onItemChange`;
  activeComponentId = change.fieldId;
  for (const handler of groupChangeHandlers.get(change.groupId) || []) {
    await safeHandler(handler, { ...change, field: change.fieldId }, `${change.groupId}.onItemChange`);
  }
  await runValidatorsForField(change.fieldId);
  await recheckShownMessages(change.fieldId);
  await waitForIdle();
  activeEvent = previousEvent;
  activeComponentId = previousComponent;
}

async function dispatchGroupAdd(
  groupId: string,
  index: number,
  item: Record<string, unknown>,
  outer: RowStep[] = [],
): Promise<void> {
  assertKnown('repeatableGroups', groupId);
  const rows = rowsIn(values, outer, groupId);
  rows.splice(Math.min(Math.max(index, 0), rows.length), 0, { ...item });
  values = withRows(values, outer, groupId, rows);
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = `${groupId}.onAddItem`;
  activeComponentId = groupId;
  for (const handler of groupAddHandlers.get(groupId) || []) {
    await safeHandler(handler, { index, item }, `${groupId}.onAddItem`);
  }
  await runValidatorsForGroup(groupId);
  await waitForIdle();
  activeEvent = previousEvent;
  activeComponentId = previousComponent;
}

async function dispatchGroupRemove(
  groupId: string,
  index: number,
  fallbackItem: Record<string, unknown>,
  outer: RowStep[] = [],
): Promise<void> {
  assertKnown('repeatableGroups', groupId);
  const rows = rowsIn(values, outer, groupId);
  const [removedItem] = rows.splice(index, 1);
  values = withRows(values, outer, groupId, rows);
  const item = removedItem || fallbackItem;
  const previousEvent = activeEvent;
  const previousComponent = activeComponentId;
  activeEvent = `${groupId}.onRemoveItem`;
  activeComponentId = groupId;
  for (const handler of groupRemoveHandlers.get(groupId) || []) {
    await safeHandler(handler, { index, item }, `${groupId}.onRemoveItem`);
  }
  await runValidatorsForGroup(groupId);
  await waitForIdle();
  activeEvent = previousEvent;
  activeComponentId = previousComponent;
}

function cancelRuntimeTasks(): void {
  changeHandlers.forEach((registrations) => registrations.forEach((registration) => {
    if (registration.timer) clearTimeout(registration.timer);
    registration.controller?.abort();
  }));
  pendingApiRequests.forEach((pending, requestId) => {
    post('api:cancel', { requestId });
    pending.reject(new DOMException(t('Form Script Runtime wurde beendet.'), 'AbortError'));
    pending.cleanup();
  });
  pendingApiRequests.clear();
}

workerScope.onmessage = (event) => {
  const message = event.data;
  void (async () => {
    try {
      if (message.type === 'init') {
        applyLanguagePack(message.language);
        await loadScript(message);
        return;
      }
      if (message.type === 'api:response') {
        completeApiRequest(message);
        return;
      }
      if (message.type === 'prefill:resolve') {
        resolvePrefillConflict(message);
        return;
      }
      if (message.type === 'change') {
        values[message.change.id] = message.change.value;
        // A real, host-reported edit - whatever provenance this field had
        // no longer applies once its value changed through some other
        // path than prefillFieldValue()/setFieldValue() above.
        if (message.change.source === 'user') provenance.delete(message.change.id);
        enqueueChange(message.change);
        return;
      }
      if (message.type === 'group-change') {
        await dispatchGroupChange(message.change);
        return;
      }
      if (message.type === 'group-add') {
        await dispatchGroupAdd(message.groupId, message.index, message.item, message.outer);
        return;
      }
      if (message.type === 'group-remove') {
        await dispatchGroupRemove(message.groupId, message.index, message.item, message.outer);
        return;
      }
      if (message.type === 'values') {
        if (message.stored) showStored(message.values);
        else if (message.stored === false) {
          storedIds = undefined;
          viewing = false;
        }
        const changes: ChangePayload[] = [];
        Object.entries(message.values).forEach(([id, value]) => {
          const previousValue = values[id];
          values[id] = value;
          if (message.emitChanges && knownIds.fields.includes(id) && !equal(previousValue, value)) {
            changes.push({ id, value, previousValue, source: message.source, initialLoad: message.source === 'load' });
          }
        });
        enqueueChanges(changes);
        // Rows may have changed places, what is said about them has to follow.
        for (const id of Object.keys(message.values)) if (knownIds.repeatableGroups.includes(id)) await runValidatorsForGroup(id);
        return;
      }
      if (message.type === 'lifecycle') {
        values = { ...message.values };
        await waitForIdle();
        post('response', { requestId: message.requestId, result: await runLifecycle(message.name) });
        return;
      }
      if (message.type === 'validate') {
        values = { ...message.values };
        await waitForIdle();
        post('response', { requestId: message.requestId, result: { errors: await runAllValidators() } });
        return;
      }
      if (message.type === 'ui-event') {
        await dispatchUiEvent(message.id, message.event);
        return;
      }
      if (message.type === 'button') {
        await dispatchUiEvent(message.id, 'click');
        return;
      }
      if (message.type === 'destroy') {
        const result = await runLifecycle('onDestroy');
        cancelRuntimeTasks();
        post('response', { requestId: message.requestId, result });
      }
    } catch (error) {
      log('error', t('Form Script Runtime-Fehler'), error);
      if ('requestId' in message) {
        post('response', {
          requestId: message.requestId,
          result: { cancelled: true, message: plainMessage(error) || t('Form Script Runtime-Fehler') },
        });
      } else if (message.type === 'init') {
        post('init-error', { message: t('Das Script dieses Formulars konnte nicht starten, Berechnungen und Prüfungen fehlen deshalb: {plainMessage}', { plainMessage: plainMessage(error) || t('unbekannter Fehler') }) });
      }
    }
  })();
};
