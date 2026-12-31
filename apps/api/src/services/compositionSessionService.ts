import { withTransactionLock } from '../db/transactionLock';
import { hasPinnedSections } from './formIdentity';
import prisma from '../db/prisma';
import type { CompositionSession, Prisma } from '@prisma/client';
import { getCompositionDefinition, isFormRuntimeMode, isReadOnlySection, sectionBehavior, summarizeCompositionSession, type CompositionFormBlock, type FormRuntimeMode, t } from 'core';
import { getOpenEhrFormOptions } from 'openehr-engine';
import { HttpError } from '../middleware/errorHandler';
import { formsShareLineage, getFormSession, validateFormSession, type SessionActor } from './formSessionService';
import { provideFormInstanceTemplate } from './formInstanceTemplate';
import { resolvePatientReference } from './patientService';
import { assertWritableMode } from './formSessionLifecycle';
import { getConfig, resolveSessionAlwaysNew } from './configService';
import { assertDocumentNotOpen, assertNotTakenOver, assertWidgetAction, compositionBlock } from './widgetActionService';
import { planSections, type SectionPlan, type SkippedSection } from './savePlan';

export type CompositionSessionActor = SessionActor;
type ChildMap = Record<string, string>;
type ChildGroupMap = Record<string, string[]>;
type ChildSummary = { revision?: number; blockId: string; sessionId?: string; formId: string; status: string; valid?: boolean; issues?: Array<{ path: string; code: string; message: string }>; manualAdd?: boolean; instanceIndex?: number; optional?: boolean; saveDefaults?: boolean; readOnly?: boolean; whenMissing?: 'create' | 'none'; widget?: boolean; mode?: string; reference?: string; /** The document version it was taken over from. */ source?: string; plan?: SectionPlan };
type ExpectedChild = { blockId: string; formId: string; manualAdd: boolean; requireAtLeastOne: boolean; optional: boolean; saveDefaults: boolean; block: CompositionFormBlock; widget?: boolean };

export interface PublicCompositionSession {
  id: string;
  compositionFormId: string;
  compositionVersion: string;
  patientId: string;
  patientNamespace?: string;
  ehrId?: string;
  mode: FormRuntimeMode;
  status: 'draft' | 'in_progress' | 'ready' | 'submitted' | 'failed' | 'cancelled';
  childSessions: Record<string, string>;
  /** Instance lists for manualAdd blocks only - see childSessionGroups on
   * the CompositionSession model. Always present (possibly {}) so callers
   * never have to special-case its absence. */
  childSessionGroups: Record<string, string[]>;
  children: ChildSummary[];
  progress: { total: number; started: number; ready: number; submitted: number };
  revision: number;
  createdAt: string;
  updatedAt: string;
}

function text(value: unknown, field: string): string { if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`); return value.trim(); }
function isMap(value: unknown): value is ChildMap { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) && Object.values(value as Record<string, unknown>).every((id) => typeof id === 'string'); }
function isGroupMap(value: unknown): value is ChildGroupMap { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) && Object.values(value as Record<string, unknown>).every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string')); }
function owner(record: { userId: string }, actor: CompositionSessionActor): void { if (record.userId !== actor.userId) throw new HttpError(403, 'You do not have access to this composition session'); }

async function compositionFor(id: string, publishedOnly = false) {
  const form = await prisma.form.findUnique({ where: { id } });
  if (!form) throw new HttpError(404, 'Composition not found');
  if (publishedOnly && form.status !== 'published') throw new HttpError(409, 'Only published compositions can be run');
  return { form, expected: expectedChildren(form) };
}

function expectedChildren(form: { canonical_json: unknown }) {
  const definition = getCompositionDefinition((form.canonical_json as any).extensions || {});
  if (!definition) throw new HttpError(422, 'Form is not a Composition');
  const expected = definition.pages.flatMap((page) => page.blocks).flatMap((block): ExpectedChild[] => {
    // Documents opened from a widget: any number, each with its own form.
    if (block.type === 'data') return block.widgetId ? [{ blockId: block.id, formId: '', manualAdd: true, requireAtLeastOne: false, optional: true, saveDefaults: false, block: { id: block.id, type: 'form', formId: '' }, widget: true }] : [];
    return block.type === 'form' ? [{ blockId: block.id, formId: block.formId, manualAdd: block.manualAdd === true, requireAtLeastOne: block.requireAtLeastOne === true, optional: block.optional === true, saveDefaults: block.saveDefaults === true, block }] : [];
  });
  return expected;
}

function childLinks(record: { childSessions: unknown; childSessionGroups?: unknown }) {
  const childSessions: ChildMap = isMap(record.childSessions) ? record.childSessions : {};
  const childSessionGroups: ChildGroupMap = isGroupMap(record.childSessionGroups) ? record.childSessionGroups : {};
  const ids = [...Object.values(childSessions), ...Object.values(childSessionGroups).flat()];
  return { childSessions, childSessionGroups, ids };
}

async function childIndex(ids: string[], db: Prisma.TransactionClient = prisma) {
  const rows = ids.length ? await db.formSession.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, status: true, revision: true, validation: true, formId: true, mode: true, providerReference: true, draftReference: true, sourceReference: true },
  }) : [];
  return new Map(rows.map(row => [row.id, row]));
}

/** Sections the committed saves of these sessions (or, without ids, of all) left out, by session id. */
async function skippedSections(ids?: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, SkippedSection[]>> {
  const rows = !ids || ids.length ? await db.clinicalTransaction.findMany({
    where: { ...(ids ? { compositionSessionId: { in: ids } } : {}), status: 'committed' },
    select: { compositionSessionId: true, skipped: true },
  }) : [];
  const result = new Map<string, SkippedSection[]>();
  for (const row of rows) {
    if (!Array.isArray(row.skipped)) continue;
    result.set(row.compositionSessionId, [...(result.get(row.compositionSessionId) || []), ...(row.skipped as unknown as SkippedSection[])]);
  }
  return result;
}

/**
 * How far each of these documents is. The stored status only knows "started";
 * the real one follows from the sections, exactly as in the patient record.
 */
export async function currentStatuses(
  records: Array<Pick<CompositionSession, 'id' | 'compositionFormId' | 'status' | 'mode' | 'childSessions' | 'childSessionGroups'>>,
  forms: ReadonlyMap<string, { canonical_json: unknown }>, sections: ReadonlyArray<{ id: string; status: string; revision: number }>,
): Promise<Map<string, string>> {
  const rows = new Map(sections.map(row => [row.id, row])) as unknown as Awaited<ReturnType<typeof childIndex>>;
  const skipped = records.length ? await skippedSections() : new Map<string, SkippedSection[]>();
  const expected = new Map<string, ExpectedChild[] | undefined>();
  return new Map(records.map(record => {
    if (!expected.has(record.compositionFormId)) {
      const form = forms.get(record.compositionFormId);
      try { expected.set(record.compositionFormId, form && expectedChildren(form)); } catch { expected.set(record.compositionFormId, undefined); }
    }
    const children = expected.get(record.compositionFormId);
    return [record.id, children ? summarizeSections(record, children, childLinks(record), rows, skipped.get(record.id)).status : String(record.status)];
  }));
}

async function publicSession(record: any, actor: CompositionSessionActor): Promise<PublicCompositionSession> {
  owner(record, actor);
  const { expected } = await compositionFor(record.compositionFormId);
  const links = childLinks(record);
  const [rows, skipped] = await Promise.all([childIndex(links.ids), skippedSections([record.id])]);
  return summarizeSession(record, expected, links, rows, skipped.get(record.id));
}

function summarizeSession(record: any, expected: ExpectedChild[], links: ReturnType<typeof childLinks>,
  rows: Awaited<ReturnType<typeof childIndex>>, skipped?: SkippedSection[]): PublicCompositionSession {
  const { childSessions, childSessionGroups } = links;
  const { children, progress, status } = summarizeSections(record, expected, links, rows, skipped);
  return { id: record.id, compositionFormId: record.compositionFormId, compositionVersion: record.compositionVersion, patientId: record.patientId, ...(record.patientNamespace ? { patientNamespace: record.patientNamespace } : {}), ...(record.ehrId ? { ehrId: record.ehrId } : {}), mode: record.mode as FormRuntimeMode, status, childSessions, childSessionGroups, children, progress, revision: record.revision, createdAt: record.createdAt.toISOString(), updatedAt: record.updatedAt.toISOString() };
}

/** The sections of a document and what follows from them. */
function summarizeSections(record: Pick<CompositionSession, 'mode' | 'status'>, expected: ExpectedChild[], links: ReturnType<typeof childLinks>,
  rows: Awaited<ReturnType<typeof childIndex>>, skipped: SkippedSection[] = []) {
  const { childSessions, childSessionGroups } = links;
  const summarize = (expectedChild: ExpectedChild, sessionId: string | undefined, instanceIndex?: number): ChildSummary => {
    const session = sessionId ? rows.get(sessionId) : undefined;
    const issues = session && Array.isArray(session.validation) ? session.validation as any : [];
    // `valid: false` reads as "checked and found invalid" - only report it
    // once that's actually true. A freshly-attached or since-edited block
    // that simply hasn't been through validate_form_session/
    // validate_composition_session yet has neither a 'ready'/'submitted'
    // status nor any recorded issues, so `valid` is omitted entirely rather
    // than defaulting to false (which validate_composition_session already
    // correctly flips once it actually runs).
    // Holds only until the section is opened or edited again.
    const leftOut = session?.status !== 'submitted' && skipped.some(item => item.blockId === expectedChild.blockId
      && item.formSessionId === sessionId && item.revision === session?.revision);
    const hasBeenAssessed = session && !leftOut ? (session.status === 'ready' || session.status === 'submitted' || issues.length > 0) : false;
    return {
      blockId: expectedChild.blockId,
      formId: expectedChild.widget ? session?.formId || '' : expectedChild.formId,
      ...(sessionId ? { sessionId } : {}),
      status: leftOut ? 'skipped' : session?.status || 'not_started',
      ...(session ? { revision: session.revision } : {}),
      ...(session ? {
        ...(hasBeenAssessed ? { valid: session.status === 'ready' || session.status === 'submitted' } : {}),
        issues: leftOut ? [] : issues,
      } : {}),
      ...(expectedChild.optional ? { optional: true } : {}),
      ...(expectedChild.saveDefaults ? { saveDefaults: true } : {}),
      ...(expectedChild.manualAdd ? { manualAdd: true } : {}),
      ...(expectedChild.widget ? { widget: true } : {}),
      ...(isReadOnlySection(expectedChild.block, record.mode) ? { readOnly: true } : {}),
      ...(expectedChild.block.whenMissing ? { whenMissing: expectedChild.block.whenMissing } : {}),
      ...(instanceIndex !== undefined ? { instanceIndex } : {}),
      ...(session ? { mode: session.mode, ...(session.providerReference || session.draftReference ? { reference: (session.providerReference || session.draftReference)! } : {}), ...(session.sourceReference ? { source: session.sourceReference } : {}) } : {}),
    };
  };
  const children = expected.flatMap((expectedChild): ChildSummary[] => {
    if (!expectedChild.manualAdd) return [summarize(expectedChild, childSessions[expectedChild.blockId])];
    const instanceIds = childSessionGroups[expectedChild.blockId] || [];
    if (instanceIds.length === 0) {
      // A manualAdd block the clinician hasn't touched at all contributes
      // nothing to progress unless the designer explicitly required at
      // least one instance - matching "nicht verpflichtend, außer explizit
      // konfiguriert". When required, a synthetic not-started entry (no
      // sessionId) keeps it visible in the progress panel and blocks
      // validateCompositionSession until an instance actually exists.
      return expectedChild.requireAtLeastOne ? [summarize(expectedChild, undefined)] : [];
    }
    return instanceIds.map((sessionId: string, index: number) => summarize(expectedChild, sessionId, index + 1));
  });
  const { progress, status: nextStatus } = summarizeCompositionSession(children);
  // Read models derive current progress without mutating revision or timestamps.
  const status = record.status === 'cancelled' ? 'cancelled' : nextStatus;
  return { children, progress, status: status as PublicCompositionSession['status'] };
}

/**
 * Why a form must not be started: EHRbase would refuse it when it is saved,
 * after all the work of filling it in. If EHRbase cannot be reached the form
 * starts, because its draft is kept here until it can be saved.
 */
async function storageProblem(expected: ExpectedChild[], mode: FormRuntimeMode): Promise<HttpError | undefined> {
  const sections = mode === 'view' ? [] : expected.filter((child) => !child.widget && !isReadOnlySection(child.block, mode));
  if (!sections.length) return undefined;
  const { state } = await provideFormInstanceTemplate();
  if (state !== 'missing' && state !== 'denied') return undefined;
  // Forms that are sent to a plugin do not end up in EHRbase.
  const forms = await prisma.form.findMany({ where: { id: { in: sections.map((child) => child.formId) } }, select: { canonical_json: true } });
  const target = (form: { canonical_json: unknown }) => (form.canonical_json as { settings?: { submission?: { providerId?: string } } } | null)?.settings?.submission?.providerId || 'ehrbase';
  if (forms.length && forms.every((form) => target(form) !== 'ehrbase')) return undefined;
  return new HttpError(409, state === 'missing'
    ? t('Das Formular startet nicht, weil es sich nicht speichern ließe: In EHRbase fehlt das Template für ausgefüllte Formulare. Die Administration kann es unter „Einstellungen“ → „Verbindungen“ prüfen.')
    : t('Das Formular startet nicht, weil es sich nicht speichern ließe: EHRbase erlaubt keinen Zugriff auf Templates. Die Administration kann das unter „Einstellungen“ → „Verbindungen“ prüfen.'), { code: 'FORM_INSTANCE_TEMPLATE_MISSING' });
}

export async function startCompositionSession(input: { compositionFormId: string; patientId: string; patientNamespace?: string; ehrId?: string; mode?: FormRuntimeMode; forceNew?: boolean }, actor: CompositionSessionActor): Promise<PublicCompositionSession> {
  const compositionFormId = text(input.compositionFormId, 'compositionFormId');
  const requestedPatientId = text(input.patientId, 'patientId');
  const requestedNamespace = input.patientNamespace?.trim() || undefined;
  // Form launches canonicalize a local patient UUID/EHR id to the clinical
  // subject id. Composition sessions must use the exact same identity.
  const patient = await resolvePatientReference(requestedPatientId, requestedNamespace);
  const patientId = patient?.patientId || requestedPatientId;
  const patientNamespace = patient?.patientNamespace || requestedNamespace;
  const ehrId = patient?.ehrId || input.ehrId?.trim() || undefined;
  const mode = input.mode || 'create';
  if (!isFormRuntimeMode(mode)) throw new HttpError(400, 'mode must be create, edit, view, or prefill');
  const { form, expected } = await compositionFor(compositionFormId, true);
  // A Composition authored with storageStrategy 'always_new' opts out of
  // resuming a still-open session entirely - e.g. a Composition that just
  // groups a handful of single-shot forms and is meant to be launched fresh
  // every time, as opposed to the default (and far more common) case of a
  // long-running clinical process that should always pick back up where it
  // left off. Same override forceNew already gives per-launch, as the
  // form's own default. Unset defers to the connection-wide
  // sessionReuseDefault (see resolveSessionAlwaysNew), itself defaulting to
  // 'reuse' - unchanged behavior for every Composition that sets nothing.
  const alwaysNew = resolveSessionAlwaysNew(getOpenEhrFormOptions(form.canonical_json as any).storageStrategy, getConfig().sessionReuseDefault);
  const create = (db: Prisma.TransactionClient) => db.compositionSession.create({ data: { compositionFormId, compositionVersion: form.version, patientId, patientNamespace: patientNamespace || null, ehrId: ehrId || null, userId: actor.userId, authMode: actor.authMode, mode, status: 'draft', childSessions: {} } });
  const problem = await storageProblem(expected, mode);
  if (input.forceNew || alwaysNew) {
    if (problem) throw problem;
    return publicSession(await create(prisma), actor);
  }
  const key = JSON.stringify(['composition', compositionFormId, patientId, patientNamespace || null, actor.userId, mode]);
  return withTransactionLock(key, async tx => {
    const reusable = await tx.compositionSession.findFirst({ where: { compositionFormId, patientId, patientNamespace: patientNamespace || null, userId: actor.userId, mode, status: { in: ['draft', 'in_progress', 'ready', 'failed'] } }, orderBy: { updatedAt: 'desc' } });
    if (reusable) {
      const links = childLinks(reusable);
      const rows = await childIndex(links.ids, tx);
      const skipped = await skippedSections([reusable.id], tx);
      const current = summarizeSession(reusable, expected, links, rows, skipped.get(reusable.id));
      // What has been entered already stays accessible.
      if (current.status !== 'submitted') return current;
    }
    if (problem) throw problem;
    const created = await create(tx);
    return summarizeSession(created, expected, childLinks(created), new Map());
  });
}

export async function getCompositionSessionsForPatient(patientId: string, actor: CompositionSessionActor, patientNamespace?: string): Promise<PublicCompositionSession[]> {
  const patient = text(patientId, 'patientId');
  const records = await prisma.compositionSession.findMany({
    where: {
      patientId: patient,
      ...(patientNamespace ? { patientNamespace } : {}),
      userId: actor.userId,
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!records.length) return [];
  const links = records.map(childLinks);
  const formIds = [...new Set(records.map(row => row.compositionFormId))];
  const [forms, children, skipped] = await Promise.all([
    prisma.form.findMany({ where: { id: { in: formIds } }, select: { id: true, canonical_json: true } }),
    childIndex(links.flatMap(link => link.ids)),
    skippedSections(records.map(row => row.id)),
  ]);
  const definitions = new Map<string, ExpectedChild[]>();
  for (const form of forms) {
    try {
      definitions.set(form.id, expectedChildren(form));
    } catch {
      console.warn('[compositionSessionService] Invalid composition definition');
    }
  }
  return records.flatMap((record, index) => {
    const expected = definitions.get(record.compositionFormId);
    return expected ? [summarizeSession(record, expected, links[index], children, skipped.get(record.id))] : [];
  });
}

export async function getCompositionSession(id: string, actor: CompositionSessionActor): Promise<PublicCompositionSession> {
  const record = await prisma.compositionSession.findUnique({ where: { id: text(id, 'id') } });
  if (!record) throw new HttpError(404, 'Composition session not found'); owner(record, actor); return publicSession(record, actor);
}

// A page launches several sections concurrently. Every retry must still
// match the revision it used to rebuild the JSON links.
async function updateLinks(
  record: CompositionSession,
  actor: CompositionSessionActor,
  changes: (current: CompositionSession) => Prisma.CompositionSessionUpdateManyMutationInput,
): Promise<PublicCompositionSession> {
  let current = record;
  for (let attempt = 0; attempt < 12; attempt++) {
    const updated = await prisma.compositionSession.updateMany({
      where: { id: current.id, revision: current.revision },
      data: { ...changes(current), revision: { increment: 1 } },
    });
    const fresh = await prisma.compositionSession.findUnique({ where: { id: current.id } });
    if (!fresh) throw new HttpError(404, 'Composition session not found');
    owner(fresh, actor);
    if (updated.count) return publicSession(fresh, actor);
    if (fresh.patientId !== record.patientId || fresh.patientNamespace !== record.patientNamespace
      || fresh.ehrId !== record.ehrId || fresh.mode !== record.mode) break;
    current = fresh;
  }
  throw new HttpError(409, 'Composition changed while updating its sections');
}

export async function attachCompositionChild(id: string, blockId: string, childSessionId: string, actor: CompositionSessionActor, options: { asNewInstance?: boolean } = {}): Promise<PublicCompositionSession> {
  const record = await prisma.compositionSession.findUnique({ where: { id: text(id, 'id') } });
  if (!record) throw new HttpError(404, 'Composition session not found'); owner(record, actor);
  const { form, expected } = await compositionFor(record.compositionFormId);
  const expectedChild = expected.find((item) => item.blockId === text(blockId, 'blockId'));
  if (!expectedChild) throw new HttpError(404, 'Composition form block not found');
  const asNewInstance = options.asNewInstance === true;
  if (asNewInstance && !expectedChild.manualAdd) throw new HttpError(422, `Composition block '${expectedChild.blockId}' does not allow multiple instances`);
  // A manualAdd block is never auto-attached through the ordinary 1:1 path -
  // it only ever grows through the explicit "+ instance" flow below, so a
  // plain (non-asNewInstance) attach against one is a caller bug, not a
  // legitimate resume.
  if (!asNewInstance && expectedChild.manualAdd) throw new HttpError(422, `Composition block '${expectedChild.blockId}' requires asNewInstance - use POST .../instances`);
  const child = await getFormSession(text(childSessionId, 'childSessionId'), actor);
  const parentPatient = await resolvePatientReference(record.patientId, record.patientNamespace || undefined);
  const canonicalParentId = parentPatient?.patientId || record.patientId;
  // Older compositions follow published siblings. New releases pin the exact row.
  if (expectedChild.widget) {
    const block = compositionBlock(form, expectedChild.blockId);
    const section = await prisma.form.findUnique({ where: { id: child.formId } });
    if (block?.type !== 'data' || !section || child.mode === 'view') throw new HttpError(422, 'Child form session does not match this composition context');
    await assertWidgetAction(block, section, child.mode, record.mode, child.providerReference, child.sourceReference);
    if (child.sourceReference) await assertNotTakenOver(record, child.sourceReference, child.id);
    if (child.mode === 'edit') await assertDocumentNotOpen(record, child.providerReference, { ownSessionId: child.id });
  } else if (child.mode === 'edit') {
    await assertDocumentNotOpen(record, child.providerReference, { ownSessionId: child.id, widgetBlockIds: expected.filter((item) => item.widget).map((item) => item.blockId) });
  }
  const modeMatches = expectedChild.widget ? true : expectedChild.block.mode ? child.mode === sectionBehavior(expectedChild.block, record.mode).mode : (record.mode === 'view') === (child.mode === 'view');
  if (!modeMatches) throw new HttpError(403, 'Child session mode does not match this composition');
  if ((expectedChild.widget ? false : hasPinnedSections(form) ? child.formId !== expectedChild.formId : !(await formsShareLineage(child.formId, expectedChild.formId)))
    || child.patientId !== canonicalParentId
    || (child.patientNamespace ?? null) !== (parentPatient?.patientNamespace ?? record.patientNamespace ?? null)
    || (record.patientNamespace && record.patientNamespace !== child.patientNamespace)
    || (record.ehrId && child.ehrId && record.ehrId !== child.ehrId)
    || (parentPatient?.ehrId && child.ehrId && parentPatient.ehrId !== child.ehrId)
    || (record.ehrId && parentPatient?.ehrId && record.ehrId !== parentPatient.ehrId)) {
    throw new HttpError(422, 'Child form session does not match this composition context');
  }
  const patientFields = { patientId: canonicalParentId, patientNamespace: parentPatient?.patientNamespace || record.patientNamespace, ehrId: parentPatient?.ehrId || record.ehrId };
  const nextData = (base: { childSessions: unknown; childSessionGroups: unknown }) => {
    if (!asNewInstance) {
      const children = isMap(base.childSessions) ? base.childSessions : {};
      return { childSessions: { ...children, [expectedChild.blockId]: child.id } };
    }
    const groups = isGroupMap(base.childSessionGroups) ? base.childSessionGroups : {};
    const existing = groups[expectedChild.blockId] || [];
    if (existing.includes(child.id)) return { childSessionGroups: groups }; // already attached - no-op
    return { childSessionGroups: { ...groups, [expectedChild.blockId]: [...existing, child.id] } };
  };
  // The section names the form it belongs to as well. Usually it was started here already.
  const place = { compositionSessionId: record.id, blockId: expectedChild.blockId };
  await prisma.formSession.updateMany({
    where: { id: child.id, OR: [{ compositionSessionId: null }, { compositionSessionId: { not: place.compositionSessionId } }, { blockId: null }, { blockId: { not: place.blockId } }] },
    data: place,
  });
  return updateLinks(record, actor, current => ({ ...patientFields, ...nextData(current), status: 'in_progress' }));
}

/** Puts a section that was changed later in the place of the one the form was saved with. */
export async function replaceSection(tx: Prisma.TransactionClient, id: string, savedId: string, changedId: string): Promise<void> {
  const record = await tx.compositionSession.findUnique({ where: { id } });
  if (!record) throw new HttpError(404, 'Composition session not found');
  const { childSessions, childSessionGroups } = childLinks(record);
  const current = (sessionId: string) => (sessionId === savedId ? changedId : sessionId);
  const { count } = await tx.compositionSession.updateMany({
    where: { id, revision: record.revision },
    data: {
      childSessions: Object.fromEntries(Object.entries(childSessions).map(([blockId, sessionId]) => [blockId, current(sessionId)])),
      childSessionGroups: Object.fromEntries(Object.entries(childSessionGroups).map(([blockId, ids]) => [blockId, ids.map(current)])),
      revision: { increment: 1 },
    },
  });
  if (!count) throw new HttpError(409, 'Composition changed while updating its sections');
}

/**
 * Detaches one instance of a manualAdd block - metadata-only, never deletes
 * the underlying FormSession row (harmless to leave orphaned; a future
 * cleanup pass could sweep those, out of scope here). Refuses to detach an
 * already-submitted instance - once real clinical data has been saved for
 * it, removing it from the composition would silently hide, not undo, that
 * save.
 */
export async function removeCompositionInstance(id: string, blockId: string, childSessionId: string, actor: CompositionSessionActor): Promise<PublicCompositionSession> {
  const record = await prisma.compositionSession.findUnique({ where: { id: text(id, 'id') } });
  if (!record) throw new HttpError(404, 'Composition session not found'); owner(record, actor);
  const { expected } = await compositionFor(record.compositionFormId);
  const expectedChild = expected.find((item) => item.blockId === text(blockId, 'blockId'));
  if (!expectedChild) throw new HttpError(404, 'Composition form block not found');
  if (!expectedChild.manualAdd) throw new HttpError(422, `Composition block '${expectedChild.blockId}' does not allow multiple instances`);
  const sessionId = text(childSessionId, 'childSessionId');
  assertWritableMode(record.mode);
  const child = await getFormSession(sessionId, actor);
  if (child && (child.status === 'submitted')) throw new HttpError(409, t('Bereits abgesendete Einträge können nicht entfernt werden.'));
  const removeFrom = (groups: unknown): ChildGroupMap => {
    const map = isGroupMap(groups) ? groups : {};
    const existing = map[expectedChild.blockId] || [];
    return { ...map, [expectedChild.blockId]: existing.filter((existingId) => existingId !== sessionId) };
  };
  return updateLinks(record, actor, current => ({ childSessionGroups: removeFrom(current.childSessionGroups) }));
}

export async function validateCompositionSession(id: string, actor: CompositionSessionActor, expectedRevisions?: Record<string, number>): Promise<{ session: PublicCompositionSession; valid: boolean; children: ChildSummary[] }> {
  const record = await prisma.compositionSession.findUnique({ where: { id: text(id, 'id') } });
  if (!record) throw new HttpError(404, 'Composition session not found'); owner(record, actor);
  assertWritableMode(record.mode);
  const baseline = await publicSession(record, actor);
  const conflict = () => new HttpError(409, t('Ein Formularteil wurde inzwischen geändert. Bitte neu laden.'), { code: 'SESSION_REVISION_CONFLICT' });
  const expected = new Map(Object.entries(expectedRevisions ?? {}));
  for (const [key, revision] of expected) {
    if (!baseline.children.some(child => child.sessionId === key && child.revision === revision)) throw conflict();
  }
  // Another tab may have attached a new instance after the browser checked
  // its editors. Reject incomplete snapshots before running any child hooks.
  // A section with nothing to save needs no open editor.
  const before = await planSections(baseline.children);
  if (expectedRevisions !== undefined && baseline.children.some((child, index) =>
    child.sessionId && child.status !== 'submitted' && before[index]?.operation !== 'skip' && !expected.has(child.sessionId)
  )) throw conflict();
  const checked = new Map<string, number>();
  for (const [index, child] of baseline.children.entries()) {
    // Neither validation nor plugin hooks run where nobody entered anything.
    if (!child.sessionId || child.status === 'submitted' || before[index]?.operation === 'skip') continue;
    const result = await validateFormSession(child.sessionId, actor, child.revision);
    checked.set(child.sessionId, result.session.revision);
  }
  const session = await getCompositionSession(record.id, actor);
  if (session.revision !== baseline.revision || session.children.some(child =>
    child.sessionId && checked.has(child.sessionId) && checked.get(child.sessionId) !== child.revision
  )) throw conflict();
  // Planned again: a plugin hook may have changed values while validating.
  const children = withPlan(session.children, await planSections(session.children, {
    context: {
      mode: session.mode, patientId: session.patientId, ...(session.patientNamespace ? { patientNamespace: session.patientNamespace } : {}),
      ...(session.ehrId ? { ehrId: session.ehrId } : {}), userId: actor.userId, authMode: actor.authMode,
    },
  }));
  const valid = children.length > 0 && children.every((child) => child.plan?.operation !== 'blocked');
  return { session: { ...session, children }, valid, children };
}

function withPlan(children: ChildSummary[], plans: Array<SectionPlan | undefined>): ChildSummary[] {
  return children.map((child, index) => {
    const plan = plans[index];
    if (!plan) return child;
    if (plan.operation !== 'skip') return { ...child, plan };
    // Issues of a section that is not saved are no reason to stop.
    const { valid: _valid, issues: _issues, ...rest } = child;
    return { ...rest, plan };
  });
}

/** What saving now would do with each section; validates and writes nothing. */
export async function getSavePlan(id: string, actor: CompositionSessionActor): Promise<{ children: ChildSummary[] }> {
  const session = await getCompositionSession(id, actor);
  assertWritableMode(session.mode);
  return { children: withPlan(session.children, await planSections(session.children)) };
}
