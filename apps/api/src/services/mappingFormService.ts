import { boundTemplateFields, type BoundFields, type CanonicalForm } from 'core';
import prisma from '../db/prisma';

export interface TemplateForm extends BoundFields {
  id: string;
  lineageId: string;
  name: string;
  version: string;
  status: string;
}

/** The forms people work with or work on, by the templates they save to: of every form the published version and a newer draft. */
export async function formsByTemplate(): Promise<Map<string, TemplateForm[]>> {
  const versions = await prisma.form.findMany({
    where: { status: { in: ['published', 'draft'] } }, orderBy: { createdAt: 'desc' },
    select: { id: true, parent_id: true, status: true },
  });
  const seen = new Set<string>();
  const current = versions.filter(({ id, parent_id, status }) => {
    const line = parent_id ?? id;
    // Newest first: a draft older than the published version is history.
    if (seen.has(line) && (status === 'draft' || seen.has(`${line} published`))) return false;
    seen.add(line);
    if (status === 'published') seen.add(`${line} published`);
    return true;
  });
  const forms = await prisma.form.findMany({
    where: { id: { in: current.map(({ id }) => id) } }, orderBy: [{ name: 'asc' }, { createdAt: 'desc' }],
    select: { id: true, parent_id: true, name: true, version: true, status: true, canonical_json: true },
  });
  const byTemplate = new Map<string, TemplateForm[]>();
  for (const { canonical_json, parent_id, ...form } of forms) {
    for (const [templateId, bound] of boundTemplateFields(canonical_json as unknown as CanonicalForm)) {
      if (bound.fields.length) byTemplate.set(templateId, [...(byTemplate.get(templateId) ?? []), { ...form, lineageId: parent_id ?? form.id, ...bound }]);
    }
  }
  return byTemplate;
}
