import { v4 as uuidv4 } from 'uuid';
import {
  COMPOSITION_EXTENSION_KEY,
  COMPOSITION_SCHEMA_VERSION,
  FORM_DEFINITION_SCHEMA_VERSION,
  SOURCE_LANGUAGE,
  currentLanguage,
  currentLocale,
  formInLanguage,
  formLanguage,
  migrateCanonicalFormToV1,
  t,
} from 'core';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { normalizeCanonicalFormPayload } from '../validation/formValidation';
import { pluginRegistry } from '../plugins/pluginRegistry';
import {
  compileDefinitionScripts,
  generateDefinitionFromTemplate,
  prepareConnectors,
  prepareNewDefinition,
} from './formDefinitionPreparation';

/**
 * Draft persistence without the HTTP layer: creating an empty form, applying
 * or generating from a template and autosaving a draft. The revision
 * conflict rules (412 for a stale If-Match, 409 for a lost compare-and-set
 * without one) belong here so the router only parses and re-emits ETags.
 */
export function revisionConflictStatus(expectedRevision: number | undefined): number {
  return expectedRevision === undefined ? 409 : 412;
}

export async function createEmptyForm(input: { name: string; composition: boolean }) {
  const id = uuidv4();
  const canonicalForm = prepareNewDefinition({
    id, name: input.name, version: '0.1.0-draft', schemaVersion: FORM_DEFINITION_SCHEMA_VERSION, revision: 0,
    extensions: input.composition ? { [COMPOSITION_EXTENSION_KEY]: { schemaVersion: COMPOSITION_SCHEMA_VERSION, pages: [{ id: 'page-1', title: t('Seite 1'), blocks: [] }] } } : {},
    ...(currentLanguage() === SOURCE_LANGUAGE ? {} : { settings: { defaultLocale: currentLocale() } }),
    sourceTemplates: [], layout: { type: 'form', children: [{ type: 'container', children: [] }] }, bindings: {}, locales: { en: {} },
  }, id);
  return prisma.form.create({ data: { id, parent_id: id, form_uid: id, name: input.name, version: canonicalForm.version, status: 'draft', canonical_json: canonicalForm as any } });
}

function requireDraft(status: string) {
  if (status !== 'draft') throw new HttpError(409, 'Create a new draft before editing this version', { code: 'FORM_NOT_DRAFT' });
}

export async function applyTemplateToDraft(formId: string, templateId: string, expectedRevision?: number) {
  const formRecord = await prisma.form.findUnique({ where: { id: formId } });
  if (!formRecord) throw new HttpError(404, 'Form not found');
  if (expectedRevision !== undefined && expectedRevision !== ((formRecord.canonical_json as any).revision ?? 0)) {
    throw new HttpError(412, 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  }
  requireDraft(formRecord.status);
  const template = await prisma.template.findUnique({ where: { id: templateId } });
  if (!template) throw new HttpError(404, 'Template not found');

  const current = formRecord.canonical_json as any;
  let canonicalForm = {
    ...formInLanguage(generateDefinitionFromTemplate(template, formRecord.id, current.name || formRecord.name), formLanguage(current)),
    status: 'draft' as const,
    version: formRecord.version,
    settings: current.settings,
    extensions: current.extensions || {},
    revision: (current.revision ?? 0) + 1,
    ...(current.formScript ? { formScript: current.formScript } : {}),
  };
  canonicalForm = prepareConnectors(migrateCanonicalFormToV1(canonicalForm, formRecord.id)) as any;
  canonicalForm = compileDefinitionScripts(canonicalForm) as typeof canonicalForm;
  const claimed = await prisma.form.updateMany({
    where: { id: formId, status: 'draft', canonical_json: { equals: formRecord.canonical_json as any } },
    data: { canonical_json: canonicalForm as any, name: canonicalForm.name },
  });
  if (!claimed.count) throw new HttpError(revisionConflictStatus(expectedRevision), 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  const form = await prisma.form.findUniqueOrThrow({ where: { id: formId } });
  if (form.status !== 'draft' || (form.canonical_json as any).revision !== canonicalForm.revision) {
    throw new HttpError(revisionConflictStatus(expectedRevision), 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  }
  return form;
}

export async function generateFormFromTemplate(templateId: string, formName?: string) {
  const template = await prisma.template.findUnique({ where: { id: templateId } });
  if (!template) throw new HttpError(404, 'Template not found');

  // Whoever makes a form writes it in the language they work in. The name is theirs, the template has no other languages for it.
  const { name, ...content } = generateDefinitionFromTemplate(template, uuidv4(), formName);
  const canonicalForm = { ...formInLanguage(content, currentLanguage()), name };
  return prisma.form.create({ data: { id: canonicalForm.id, parent_id: canonicalForm.id, form_uid: canonicalForm.id, name: canonicalForm.name, version: canonicalForm.version, status: 'draft', canonical_json: canonicalForm as any } });
}

export async function saveDraft(formId: string, body: unknown, expectedRevision: number | undefined) {
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) throw new HttpError(404, 'Form not found');
  requireDraft(stored.status);
  const storedDefinition = migrateCanonicalFormToV1(stored.canonical_json, formId);
  if (expectedRevision !== undefined && expectedRevision !== storedDefinition.revision) {
    throw new HttpError(412, 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  }
  const beforeSave = await pluginRegistry.runHook('beforeFormSave', { form: (body || {}) as Record<string, any>, data: (body || {}) as Record<string, any>, formId });
  let canonicalForm = normalizeCanonicalFormPayload(beforeSave.data || body, formId);
  if (canonicalForm.status && canonicalForm.status !== 'draft') {
    throw new HttpError(400, 'Use the form lifecycle endpoint to change status');
  }
  canonicalForm.status = 'draft';
  canonicalForm.version = stored.version;
  canonicalForm.revision = storedDefinition.revision + 1;
  canonicalForm = prepareConnectors(canonicalForm);
  canonicalForm = compileDefinitionScripts(canonicalForm) as typeof canonicalForm;
  // Compare-and-set against the EXACT persisted canonical_json that was read
  // above (not the migrated v1 shape): two saves from the same revision both
  // pass the If-Match check but only one can still match this predicate, and
  // legacy JSON formats compare correctly because they are used as stored.
  const claimed = await prisma.form.updateMany({
    where: { id: formId, status: 'draft', canonical_json: { equals: stored.canonical_json as any } },
    data: { canonical_json: canonicalForm as any, name: canonicalForm.name },
  });
  if (claimed.count === 0) {
    throw new HttpError(revisionConflictStatus(expectedRevision), 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  }
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.status !== 'draft' || (form.canonical_json as any).revision !== canonicalForm.revision) throw new HttpError(revisionConflictStatus(expectedRevision), 'Form was changed by another request', { code: 'FORM_REVISION_CONFLICT' });
  await pluginRegistry.runHook('afterFormSave', { form: canonicalForm as Record<string, any>, data: canonicalForm as Record<string, any>, formId });
  return form;
}
