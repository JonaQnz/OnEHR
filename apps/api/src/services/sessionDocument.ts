import type { FormSession as SessionRow } from '@prisma/client';
import { migrateCanonicalFormToV1, type FormDataProviderContext, type FormSessionValues, type RuntimeValues, t } from 'core';
import { buildCanonicalComposition, RuntimeValueError } from 'openehr-engine';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import type { CompositionRepository } from './compositionRepository';
import { getRemoteWebTemplate } from './ehrbaseService';
import { documentTree } from './templateBindingService';

/** The openEHR document a form session stands for. Shared by the grouped save
 * and the administrators' preview, so what is shown is what would be saved. */
export async function buildSessionDocument(
  session: Pick<SessionRow, 'id' | 'formId' | 'mode' | 'values' | 'sourceReference'>,
  options: {
    context: FormDataProviderContext & { ehrId: string };
    repository: Pick<CompositionRepository, 'buildEdit'>;
    baseVersionUid?: string | null;
    composerName: string;
    /** Names the section in a rejection. */
    path?: string;
    loadTemplate?: typeof getRemoteWebTemplate;
  },
): Promise<Record<string, unknown>> {
  const { context, repository, baseVersionUid } = options;
  const form = await prisma.form.findUnique({ where: { id: session.formId } });
  if (!form) throw new HttpError(404, `Form definition for session ${session.id} not found`);
  const definition = migrateCanonicalFormToV1({ ...(form.canonical_json as any), id: form.id }, form.id);
  const templateId = definition.sourceTemplates?.[0]?.id;
  if (!templateId) throw new HttpError(422, t('„{name}“ ist mit keinem openEHR-Template verbunden und lässt sich deshalb nicht als Dokument speichern.', { name: form.name }));
  const webTemplateTree = await documentTree(definition, await (options.loadTemplate ?? getRemoteWebTemplate)(templateId));
  try {
    return session.mode === 'edit' && baseVersionUid && repository.buildEdit
      ? await repository.buildEdit(context, { id: form.id, version: form.version, definition }, baseVersionUid, session.values as FormSessionValues)
      : buildCanonicalComposition(definition, session.values as RuntimeValues, webTemplateTree, {
        composerName: options.composerName,
        ...(session.sourceReference ? { takenFrom: { ehrId: context.ehrId, versionUid: session.sourceReference } } : {}),
      }) as Record<string, unknown>;
  } catch (error) {
    const code = error instanceof RuntimeValueError ? 'INVALID_OPEN_EHR_VALUE' : (error as { code?: string })?.code;
    if (!(error instanceof Error) || !['INVALID_OPEN_EHR_VALUE', 'COMPOSITION_NOT_PRESERVABLE'].includes(code || '')) throw error;
    throw new HttpError(code === 'INVALID_OPEN_EHR_VALUE' ? 422 : 409, error.message, {
      code,
      messages: [{ severity: 'error', path: options.path, message: error.message }],
    });
  }
}
