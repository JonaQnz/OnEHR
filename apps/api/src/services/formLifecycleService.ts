import { withTransactionLock } from '../db/transactionLock';
import type { Prisma, Form } from '@prisma/client';
import { pinPublishedDefinition } from './templateBindingService';
import { v4 as uuidv4 } from 'uuid';
import { FORM_DEFINITION_SCHEMA_VERSION, migrateCanonicalFormToV1 } from 'core';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { findLatestPublishedVersion, formLineageId, formUid, FormLineageId, FormVersionId } from './formIdentity';
import { checksumToPublish } from './formChecksum';
import {
  assertCompositionDependencies,
  compileDefinitionScripts,
  prepareConnectors,
} from './formDefinitionPreparation';

/**
 * Increment version logic: "0.1.0-draft" -> "1.0.0". Every fresh form is
 * seeded at "0.1.0-draft" (major 0, minor 1) - a first-ever publish must
 * land on "1.0.0", not carry the seed minor through. Re-drafts of an
 * already-published form (via nextDraftVersion) start from major >= 1
 * instead, so that branch's minor/patch already encode the real next
 * version and must pass through unchanged.
 */
export function nextPublishedVersion(currentVersion: string): string {
  const match = currentVersion.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return '1.0.0';
  return match[1] === '0' ? '1.0.0' : `${match[1]}.${match[2]}.${match[3]}`;
}

// A lineage may have no published row yet. Serialize allocation and publication
// across API processes, including that first publication. Keep external I/O outside.
export function withFormLineage<T>(parentId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return withTransactionLock('lineage:' + parentId, work);
}

function conflict(expected?: number): never {
  throw new HttpError(expected === undefined ? 409 : 412, 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
}

function checkRevision(form: Form, expected?: number) {
  if (expected !== undefined && expected !== ((form.canonical_json as any).revision ?? 0)) conflict(expected);
}

function unchanged(form: Form) {
  return { id: form.id, status: form.status, canonical_json: { equals: form.canonical_json as Prisma.InputJsonValue } };
}

function statusChange(form: Form, status: 'archived' | 'deleted') {
  const definition = form.canonical_json as any;
  return { status, canonical_json: { ...definition, status, revision: (definition.revision ?? 0) + 1 } };
}

type Release = [major: number, minor: number, patch: number];
const releaseOf = (version: string): Release | undefined => {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};
const compareReleases = (a: Release, b: Release): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * The number of the next draft of a form. An import names the one the version
 * has at its source: it is kept if no version here is as high.
 */
export async function nextDraftVersion(parentId: string, db: Pick<Prisma.TransactionClient, 'form'> = prisma, imported?: string): Promise<string> {
  const siblings = await db.form.findMany({ where: { parent_id: parentId }, select: { version: true } });
  // The initial 0.x draft already reserves release 1.0.0.
  const taken = siblings.flatMap(({ version }): Release[] => {
    const release = releaseOf(version);
    return release ? [release[0] ? release : [1, 0, 0]] : [];
  });
  const highest = taken.sort(compareReleases).at(-1) ?? [0, 0, 0];
  const wanted = imported ? releaseOf(imported) : undefined;
  if (wanted?.[0] && compareReleases(wanted, highest) > 0) return `${wanted.join('.')}-draft`;
  return `${highest[0]}.${highest[1] + 1}.0-draft`;
}

/** Publishes one version and archives the previously published sibling of the same lineage. */
export async function publishFormVersion(formId: FormVersionId, expected?: number) {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, 'Form not found');
  checkRevision(form, expected);
  if (form.status === 'published') throw new HttpError(400, 'Form is already published');

  if (form.status !== 'draft') throw new HttpError(409, 'Only drafts can be published');
  const newVersion = nextPublishedVersion(form.version);
  const parentId = formLineageId(form);
  const where = { parent_id: parentId, status: 'published' as const, id: { not: formId } };
  const observed = await prisma.form.findMany({ where, select: { id: true } });

  const canonicalForm = prepareConnectors(migrateCanonicalFormToV1({
    ...(form.canonical_json as any),
    schemaVersion: (form.canonical_json as any).schemaVersion || FORM_DEFINITION_SCHEMA_VERSION,
    revision: ((form.canonical_json as any).revision ?? 0) + 1,
    extensions: (form.canonical_json as any).extensions || {},
    version: newVersion,
    status: 'published',
  }, formId));
  await assertCompositionDependencies(canonicalForm, formId);
  await pinPublishedDefinition(canonicalForm);
  const compiledDefinition = compileDefinitionScripts(canonicalForm);
  const content_checksum = await checksumToPublish(compiledDefinition);
  return withFormLineage(parentId, async tx => {
    const siblings = await tx.form.findMany({ where });
    // Do not immediately supersede a release made while this one was being prepared.
    if (siblings.length !== observed.length || siblings.some(row => !observed.some(old => old.id === row.id))) {
      conflict(expected);
    }
    const published = await tx.form.update({
      where: unchanged(form),
      data: { status: 'published', version: newVersion, content_checksum, canonical_json: compiledDefinition as any },
    });
    for (const sibling of siblings) {
      await tx.form.update({ where: unchanged(sibling), data: statusChange(sibling, 'archived') });
    }
    return published;
  }).catch(error => {
    if (error?.code === 'P2025') conflict(expected);
    throw error;
  });
}

export async function createDraftFromVersion(formId: FormVersionId, expected?: number) {
  const source = await prisma.form.findUnique({ where: { id: formId } });
  if (!source) throw new HttpError(404, 'Form not found');
  const parentId = formLineageId(source);
  return withFormLineage(parentId, async tx => {
    const form = await tx.form.findUnique({ where: { id: formId } });
    if (!form) throw new HttpError(404, 'Form not found');
    checkRevision(form, expected);
    const id = uuidv4();
    const version = await nextDraftVersion(parentId, tx);
    const definition = form.canonical_json as any;
    const canonical_json = { ...definition, id, revision: 0, version, status: 'draft',
      schemaVersion: definition.schemaVersion || FORM_DEFINITION_SCHEMA_VERSION, extensions: definition.extensions || {} };
    return tx.form.create({ data: { id, parent_id: parentId, form_uid: formUid(form), name: form.name, version, status: 'draft', canonical_json } });
  });
}

export const restoreVersionAsDraft = createDraftFromVersion;

export async function setFormVersionStatus(formId: FormVersionId, status: 'archived' | 'deleted', expected?: number) {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, 'Form not found');
  checkRevision(form, expected);
  if (form.status === 'deleted') throw new HttpError(409, 'Form is already deleted');
  return prisma.form.update({ where: unchanged(form), data: statusChange(form, status) }).catch(error => {
    if (error?.code === 'P2025') conflict(expected);
    throw error;
  });
}

/** The newest published version of a lineage, migrated to the current definition schema. */
export async function getLatestPublishedVersion(lineageId: FormLineageId) {
  const latest = await findLatestPublishedVersion(lineageId);
  if (!latest) throw new HttpError(404, 'No active published form found');

  const canonicalForm = migrateCanonicalFormToV1({ ...(latest.canonical_json as any), id: latest.id }, latest.id);
  return { ...latest, canonical_json: canonicalForm };
}

/** All versions of a lineage, newest first, without their full definitions. */
export async function listLineageVersions(lineageId: FormLineageId) {
  return prisma.form.findMany({
    where: { parent_id: lineageId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, parent_id: true, name: true, version: true, status: true, createdAt: true, updatedAt: true }
  });
}
