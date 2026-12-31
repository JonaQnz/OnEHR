import type { Form } from '@prisma/client';
import prisma from '../db/prisma';

/** Stable id of a form's version lineage: parent_id, or the row's own id for a lineage root. */
export type FormLineageId = string;
/** Row id of one concrete form version (draft/published/archived). */
export type FormVersionId = string;
/** Where an imported form came from, stamped into its extensions by formBundleService.ts. */
export const BUNDLE_ORIGIN_EXTENSION_KEY = 'onehr.bundleOrigin' as const;
/** openEHR composition UID without '::system::version' (from a version UID or reference). */
export type CompositionUid = string;

/**
 * The lineage anchor a version belongs to: `parent_id` for a version row, or
 * the row's own id for a lineage root (drafts/published copies all point at
 * that root through `parent_id`).
 */
export function formLineageId(form: { id: string; parent_id: string | null }): FormLineageId {
  return form.parent_id || form.id;
}

/**
 * Names a form across installations: stored filled-in forms refer to it, and
 * it travels in packages. A form made here uses its own lineage id, an
 * imported one keeps the id it has at its source, a copy is a new form.
 */
export function formUid(form: { id: string; parent_id: string | null; form_uid: string | null; canonical_json: unknown }): string {
  const origin = (form.canonical_json as { extensions?: Record<string, { sourceLineageId?: string }> } | null)?.extensions?.[BUNDLE_ORIGIN_EXTENSION_KEY];
  return form.form_uid || origin?.sourceLineageId || formLineageId(form);
}

/**
 * Gives forms from before `form_uid` theirs by the same rule, one for all
 * versions of a form. Runs at every start, because a database from `prisma db push` or
 * one adopted at the current schema never executes the migrations.
 */
export async function assignMissingFormUids(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "forms" AS form SET "form_uid" = line."uid"
    FROM (
      SELECT COALESCE("parent_id", "id") AS "lineage", COALESCE(
        MIN("form_uid"),
        (ARRAY_AGG("source" ORDER BY "created_at") FILTER (WHERE "source" <> ''))[1],
        COALESCE("parent_id", "id")
      ) AS "uid"
      FROM (SELECT *, "canonical_json" #>> ARRAY['extensions', ${BUNDLE_ORIGIN_EXTENSION_KEY}::text, 'sourceLineageId'] AS "source" FROM "forms") AS known
      GROUP BY COALESCE("parent_id", "id")
    ) AS line
    WHERE form."form_uid" IS NULL AND COALESCE(form."parent_id", form."id") = line."lineage"`;
}

/** Newest published row under a lineage, or null when nothing is published there yet. */
export async function findLatestPublishedVersion(lineageId: FormLineageId): Promise<Form | null> {
  return prisma.form.findFirst({
    where: { parent_id: lineageId, status: 'published' },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * The published version to actually run: a published form is already it,
 * anything else (draft/archived) resolves to the newest published sibling.
 */
export async function resolvePublishedVersion<T extends { id: string; parent_id: string | null; status: string }>(
  form: T,
): Promise<T | Form | null> {
  if (form.status === 'published') return form;
  return findLatestPublishedVersion(formLineageId(form));
}

/** The form and version a stored filled-in form names. */
export interface FormReference { formId: string; formVersion: string; checksum: string }
export type FormVersionRow = Pick<Form, 'id' | 'form_uid' | 'content_checksum' | 'name' | 'version' | 'status'>;
export type FormMatch =
  | { match: 'exact'; form: FormVersionRow }
  /** The form is here, but not as it was. `versions` has the newest first. */
  | { match: 'other-version'; versions: FormVersionRow[] }
  | { match: 'missing' };

const byVersion = (a: FormVersionRow, b: FormVersionRow): number => b.version.localeCompare(a.version, undefined, { numeric: true });

/**
 * The content decides, not the number: the same number with another checksum is
 * another version, and an import may have given the same content another number.
 */
export function matchFormVersion(reference: FormReference, versions: FormVersionRow[]): FormMatch {
  const here = versions.filter((row) => row.form_uid === reference.formId).sort(byVersion);
  const same = here.filter((row) => row.content_checksum === reference.checksum);
  const form = same.find((row) => row.version === reference.formVersion) ?? same.find((row) => row.status === 'published') ?? same[0];
  if (form) return { match: 'exact', form };
  return here.length ? { match: 'other-version', versions: here } : { match: 'missing' };
}

/** Finds the versions for several stored forms at once. Drafts and deleted versions do not count. */
export async function resolveFormVersions(references: FormReference[]): Promise<FormMatch[]> {
  const uids = [...new Set(references.map((reference) => reference.formId))];
  const versions = uids.length ? await prisma.form.findMany({
    where: { form_uid: { in: uids }, status: { in: ['published', 'archived'] } },
    select: { id: true, form_uid: true, content_checksum: true, name: true, version: true, status: true },
  }) : [];
  return references.map((reference) => matchFormVersion(reference, versions));
}

/** Composition UID of a version UID or reference, i.e. without the `::system::version` suffix. */
export function compositionUidFromReference(reference: string | null | undefined): CompositionUid | undefined {
  if (!reference) return undefined;
  const last = reference.includes('/') ? reference.split('/').pop() : reference;
  return last ? last.split('::')[0] : undefined;
}

export const PINNED_SECTIONS = 'watehr.pinnedSections';

/** Releases predating the version pin still follow the latest sibling. */
export function hasPinnedSections(form: { canonical_json: unknown }): boolean {
  const definition = form.canonical_json as { extensions?: Record<string, unknown> } | null;
  return definition?.extensions?.[PINNED_SECTIONS] === true;
}
