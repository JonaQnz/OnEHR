import { collectRuntimeFields, getCompositionDefinition, migrateCanonicalFormToV1, normalizeWidgetActions, widgetTakeProblems, type CompositionBlock, type FormDefinitionV1, type FormRuntimeMode, type JsonValue, type WidgetActions, type WidgetTake, currentLanguage, formInLanguage, t } from 'core';
import type { CompositionSession } from '@prisma/client';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { compositionUidFromReference, formLineageId, resolvePublishedVersion } from './formIdentity';

/**
 * Widget actions open documents of a widget inside the surrounding form. What
 * a widget offers is always read from its current configuration: neither the
 * browser nor a document reference from a row grants anything by itself.
 */

/** Actions as the runtime needs them, with the form version to launch. */
export type ResolvedWidgetActions = WidgetActions & { unavailable?: string; /** Only taking over is locked. */ takeUnavailable?: string; /** See optionLabels. */ labels?: Record<string, string> };

type FormRow = { id: string; parent_id: string | null; status: string; canonical_json: unknown };

export function compositionBlock(form: { canonical_json: unknown }, blockId: string): CompositionBlock | undefined {
  const extensions = (form.canonical_json as { extensions?: Record<string, JsonValue> } | null)?.extensions || {};
  return getCompositionDefinition(extensions)?.pages.flatMap((page) => page.blocks).find((block) => block.id === blockId);
}

/** The target is saved with the widget, so mistakes show up there. */
export async function assertWidgetActionForm(actions: WidgetActions | undefined): Promise<void> {
  if (!actions) return;
  for (const id of new Set([actions.formId, ...(actions.take ? [actions.take.formId] : [])])) {
    const form = await prisma.form.findUnique({ where: { id } });
    if (!form) throw new HttpError(422, t('Das Zielformular der Widget-Aktionen gibt es nicht.'));
    if ((form.canonical_json as { extensions?: Record<string, unknown> } | null)?.extensions?.['watehr.composition']) {
      throw new HttpError(422, t('Widget-Aktionen öffnen einen Formularteil, kein zusammengesetztes Formular.'));
    }
  }
}

export const formDefinition = (form: { id: string; canonical_json: unknown }): FormDefinitionV1 =>
  migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id);

async function publishedForm(id: string) {
  const form = await prisma.form.findUnique({ where: { id } });
  return form && await resolvePublishedVersion(form);
}

/**
 * The forms a take-over reads from and writes to, as published now. Either
 * may have changed since the mapping was made, so it is checked every time.
 */
export async function resolveWidgetTake(actions: WidgetActions & { take: WidgetTake }, caseId?: string) {
  const [source, target] = await Promise.all([publishedForm(actions.formId), publishedForm(actions.take.formId)]);
  if (!source || !target) return { unavailable: t('Übernehmen ist gesperrt: Eines der beiden Formulare ist nicht veröffentlicht.') };
  const problems = widgetTakeProblems(formDefinition(source), formDefinition(target), actions.take);
  if (problems.length) return { target, unavailable: t('Übernehmen ist gesperrt, die Feldzuordnung ist unvollständig: {problems}', { problems: problems.join(' ') }) };
  // A missing case is unknown, never "valid for the whole patient".
  if (!caseId && actions.take.fields.some((field) => field.fromCase)) return { target, unavailable: t('Übernehmen ist gesperrt: Dafür muss ein Fall ausgewählt sein.') };
  return { source, target };
}

/**
 * How the form words its choices in the language of the reader, by the text the template prescribes for the
 * document. A query returns the latter ("Active"), people chose "Aktiv".
 * Leaves out what two fields word differently.
 */
export function optionLabels(definition: Pick<FormDefinitionV1, 'layout' | 'locales' | 'settings'>): Record<string, string> {
  const labels = new Map<string, string | undefined>();
  for (const { options } of collectRuntimeFields(formInLanguage(definition, currentLanguage()))) {
    for (const { rmValue, text } of options) {
      if (rmValue && text) labels.set(rmValue, labels.has(rmValue) && labels.get(rmValue) !== text ? undefined : text);
    }
  }
  return Object.fromEntries([...labels].filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== entry[0]));
}

/** A widget is no release: it always opens the latest published version. */
export async function resolveWidgetActions(configuration: unknown, caseId?: string): Promise<ResolvedWidgetActions | undefined> {
  const actions = normalizeWidgetActions((configuration as { actions?: unknown } | null)?.actions);
  if (!actions) return undefined;
  const form = await publishedForm(actions.formId);
  if (!form) return { ...actions, unavailable: t('Das Zielformular ist nicht veröffentlicht.') };
  // Only wording: a definition that cannot be read must not take the widget down.
  let labels: Record<string, string> = {};
  try { labels = optionLabels(formDefinition(form)); } catch { /* the stored text is shown instead */ }
  const resolved = { ...actions, formId: form.id, ...(Object.keys(labels).length ? { labels } : {}) };
  if (!actions.take) return resolved;
  const take = await resolveWidgetTake({ ...actions, take: actions.take }, caseId);
  return {
    ...resolved, take: { ...actions.take, ...(take.target ? { formId: take.target.id } : {}) },
    ...(take.unavailable ? { takeUnavailable: take.unavailable } : {}),
  };
}

/** Whether the widget in this block lets the user start `form` in `mode`; with
 * `source`, as a new document taken over from that one. Returns its actions. */
export async function assertWidgetAction(block: Extract<CompositionBlock, { type: 'data' }>, form: FormRow, mode: FormRuntimeMode, parentMode: string, reference?: string | null, source?: string | null): Promise<WidgetActions> {
  const widget = block.widgetId ? await prisma.dataWidget.findFirst({ where: { id: block.widgetId, enabled: true } }) : null;
  const actions = normalizeWidgetActions((widget?.configuration as { actions?: unknown } | undefined)?.actions);
  const targetId = source ? actions?.take?.formId : actions?.formId;
  const target = targetId && await prisma.form.findUnique({ where: { id: targetId } });
  if (!actions || !target || formLineageId(target) !== formLineageId(form)) {
    throw new HttpError(422, 'This Form Section is not an action of the referenced widget');
  }
  const allowed = source ? mode === 'create' : mode === 'view' ? actions.open : mode === 'edit' ? actions.edit : mode === 'create' && actions.create;
  if (!allowed || (parentMode === 'view' && mode !== 'view')) throw new HttpError(403, t('Diese Aktion ist hier nicht erlaubt.'));
  if ((source || mode !== 'create') && !compositionUidFromReference(source || reference)) throw new HttpError(422, t('Diese Zeile verweist auf kein Dokument.'));
  return actions;
}

/** Within one form a document is taken over once, whether already saved or not. */
export async function assertNotTakenOver(parent: Pick<CompositionSession, 'childSessionGroups'>, reference: string, ownSessionId?: string): Promise<void> {
  const uid = compositionUidFromReference(reference);
  const ids = Object.values((parent.childSessionGroups || {}) as Record<string, string[]>).flat().filter((id) => id !== ownSessionId);
  const taken = ids.length ? await prisma.formSession.findMany({
    where: { id: { in: ids }, sourceReference: { not: null }, status: { not: 'cancelled' } }, select: { sourceReference: true },
  }) : [];
  if (taken.some((row) => compositionUidFromReference(row.sourceReference) === uid)) {
    throw new HttpError(409, t('Dieses Dokument wurde in diesem Formular bereits übernommen.'), { code: 'DOCUMENT_ALREADY_TAKEN' });
  }
}

/**
 * One document is edited only once per form; two editors would compete.
 * `widgetBlockIds` looks at documents opened from widgets alone, so forms without
 * widget actions behave as before.
 */
export async function assertDocumentNotOpen(parent: Pick<CompositionSession, 'childSessions' | 'childSessionGroups'>, reference: string | null | undefined, options: { ownSessionId?: string; widgetBlockIds?: string[] } = {}): Promise<void> {
  const uid = compositionUidFromReference(reference);
  if (!uid) return;
  const groups = (parent.childSessionGroups || {}) as Record<string, string[]>;
  const ids = (options.widgetBlockIds
    ? options.widgetBlockIds.flatMap((blockId) => groups[blockId] || [])
    : [...Object.values((parent.childSessions || {}) as Record<string, string>), ...Object.values(groups).flat()])
    .filter((id) => id !== options.ownSessionId);
  const open = ids.length ? await prisma.formSession.findMany({
    where: { id: { in: ids }, mode: 'edit', status: { notIn: ['submitted', 'cancelled'] } },
    select: { providerReference: true, draftReference: true },
  }) : [];
  if (open.some((row) => compositionUidFromReference(row.providerReference) === uid || compositionUidFromReference(row.draftReference) === uid)) {
    throw new HttpError(409, t('Dieses Dokument wird in diesem Formular bereits bearbeitet.'), { code: 'DOCUMENT_ALREADY_OPEN' });
  }
}
