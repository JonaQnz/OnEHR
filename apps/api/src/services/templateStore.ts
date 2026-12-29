import prisma from '../db/prisma';
import { parseWebTemplate } from '../parsers/webTemplateParser';
import { clinicalTemplateVersion } from './templateBindingService';

/**
 * Importing the same template_id twice used to always insert a new
 * `Template` row (same template_id, different id) - every re-import (the
 * "get the latest from EHRbase" case, or just picking a template that was
 * already imported again in the New Form dialog) left another orphaned
 * duplicate behind, with nothing in the UI to tell the copies apart. A
 * re-import now refreshes the existing row's content in place instead, so
 * a template_id maps to exactly one local `Template` row - callers still
 * get their version bump, just without a duplicate.
 */
export async function upsertTemplate(parsed: ReturnType<typeof parseWebTemplate>, version: string) {
  const existing = await prisma.template.findFirst({ where: { template_id: parsed.templateId } });
  const data = {
    template_id: parsed.templateId,
    version,
    type: 'openEhrWebTemplate',
    alias: parsed.alias,
    parsed_registry_json: { fields: parsed.fields, layout: parsed.layout } as any,
  };
  return existing ? prisma.template.update({ where: { id: existing.id }, data }) : prisma.template.create({ data });
}

/** Parses a WebTemplate and stores it as the local `Template` row for its template_id. */
export async function upsertTemplateFromWebTemplate(webTemplate: unknown) {
  const parsed = parseWebTemplate(webTemplate as any);
  return upsertTemplate(parsed, clinicalTemplateVersion(webTemplate as any));
}
