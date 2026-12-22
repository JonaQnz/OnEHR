import type { Prisma } from '@prisma/client';
import { getFormFolderMapping, resolveFolderPath, type FormDefinitionV1 } from 'core';
import prisma from '../db/prisma';
import { getConfig } from './configService';
import { fileCompositionIntoFolder } from './ehrDirectoryService';
import { verifyFhirForSubmission } from './fhirVerificationService';

/**
 * Everything that follows a successful commit, shared by the single submit,
 * the grouped Contribution and its sequential fallback.
 *
 * A step that decides whether the document can be found later (folder filing)
 * is stored as a row and retried until it worked: the document itself is
 * already final by then, so only the step is ever repeated, never the commit.
 */
export interface CommittedVersion {
  versionUid: string;
  ehrId: string;
  formSessionId: string;
  definition: FormDefinitionV1;
}

const MAX_ATTEMPTS = 10;
/** A claimed step is retried after this long if the process died with it. */
const LEASE_MS = 5 * 60_000;
const POLL_MS = 60_000;

function retryDelay(attempts: number): number {
  return Math.min(60_000 * 2 ** (attempts - 1), 60 * 60_000);
}

/** Records what is still to be done. Pass the transaction that confirms the
 * commit locally, so neither can exist without the other. */
export async function recordPostCommitSteps(db: Prisma.TransactionClient, commit: CommittedVersion): Promise<void> {
  // A submitted Person template makes the patient "registered". Purely local,
  // hence done right here instead of being queued.
  const templateId = commit.definition.sourceTemplates?.[0]?.id;
  if (templateId && templateId === getConfig().patientRegistryPersonTemplateId) {
    await db.patient.updateMany({ where: { ehrId: commit.ehrId, hasPersonArchetype: false }, data: { hasPersonArchetype: true } });
  }
  const folder = getFormFolderMapping(commit.definition);
  if (folder) {
    await db.postCommitStep.upsert({
      where: { versionUid_kind: { versionUid: commit.versionUid, kind: 'folder' } },
      create: {
        versionUid: commit.versionUid, ehrId: commit.ehrId, formSessionId: commit.formSessionId,
        kind: 'folder', payload: { path: resolveFolderPath(folder.path) },
      },
      update: {},
    });
  }
}

/** Starts the recorded steps without making the caller wait for them, plus
 * the read-only FHIR check whose result is only shown in the debug tab. */
export function startPostCommitSteps(commits: Array<Pick<CommittedVersion, 'ehrId' | 'formSessionId'> & { formId: string }>): void {
  void runPostCommitSteps();
  for (const commit of commits) {
    void verifyFhirForSubmission(commit.formId, commit.ehrId, { sessionId: commit.formSessionId, operation: 'verify-after-submit' })
      .catch(() => console.warn('[postCommitSteps] FHIR verification after submit failed'));
  }
}

let running: Promise<void> = Promise.resolve();

/** Runs every due step. One at a time: filing rewrites the EHR's complete
 * folder tree, so parallel steps of one save would overwrite each other. */
export function runPostCommitSteps(): Promise<void> {
  running = running.then(runDueSteps).catch(() => console.warn('[postCommitSteps] Could not process pending steps'));
  return running;
}

async function runDueSteps(): Promise<void> {
  const due = await prisma.postCommitStep.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  for (const step of due) {
    const attempts = step.attempts + 1;
    // Compare-and-set, so a second API instance never runs the same attempt.
    const claimed = await prisma.postCommitStep.updateMany({
      where: { id: step.id, status: 'pending', attempts: step.attempts },
      data: { attempts, nextAttemptAt: new Date(Date.now() + LEASE_MS) },
    });
    if (claimed.count === 0) continue;
    try {
      const path = (step.payload as { path?: unknown } | null)?.path;
      if (step.kind !== 'folder' || typeof path !== 'string') throw new Error(`Unknown post-commit step '${step.kind}'`);
      await fileCompositionIntoFolder(step.ehrId, path, step.versionUid);
      await prisma.postCommitStep.update({ where: { id: step.id }, data: { status: 'completed', lastError: null } });
    } catch (error) {
      console.warn(`[postCommitSteps] Step '${step.kind}' failed (attempt ${attempts} of ${MAX_ATTEMPTS}); the document itself is saved`);
      await prisma.postCommitStep.update({ where: { id: step.id }, data: {
        status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
        nextAttemptAt: new Date(Date.now() + retryDelay(attempts)),
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
      } });
    }
  }
}

/** Resumes steps left over from before a restart and retries failed ones. */
export function schedulePostCommitSteps(): void {
  void runPostCommitSteps();
  setInterval(() => void runPostCommitSteps(), POLL_MS).unref();
}
