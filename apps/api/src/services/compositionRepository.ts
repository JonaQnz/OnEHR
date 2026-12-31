import type { CompositionVersion, FormDataProviderContext } from 'core';
import {
  ehrbaseDataProvider,
  type CommitWithLifecycleInput,
  type CommitWithLifecycleResult,
  type ContributionCommitInput,
  type ContributionCommitResult,
  type ContributionPostResult,
  type ContributionDetails,
  type WithdrawInput,
  type WithdrawResult,
} from './ehrbaseDataProvider';

/**
 * The Clinical Editing Layer's abstraction over CDR-specific persistence
 * details (REST paths, ETag/If-Match, header quirks) - see Epic 2's plan.
 * Deliberately thin: it does not reimplement commit/withdraw, it exposes the
 * one CDR connector that already knows how to do this (`EhrbaseDataProvider`)
 * behind an interface the rest of the editing lifecycle can depend on
 * without importing EHRbase-specific types directly.
 */
export interface CompositionRepository {
  commit(input: CommitWithLifecycleInput): Promise<CommitWithLifecycleResult>;
  withdraw(input: WithdrawInput): Promise<WithdrawResult>;
  /**
   * The canonical next version of an existing document, with the form's
   * changes applied to the complete original. Optional: only needed by callers
   * that commit the Composition themselves; commit() already includes it.
   */
  buildEdit?(context: FormDataProviderContext, form: CommitWithLifecycleInput['form'], versionUid: string, values: CommitWithLifecycleInput['values']): Promise<Record<string, unknown>>;
  /** Lightweight version list (Epic 3) - metadata only, never full content. */
  getVersionHistory(context: FormDataProviderContext, compositionUid: string): Promise<CompositionVersion[]>;
  /** One version's full audit metadata + content, fetched lazily on demand. */
  getVersionContent(context: FormDataProviderContext, versionUid: string): Promise<{ version: CompositionVersion; flat: Record<string, unknown> } | undefined>;
  /** First version of the document stored under this ID, if there is one. */
  findDocument?(context: FormDataProviderContext, documentId: string): Promise<string | undefined>;
  /** The latest version of a document. Undefined if there never was one under this ID. */
  currentVersion(context: FormDataProviderContext, documentId: string): Promise<{ versionUid: string } | 'withdrawn' | undefined>;
  /** The version a save will write: the next one of a document, or the first of a new one stored under this ID. */
  nextVersionUid(context: FormDataProviderContext, target: { documentId?: string; precedingVersionUid?: string }): Promise<string>;
  /** One version exactly as stored, in canonical JSON. */
  readDocument(context: FormDataProviderContext, versionUid: string): Promise<Record<string, unknown>>;
  /**
   * Whether this CDR can commit several Compositions as one real openEHR
   * CONTRIBUTION (Epic 4) - an explicit capability flag, not inferred from
   * whether commitContribution/getContribution happen to be present.
   * Callers (clinicalTransactionService) MUST check this before relying on
   * atomicity, and MUST block rather than silently fall back to sequential
   * per-composition commits when the caller requires atomic commit - see
   * Epic 4's "never silently downgrade" requirement.
   */
  supportsContribution: boolean;
  /**
   * Explicit POST step: commits the Contribution and returns the UID the CDR
   * confirmed. Never performs the readback itself, so a confirmed UID is
   * available even when the versions cannot be read back yet.
   */
  postContribution(input: ContributionCommitInput): Promise<ContributionPostResult>;
  /**
   * Separate readback for an already accepted Contribution: fetches it and
   * correlates its committed versions back to the operations that produced
   * them. Only usable once postContribution returned a UID.
   */
  readBackContribution(input: ContributionCommitInput, contributionUid: string, ehrId?: string): Promise<ContributionCommitResult>;
  /** Combined POST + readback wrapper kept for existing callers. */
  commitContribution(input: ContributionCommitInput): Promise<ContributionCommitResult>;
  getContribution(context: FormDataProviderContext, contributionUid: string): Promise<ContributionDetails>;
}

const repositories = new Map<string, CompositionRepository>();

function ehrbaseRepository(): CompositionRepository {
  return {
    commit: (input) => ehrbaseDataProvider.commitWithLifecycle(input),
    withdraw: (input) => ehrbaseDataProvider.withdraw(input),
    buildEdit: (context, form, versionUid, values) => ehrbaseDataProvider.buildEdit(context, form, versionUid, values),
    getVersionHistory: (context, compositionUid) => ehrbaseDataProvider.getVersionHistory(context, compositionUid),
    getVersionContent: (context, versionUid) => ehrbaseDataProvider.getVersionContent(context, versionUid),
    findDocument: (context, documentId) => ehrbaseDataProvider.findDocument(context, documentId),
    currentVersion: (context, documentId) => ehrbaseDataProvider.currentVersion(context, documentId),
    nextVersionUid: (context, target) => ehrbaseDataProvider.nextVersionUid(context, target),
    readDocument: (context, versionUid) => ehrbaseDataProvider.readDocument(context, versionUid),
    // Confirmed live against the real sandbox EHRbase (Epic 4 research):
    // POST /ehr/{ehr_id}/contribution correctly commits multiple
    // Compositions atomically, honoring change_type/description/committer/
    // preceding_version_uid and rejecting a stale preceding_version_uid with
    // a real 412 - so this connector genuinely supports it, not just "has
    // the methods".
    supportsContribution: true,
    postContribution: (input) => ehrbaseDataProvider.postContribution(input),
    readBackContribution: (input, contributionUid, ehrId) => ehrbaseDataProvider.readBackContribution(input, contributionUid, ehrId),
    commitContribution: (input) => ehrbaseDataProvider.commitContribution(input),
    getContribution: (context, contributionUid) => ehrbaseDataProvider.getContribution(context, contributionUid),
  };
}

/**
 * Returns the CompositionRepository for a given FormDataProvider id, or
 * `undefined` when that provider has no real openEHR versioning/lifecycle
 * mechanism to expose (e.g. n8n) - an explicit capability signal callers
 * must check, never a silent no-op stand-in.
 */
export function getCompositionRepository(providerId: string | undefined): CompositionRepository | undefined {
  if (providerId !== 'ehrbase') return undefined;
  const cached = repositories.get(providerId);
  if (cached) return cached;
  const repo = ehrbaseRepository();
  repositories.set(providerId, repo);
  return repo;
}
