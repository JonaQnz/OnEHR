import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import {
  isFormDataProviderError,
  type FormDataProviderContext,
  type FormDefinitionV1,
  type FormRuntimeMode,
  type FormSessionChangeType,
  type FormSessionLifecycleState,
} from 'core';
import { HttpError } from '../middleware/errorHandler';
import { writeReference } from './formSessionLifecycle';
import { compositionUidFromReference } from './formIdentity';
import { getCompositionRepository } from './compositionRepository';
import { recordCompositionVersionEvent } from './compositionVersionEvents';
import { EhrbaseProviderError } from './ehrbaseDataProvider';
import { getDataProvider } from './dataProviderRegistry';
import type { FormSessionRow } from './formSessionRecord';

/**
 * The CDR side of a Form Session's lifecycle - pushing a running draft,
 * committing a final submission and withdrawing a finalized composition.
 * Split out of formSessionService (P2) so the provider boundary's own rules
 * (which reference a draft seeds from, which failures are surfaced vs. only
 * logged) live in one small module instead of inside the form API's own DB
 * orchestration. Behaviour is unchanged: this is a verbatim move.
 */

export function isVersionConflict(error: unknown): boolean {
  return error instanceof EhrbaseProviderError && error.code === 'COMPOSITION_VERSION_CONFLICT';
}

/** Any `FormDataProvider`'s own error translates the same way, whether it's
 * a built-in provider (EHRbase) or one supplied by a plugin (n8n, or any
 * future workflow-engine plugin) - detected structurally via
 * `isFormDataProviderError()`, never by importing a specific provider's
 * error class. A plugin-supplied provider living in its own package is
 * never a compile-time dependency of this file. */
export function mapProviderError(error: unknown): never {
  if (isFormDataProviderError(error)) {
    const status = typeof error.status === 'number' && error.status >= 400 && error.status < 600 ? error.status : 502;
    throw new HttpError(status, error.message, { code: error.code, messages: error.messages ? [...error.messages] : [{ severity: 'error', code: error.code, message: error.message }], ...(error.candidates ? { candidates: error.candidates } : {}) });
  }
  throw error;
}

/**
 * Hands an already locally saved draft to a plugin's data provider that takes
 * drafts. EHRbase is none of them: it stores every version as complete, so a
 * document only comes into being when the user finalizes the form.
 *
 * The local write is the caller's responsibility and always happens first, so
 * a failure here never loses what the user typed; the next save tries again. A
 * version conflict is the one exception and is passed on, because someone
 * else's newer version already exists.
 */
export async function pushDraftToProvider(args: {
  sessionId: string;
  mode: FormRuntimeMode;
  draftReference: string | null;
  providerReference: string | null;
  context: FormDataProviderContext;
  form: { id: string; version: string; definition: FormDefinitionV1 };
  provider: ReturnType<typeof getDataProvider>;
  values: Record<string, unknown>;
}): Promise<{ updated?: FormSessionRow; providerResult?: unknown }> {
  if (!args.provider.capabilities.includes('draft') || !args.provider.draft) return {};
  // Continue this session's own prior draft if there is one, else the document
  // being edited. A prefill source is never handed over: a draft must not
  // overwrite it.
  const seedReference = writeReference(args);
  try {
    const result = await args.provider.draft({
      context: args.context,
      form: args.form,
      values: args.values,
      ...(seedReference ? { reference: seedReference } : {}),
    });
    const updated = await prisma.formSession.update({ where: { id: args.sessionId }, data: {
      providerId: result.providerId,
      draftReference: result.reference || seedReference || null,
      // No lifecycle mechanism on this provider: the state is our own, never confirmed.
      lifecycleState: 'incomplete',
      lifecycleConfirmed: false,
    } });
    return { updated, providerResult: result };
  } catch (error) {
    if (isVersionConflict(error)) return mapProviderError(error);
    console.warn('[formSessionCdrWriter] Provider draft failed, local draft saved', JSON.stringify(errorOrigin(error)));
    return {};
  }
}

export interface ProviderCommitOutcome {
  providerId: string;
  reference?: string;
  metadata?: { ehrId?: string; templateId?: string };
  lifecycleState?: FormSessionLifecycleState;
  lifecycleConfirmed?: boolean;
}

/** Commit a session's final values to its data provider - the composition
 * repository first, else the provider's own submit. Any provider failure is
 * translated via mapProviderError, never left raw. */
export async function commitSubmission(args: {
  providerId: string;
  context: FormDataProviderContext;
  form: { id: string; version: string; definition: FormDefinitionV1 };
  provider: ReturnType<typeof getDataProvider>;
  values: Record<string, unknown>;
  submitReference?: string;
  continuesDraft: boolean;
  sourceReference?: string;
  desiredChangeType?: FormSessionChangeType;
  changeDescription?: string;
}): Promise<ProviderCommitOutcome> {
  const repository = getCompositionRepository(args.providerId);
  try {
    if (repository) {
      return await repository.commit({
        context: args.context,
        form: args.form,
        values: args.values,
        ...(args.submitReference ? { reference: args.submitReference } : {}),
        continuesDraft: args.continuesDraft,
        ...(args.sourceReference ? { sourceReference: args.sourceReference } : {}),
        desiredLifecycleState: 'complete',
        ...(args.desiredChangeType ? { desiredChangeType: args.desiredChangeType } : {}),
        ...(args.changeDescription ? { changeDescription: args.changeDescription } : {}),
      });
    }
    return await args.provider.submit({
      context: args.context,
      form: args.form,
      values: args.values,
      ...(args.submitReference ? { reference: args.submitReference } : {}),
      continuesDraft: args.continuesDraft,
      ...(args.sourceReference ? { sourceReference: args.sourceReference } : {}),
    });
  } catch (error) {
    return mapProviderError(error);
  }
}

/** Logical withdrawal of a finalized composition. Only providers with a
 * composition repository can withdraw; an unknown one is a 501. */
export async function withdrawComposition(args: {
  providerId: string;
  context: FormDataProviderContext;
  reference: string;
  reason?: string;
}) {
  const repository = getCompositionRepository(args.providerId);
  if (!repository) throw new HttpError(501, `Provider '${args.providerId}' does not support withdrawing a composition`);
  try {
    return await repository.withdraw({ context: args.context, reference: args.reference, ...(args.reason ? { reason: args.reason } : {}) });
  } catch (error) {
    return mapProviderError(error);
  }
}
