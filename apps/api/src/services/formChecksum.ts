import { createHash } from 'node:crypto';
import {
  COMPOSITION_EXTENSION_KEY,
  COMPOSITION_SCRIPTING_EXTENSION_KEY,
  FORM_FUNCTION_IMPORTS_EXTENSION_KEY,
  FORM_SCRIPTING_EXTENSION_KEY,
  migrateCanonicalFormToV1,
} from 'core';
import prisma from '../db/prisma';
import { BUNDLE_ORIGIN_EXTENSION_KEY, PINNED_SECTIONS } from './formIdentity';

const isRecord = (value: unknown): value is Record<string, any> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

/** JSON with sorted object keys - the input of every checksum, so a
 * re-serialisation by another tool never changes an item's checksum. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, inner) => (isRecord(inner)
    ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]]))
    : inner));
}

export function compositionBlocks(definition: Record<string, any>): any[] {
  const composition = definition?.extensions?.[COMPOSITION_EXTENSION_KEY];
  if (!isRecord(composition) || !Array.isArray(composition.pages)) return [];
  return composition.pages.flatMap((page: any) => (Array.isArray(page?.blocks) ? page.blocks : []));
}

/** Every codeMappings terminology option anywhere in the layout tree. */
export function terminologyOptions(definition: Record<string, any>): any[] {
  const found: any[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!isRecord(node)) return;
    const mappings = node.codeMappings;
    if (isRecord(mappings) && Array.isArray(mappings.terminologies)) {
      for (const option of mappings.terminologies) if (isRecord(option) && typeof option.providerId === 'string' && option.providerId) found.push(option);
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'codeMappings') visit(child);
  };
  visit(definition?.layout);
  return found;
}

/** What a definition refers to by an id that only this installation knows. */
export function localReferences(definition: Record<string, any>): { forms: string[]; widgets: string[]; queries: string[] } {
  const blocks = compositionBlocks(definition);
  const imports = definition?.extensions?.[FORM_FUNCTION_IMPORTS_EXTENSION_KEY];
  const unique = (ids: unknown[]) => [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
  return {
    forms: unique(blocks.filter((block) => block?.type === 'form').map((block) => block.formId)),
    widgets: unique(blocks.filter((block) => block?.type === 'data').map((block) => block.widgetId)),
    queries: unique([
      ...blocks.filter((block) => block?.type === 'data').map((block) => block.aqlFunctionId),
      ...(isRecord(imports) && Array.isArray(imports.aqlFunctionIds) ? imports.aqlFunctionIds : []),
    ]),
  };
}

/** The same references by what they are called everywhere, by local id. */
export interface ReferenceNames {
  /** The checksum of an embedded form. */
  forms: ReadonlyMap<string, string>;
  widgets: ReadonlyMap<string, string>;
  /** `package::name` of a stored query. */
  queries: ReadonlyMap<string, string>;
}

/** Terminologies kept in onEHR have another base address on every installation. */
const withoutBase = (address: unknown) => (typeof address === 'string' ? address.replace(/^.*[:/](?:valueset|codesystem)[:/]/i, '') : address);

/**
 * The checksum of what a version shows, asks and stores. It tells whether two
 * installations hold the same content under the same form ID and version. Left out is what
 * differs without the content being different: local ids, name and number of
 * the version, timestamps, the compiled script and what a plugin contributes.
 */
export function formChecksum(input: unknown, names: ReferenceNames): string {
  const copy = JSON.parse(JSON.stringify(migrateCanonicalFormToV1(input, 'form'))) as Record<string, any>;
  for (const block of compositionBlocks(copy)) {
    if (block?.type === 'form') block.formId = names.forms.get(block.formId) ?? null;
    if (block?.type === 'data' && block.widgetId) block.widgetId = names.widgets.get(block.widgetId) ?? null;
    if (block?.type === 'data' && block.aqlFunctionId) block.aqlFunctionId = names.queries.get(block.aqlFunctionId) ?? null;
  }
  // An import points these at the terminology of the target: with its own address and version, and with both kinds of address.
  for (const option of terminologyOptions(copy)) {
    option.bindingId = withoutBase(option.bindingId || option.namespace);
    delete option.namespace;
    delete option.bindingVersion;
  }
  const {
    id: _id, name: _name, version: _version, status: _status, revision: _revision, schemaVersion: _schemaVersion,
    extensions, formScript, sourceTemplates, ...content
  } = copy;
  const {
    [BUNDLE_ORIGIN_EXTENSION_KEY]: _origin, [PINNED_SECTIONS]: _pinned,
    [FORM_SCRIPTING_EXTENSION_KEY]: scripting, [COMPOSITION_SCRIPTING_EXTENSION_KEY]: compositionScript,
    [FORM_FUNCTION_IMPORTS_EXTENSION_KEY]: imports, ...others
  } = extensions as Record<string, any>;
  const digest = createHash('sha256').update(stableStringify({
    ...content,
    script: formScript?.source ?? '',
    compositionScript: compositionScript?.source ?? '',
    connectors: scripting?.allowedOperations ?? [],
    imports: isRecord(imports)
      ? { ...imports, aqlFunctionIds: (Array.isArray(imports.aqlFunctionIds) ? imports.aqlFunctionIds : []).map((id: string) => names.queries.get(id) ?? '').sort() }
      : null,
    extensions: others,
    templates: (sourceTemplates as Record<string, unknown>[]).map(({ treeFingerprint: _fingerprint, ...template }) => template),
  })).digest('hex');
  return `v1:sha256:${digest}`;
}

export const isFormChecksum = (value: unknown): value is string => typeof value === 'string' && /^v\d+:sha256:[0-9a-f]{64}$/.test(value);

/**
 * The checksum a version carries. An imported form nobody has changed keeps
 * the one from its source, even if this onEHR version would work out another.
 */
export function carriedChecksum(definition: Record<string, any>, names: ReferenceNames): string {
  const own = formChecksum(definition, names);
  const origin = definition?.extensions?.[BUNDLE_ORIGIN_EXTENSION_KEY];
  return origin?.importedChecksum === own && isFormChecksum(origin.sourceChecksum) ? origin.sourceChecksum : own;
}

const queryName = (row: { packageName: string; name: string }) => `${row.packageName}::${row.name}`;

/** Looks up what a definition refers to. */
export async function referenceNames(definition: Record<string, any>, find: {
  form(id: string): Promise<string | null | undefined>;
  widget(id: string): Promise<{ name: string } | null>;
  query(id: string): Promise<{ packageName: string; name: string } | null>;
}): Promise<ReferenceNames> {
  const ids = localReferences(definition);
  const lookUp = async <T>(keys: string[], one: (id: string) => Promise<T | null | undefined>, name: (found: T) => string) =>
    new Map((await Promise.all(keys.map(async (id) => [id, await one(id)] as const))).flatMap(([id, found]) => (found ? [[id, name(found)] as const] : [])));
  return {
    forms: await lookUp(ids.forms, find.form, (checksum) => checksum),
    widgets: await lookUp(ids.widgets, find.widget, (widget) => widget.name),
    queries: await lookUp(ids.queries, find.query, queryName),
  };
}

/** The checksum a definition gets when it is published here as it is. */
export async function checksumToPublish(definition: Record<string, any>): Promise<string> {
  return carriedChecksum(definition, await referenceNames(definition, {
    form: async (id) => (await prisma.form.findUnique({ where: { id }, select: { content_checksum: true } }))?.content_checksum,
    widget: (id) => prisma.dataWidget.findUnique({ where: { id }, select: { name: true } }),
    query: (id) => prisma.aqlFunction.findUnique({ where: { id }, select: { packageName: true, name: true } }),
  }));
}

/**
 * Versions published before there was a checksum get theirs at the start,
 * embedded forms before the forms around them.
 */
export async function assignMissingFormChecksums(): Promise<number> {
  const missing = await prisma.form.findMany({
    where: { status: { in: ['published', 'archived'] }, content_checksum: null }, select: { id: true }, orderBy: { createdAt: 'asc' },
  });
  const open = new Set(missing.map(({ id }) => id));
  let assigned = 0;
  const assign = async (id: string): Promise<void> => {
    if (!open.delete(id)) return;
    const row = await prisma.form.findUnique({ where: { id }, select: { canonical_json: true } });
    if (!row) return;
    try {
      const definition = row.canonical_json as Record<string, any>;
      for (const part of localReferences(definition).forms) await assign(part);
      const checksum = await checksumToPublish(definition);
      // Not a change to the form: its date stays as it is.
      assigned += await prisma.$executeRaw`UPDATE "forms" SET "content_checksum" = ${checksum} WHERE "id" = ${id} AND "content_checksum" IS NULL`;
    } catch (error) {
      console.warn(`[formChecksum] Form ${id} stays without a checksum:`, (error as Error)?.name);
    }
  };
  for (const { id } of missing) await assign(id);
  return assigned;
}
