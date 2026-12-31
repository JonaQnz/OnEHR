import { comparableRuntimeValues, createInitialRuntimeValues, migrateCanonicalFormToV1, type FormDataProviderContext, type FormDefinitionV1, type RuntimeValues, t } from 'core';
import type { FormSession as SessionRow } from '@prisma/client';
import prisma from '../db/prisma';
import { getCompositionRepository } from './compositionRepository';
import { compositionUidFromReference } from './formIdentity';
import { submitChangeType, writeReference } from './formSessionLifecycle';
import { sessionValues } from './formSessionRecord';

/**
 * What a grouped save will do with each section. The same plan decides which
 * sections are validated, which ones block the save and which ones become an
 * operation, so the preview can never disagree with the commit.
 */
export type SectionState = 'empty' | 'unchanged' | 'dirty' | 'conflict' | 'invalid';
export type SectionOperation = 'creation' | 'modification' | 'amendment' | 'skip' | 'blocked';
export interface SectionPlan { state: SectionState; operation: SectionOperation; message?: string }

/** A section left out by a save; stored on the ClinicalTransaction. */
export interface SkippedSection { blockId: string; formSessionId?: string; revision?: number; state: SectionState }

export interface PlannedSection {
  blockId: string;
  sessionId?: string;
  status: string;
  optional?: boolean;
  saveDefaults?: boolean;
  /** Only shows data; never saved. */
  readOnly?: boolean;
  whenMissing?: 'create' | 'none';
  /** A document opened from a widget, not a part of the form itself. */
  widget?: boolean;
}

const isEmpty = (values: unknown): boolean => comparableRuntimeValues(values) === undefined;

/** Whether the values still are what the session started from. A new form also
 * starts with its default values. An existing document does not: there, a value
 * that equals the default was entered. */
export function isUntouched(definition: Pick<FormDefinitionV1, 'layout' | 'locales'>, base: unknown, values: unknown, existing: boolean): boolean {
  const current = JSON.stringify(comparableRuntimeValues(values));
  const start = sessionValues(base);
  if (current === JSON.stringify(comparableRuntimeValues(start))) return true;
  return !existing && current === JSON.stringify(comparableRuntimeValues({ ...createInitialRuntimeValues(definition), ...start } as RuntimeValues));
}

/** The openEHR change a session's save stands for. */
export function sectionOperation(session: Pick<SessionRow, 'mode' | 'lifecycleState' | 'changeType'>): 'creation' | 'modification' | 'amendment' {
  return (session.mode === 'edit' ? submitChangeType(session.lifecycleState, undefined, session.changeType) : undefined) ?? 'creation';
}

function planSection(section: PlannedSection, session: SessionRow | undefined, definition: FormDefinitionV1 | undefined, checked: boolean): SectionPlan {
  if (section.readOnly) return { state: 'unchanged', operation: 'skip' };
  if (!session) {
    return section.optional || section.whenMissing === 'none'
      ? { state: 'empty', operation: 'skip' }
      : { state: 'empty', operation: 'blocked', message: t('Dieser Formularteil wurde noch nicht geöffnet.') };
  }
  const empty = isEmpty(session.values);
  const target = writeReference(session);
  const existing = Boolean(target && !session.draftReference);
  if (!target && session.mode === 'edit' && section.whenMissing === 'none') return { state: 'empty', operation: 'skip' };
  // A draft of our own already lives in the CDR: it has to be finalized even
  // when its content no longer changes.
  if (!session.draftReference) {
    const untouched = definition !== undefined && (session.baseValues !== null || !existing)
      && isUntouched(definition, session.baseValues, session.values, existing);
    if (existing) {
      if (untouched && !session.changeDescription) return { state: 'unchanged', operation: 'skip' };
      if (empty) {
        return {
          state: 'empty', operation: 'blocked',
          message: t('Alle Angaben eines bestehenden Dokuments wurden entfernt. Bitte die Angaben wiederherstellen oder das Dokument zurückziehen.'),
        };
      }
    } else if (section.optional && (empty || (untouched && !section.saveDefaults && !session.sourceReference))) {
      return { state: 'empty', operation: 'skip' };
    }
  }
  if (checked && session.status !== 'ready') return { state: 'invalid', operation: 'blocked', message: t('Bitte die Angaben prüfen.') };
  return { state: empty ? 'empty' : 'dirty', operation: sectionOperation(session) };
}

const isWrite = (plan: SectionPlan | undefined): boolean => Boolean(plan && plan.operation !== 'skip' && plan.operation !== 'blocked');

/**
 * Plans every section, in order; `undefined` for already submitted ones.
 * `check` is the state right before saving: sections must have passed
 * validation, and edited documents must still be the CDR's latest version.
 */
export async function planSections(
  sections: PlannedSection[],
  check?: { context: FormDataProviderContext },
): Promise<Array<SectionPlan | undefined>> {
  const open = sections.filter((section) => section.status !== 'submitted');
  const ids = open.flatMap((section) => section.sessionId ?? []);
  const rows = ids.length ? await prisma.formSession.findMany({ where: { id: { in: ids } } }) : [];
  const sessions = new Map(rows.map((row) => [row.id, row]));
  const fromWidget = open.some((section) => section.widget);
  // Only sections that may be left out are compared with their start values.
  const comparable = new Set(open.flatMap((section) => {
    const session = section.sessionId ? sessions.get(section.sessionId) : undefined;
    return session && (section.optional || fromWidget || session.mode === 'edit') ? [session.formId] : [];
  }));
  const definitions = new Map((comparable.size ? await prisma.form.findMany({ where: { id: { in: [...comparable] } } }) : [])
    .map((form) => [form.id, migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id)]));

  const plans = sections.map((section) => {
    if (section.status === 'submitted') return undefined;
    const session = section.sessionId ? sessions.get(section.sessionId) : undefined;
    return planSection(section, session, session && definitions.get(session.formId), Boolean(check));
  });

  // Who only corrects a document opened from a widget is not filling in the
  // form: as long as nothing was entered in the form itself, its mandatory
  // parts do not hold that up. The first entry makes all of them count again.
  const own = sections.flatMap((section, index) => (section.widget || !plans[index] || plans[index]!.operation === 'skip' ? [] : [index]));
  const notStarted = (index: number): boolean => {
    const session = sections[index].sessionId ? sessions.get(sections[index].sessionId!) : undefined;
    if (!session) return true;
    const definition = definitions.get(session.formId);
    return !writeReference(session) && !session.sourceReference
      && (isEmpty(session.values) || (definition !== undefined && isUntouched(definition, session.baseValues, session.values, false)));
  };
  if (sections.some((section, index) => section.widget && plans[index] && plans[index]!.operation !== 'skip') && own.every(notStarted)) {
    for (const index of own) plans[index] = { state: 'empty', operation: 'skip' };
  }

  const targets = sections.map((section, index) => {
    const session = isWrite(plans[index]) && section.sessionId ? sessions.get(section.sessionId) : undefined;
    return session && writeReference(session);
  });
  const uids = targets.map((target) => compositionUidFromReference(target));
  uids.forEach((uid, index) => {
    if (uid && uids.indexOf(uid) !== uids.lastIndexOf(uid)) {
      plans[index] = { state: 'dirty', operation: 'blocked', message: t('Dasselbe Dokument wurde in mehreren Formularteilen geändert. Bitte die Änderung nur in einem davon vornehmen.') };
    }
  });

  if (check) {
    await Promise.all(targets.map(async (target, index) => {
      const uid = uids[index];
      if (!target?.includes('::') || !uid || !isWrite(plans[index])) return;
      // Best effort, to name the section: the CDR itself rejects a stale base.
      const history = await getCompositionRepository('ehrbase')?.getVersionHistory(check.context, uid).catch(() => []);
      const latest = history?.reduce<(typeof history)[number] | undefined>((last, item) => (!last || (item.versionNumber ?? 0) > (last.versionNumber ?? 0) ? item : last), undefined);
      if (latest && latest.versionUid !== target) {
        plans[index] = {
          state: 'conflict', operation: 'blocked',
          message: t('Dieses Dokument wurde inzwischen an anderer Stelle geändert. Die eigenen Eingaben wurden nicht gespeichert.'),
        };
      }
    }));
  }
  return plans;
}
