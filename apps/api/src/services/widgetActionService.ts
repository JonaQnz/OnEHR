import { getCompositionDefinition, normalizeWidgetActions, type CompositionBlock, type FormRuntimeMode, type JsonValue, type WidgetActions } from 'core';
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
export type ResolvedWidgetActions = WidgetActions & { unavailable?: string };

type FormRow = { id: string; parent_id: string | null; status: string; canonical_json: unknown };

export function compositionBlock(form: { canonical_json: unknown }, blockId: string): CompositionBlock | undefined {
  const extensions = (form.canonical_json as { extensions?: Record<string, JsonValue> } | null)?.extensions || {};
  return getCompositionDefinition(extensions)?.pages.flatMap((page) => page.blocks).find((block) => block.id === blockId);
}

/** The target is saved with the widget, so mistakes show up there. */
export async function assertWidgetActionForm(actions: WidgetActions | undefined): Promise<void> {
  if (!actions) return;
  const form = await prisma.form.findUnique({ where: { id: actions.formId } });
  if (!form) throw new HttpError(422, 'Das Zielformular der Widget-Aktionen gibt es nicht.');
  if ((form.canonical_json as { extensions?: Record<string, unknown> } | null)?.extensions?.['watehr.composition']) {
    throw new HttpError(422, 'Widget-Aktionen öffnen einen Formularteil, kein zusammengesetztes Formular.');
  }
}

/** A widget is no release: it always opens the latest published version. */
export async function resolveWidgetActions(configuration: unknown): Promise<ResolvedWidgetActions | undefined> {
  const actions = normalizeWidgetActions((configuration as { actions?: unknown } | null)?.actions);
  if (!actions) return undefined;
  const target = await prisma.form.findUnique({ where: { id: actions.formId } });
  const form = target && await resolvePublishedVersion(target);
  return form ? { ...actions, formId: form.id } : { ...actions, unavailable: 'Das Zielformular ist nicht veröffentlicht.' };
}

/** Whether the widget in this block lets the user start `form` in `mode`. */
export async function assertWidgetAction(block: Extract<CompositionBlock, { type: 'data' }>, form: FormRow, mode: FormRuntimeMode, parentMode: string, reference?: string | null): Promise<void> {
  const widget = block.widgetId ? await prisma.dataWidget.findFirst({ where: { id: block.widgetId, enabled: true } }) : null;
  const actions = normalizeWidgetActions((widget?.configuration as { actions?: unknown } | undefined)?.actions);
  const target = actions && await prisma.form.findUnique({ where: { id: actions.formId } });
  if (!actions || !target || formLineageId(target) !== formLineageId(form)) {
    throw new HttpError(422, 'This Form Section is not an action of the referenced widget');
  }
  const allowed = mode === 'view' ? actions.open : mode === 'edit' ? actions.edit : mode === 'create' && actions.create;
  if (!allowed || (parentMode === 'view' && mode !== 'view')) throw new HttpError(403, 'Diese Aktion ist hier nicht erlaubt.');
  if (mode !== 'create' && !compositionUidFromReference(reference)) throw new HttpError(422, 'Diese Zeile verweist auf kein Dokument.');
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
    throw new HttpError(409, 'Dieses Dokument wird in diesem Formular bereits bearbeitet.', { code: 'DOCUMENT_ALREADY_OPEN' });
  }
}
