import { t } from 'core';
import {
  countMappingOutcomes, fhirElements, fhirMappingOf, otherVersionOf, suggestFhirResourceType, valuePaths, withoutIntervals,
  type MappingField, type MappingFieldResult, type MappingFindings, type MappingForm, type MappingOverview, type MappingOverviewTemplate, type MappingPlanEntry, type MappingProblem, type MappingSystem, type MappingTemplateDetail,
} from 'core';
import type { MappingTargetPlan } from '@prisma/client';
import { isAxiosError } from 'axios';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';
import { parseWebTemplate } from '../parsers/webTemplateParser';
import { getActiveEhrbaseConnection, type EhrbaseConnection } from './configService';
import { getRemoteWebTemplate, listRemoteTemplates } from './ehrbaseService';
import { loadMappingCatalog, type MappingCatalog } from './mappingCatalogService';
import { describeTemplateFields, entryKindsOf } from './mappingFields';
import { formsByTemplate, type TemplateForm } from './mappingFormService';
import { closeLostRuns, publicRun, publicRunResult, whyNoProbe } from './mappingProbeService';
import { systemAddressOf } from './mappingTestPatientService';
import { mappingTestStart } from './mappingTestService';

const describeSystem = (connection: EhrbaseConnection, catalog: MappingCatalog): MappingSystem => ({
  name: connection.name,
  ...(connection.systemPurpose ? { purpose: connection.systemPurpose } : {}),
  ...(catalog.loadedAt ? { loadedAt: catalog.loadedAt } : {}),
  ...(catalog.unavailable ? { problem: catalog.unavailable } : {}),
});

const publicForm = ({ id, lineageId, name, version, status, fields }: TemplateForm): MappingForm => ({ id, lineageId, name, version, status, fields });

const publicPlan = ({ flatPath, resourceType, targetPath, note, updatedAt }: MappingTargetPlan): MappingPlanEntry =>
  ({ flatPath, resourceType, targetPath, ...(note ? { note } : {}), updatedAt: updatedAt.toISOString() });

const isOutdated = (tested: string | null, current: string | undefined): boolean => Boolean(tested && current && tested !== current);

/** Every template with what it becomes in FHIR and how much of it arrives. Stays useful when one of its sources fails. */
export async function getMappingOverview(refresh = false): Promise<MappingOverview> {
  const connection = getActiveEhrbaseConnection();
  const address = systemAddressOf(connection);
  let templatesProblem: MappingProblem | undefined;
  const [catalog, remote, forms, runs, planned] = await Promise.all([
    loadMappingCatalog({ refresh, connection }),
    listRemoteTemplates().catch((error: unknown) => {
      console.warn('[mappingPageService] Could not list the templates', JSON.stringify(errorOrigin(error)));
      templatesProblem = { code: 'templates-unavailable', message: t('Die Templates von „{name}“ sind gerade nicht abrufbar. Zu sehen sind nur die aus Mappings und Formularen.', { name: connection.name }) };
      return [];
    }),
    formsByTemplate(),
    prisma.mappingProbeRun.findMany({
      where: { address, status: 'finished' }, orderBy: { startedAt: 'desc' }, distinct: ['templateId'],
      select: { id: true, templateId: true, mappingVersion: true, startedAt: true, results: true },
    }),
    prisma.mappingTargetPlan.groupBy({ by: ['templateId'], _count: true }),
  ]);
  const ids = new Set([...remote.map(({ template_id }) => template_id), ...catalog.mappings.flatMap(({ templateId }) => templateId ?? []), ...forms.keys()]);
  const templates = [...ids].sort((a, b) => a.localeCompare(b)).map((templateId): MappingOverviewTemplate => {
    const mapping = fhirMappingOf(catalog.mappings, templateId);
    const run = runs.find((candidate) => candidate.templateId === templateId);
    const results = (run?.results ?? []) as unknown as MappingFieldResult[];
    const tested = new Set(results.map(({ flatPath }) => flatPath));
    const arriving = new Set(results.filter(({ outcome }) => outcome === 'arrives').map(({ flatPath }) => flatPath));
    return {
      templateId,
      resourceType: mapping?.source.type ?? null,
      forms: (forms.get(templateId) ?? []).map((form) => {
        const values = valuePaths(form.fields, tested);
        return { ...publicForm(form), fields: values.length, arrives: values.filter((path) => arriving.has(path)).length };
      }),
      ...(run ? {
        run: {
          id: run.id, startedAt: run.startedAt.toISOString(),
          counts: countMappingOutcomes(withoutIntervals(results)), outdated: isOutdated(run.mappingVersion, mapping?.version),
        },
      } : {}),
      planned: planned.find((group) => group.templateId === templateId)?._count ?? 0,
    };
  });
  return { system: describeSystem(connection, catalog), mappings: [...catalog.mappings], templates, ...(templatesProblem ? { templatesProblem } : {}) };
}

/** Where to start with a template that nobody has mapped yet. */
function suggestStart(templateId: string, parsed: ReturnType<typeof parseWebTemplate>, fields: MappingField[], catalog: MappingCatalog): MappingTemplateDetail['suggestion'] {
  const mapped = catalog.mappings.flatMap((mapping) => (mapping.templateId && fhirMappingOf(catalog.mappings, mapping.templateId) ? [mapping.templateId] : []));
  const other = otherVersionOf(templateId, mapped);
  const resourceType = (other && fhirMappingOf(catalog.mappings, other)?.source.type) ?? suggestFhirResourceType(templateId, withoutIntervals(fields), entryKindsOf(parsed));
  return { resourceType, ...(other ? { templateId: other } : {}) };
}

export async function getMappingTemplate(templateId: string): Promise<MappingTemplateDetail> {
  const connection = getActiveEhrbaseConnection();
  const where = { address: systemAddressOf(connection), templateId };
  await closeLostRuns();
  const [catalog, webTemplate, forms, finished, latest, plan] = await Promise.all([
    loadMappingCatalog({ connection }),
    getRemoteWebTemplate(templateId, connection).catch((error: { cause?: unknown }) => {
      if (isAxiosError(error.cause) && error.cause.response?.status === 404) throw new HttpError(404, t('Das Template „{templateId}“ gibt es auf „{name}“ nicht.', { templateId, name: connection.name }), { code: 'template-missing' });
      throw error;
    }),
    formsByTemplate(),
    prisma.mappingProbeRun.findMany({ where: { ...where, status: 'finished' }, orderBy: { startedAt: 'desc' }, take: 2 }),
    prisma.mappingProbeRun.findFirst({ where, orderBy: { startedAt: 'desc' } }),
    prisma.mappingTargetPlan.findMany({ where: { templateId } }),
  ]);
  const mapping = fhirMappingOf(catalog.mappings, templateId);
  const blocked = whyNoProbe(connection, catalog, templateId);
  const [run, previous] = finished;
  const parsed = parseWebTemplate(webTemplate);
  const fields = describeTemplateFields(parsed);
  const sample = (run?.sample as { document?: Record<string, unknown> } | null | undefined)?.document;
  return {
    system: describeSystem(connection, catalog),
    templateId,
    resourceType: mapping?.source.type ?? null,
    mappings: catalog.mappings.filter((candidate) => candidate.templateId === templateId),
    fields,
    forms: (forms.get(templateId) ?? []).map(publicForm),
    plan: plan.map(publicPlan),
    ...(run ? { run: { ...publicRunResult(run), outdated: isOutdated(run.mappingVersion, mapping?.version) } } : {}),
    ...(previous ? { previous: { id: previous.id, startedAt: previous.startedAt.toISOString(), ...(previous.mappingVersion ? { mappingVersion: previous.mappingVersion } : {}), results: previous.results as unknown as MappingFieldResult[] } } : {}),
    ...(latest && (latest.id !== run?.id || !latest.finishedAt) ? { latest: publicRun(latest) } : {}),
    ...(blocked ? { blocked } : { test: mappingTestStart(webTemplate, fields, forms.get(templateId) ?? [], sample) }),
    ...(mapping ? {} : { suggestion: suggestStart(templateId, parsed, fields, catalog) }),
  };
}

/** Only what is known about the fields, for the form designer. Asks nothing of the connected system. */
export async function getMappingFindings(templateId: string): Promise<MappingFindings> {
  const address = systemAddressOf(getActiveEhrbaseConnection());
  const [run, plan] = await Promise.all([
    prisma.mappingProbeRun.findFirst({ where: { address, templateId, status: 'finished' }, orderBy: { startedAt: 'desc' }, select: { resourceType: true, startedAt: true, results: true } }),
    prisma.mappingTargetPlan.findMany({ where: { templateId } }),
  ]);
  return {
    ...(run ? { run: { resourceType: run.resourceType, startedAt: run.startedAt.toISOString(), results: run.results as unknown as MappingFieldResult[] } } : {}),
    plan: plan.map(publicPlan),
  };
}

export interface PlannedTarget {
  flatPath: string;
  /** `null` takes the plan back. */
  targetPath: string | null;
  note?: string;
}

/** Notes where fields are meant to arrive. The mapping itself is maintained in the connected system. */
export async function planMappingTargets(templateId: string, resourceType: string, targets: PlannedTarget[], updatedBy?: string): Promise<MappingPlanEntry[]> {
  const known = new Set(fhirElements(resourceType).map(({ path }) => path));
  if (!known.size) throw new HttpError(400, t('„{resourceType}“ ist keine FHIR-Ressource, für die onEHR Ziele kennt.', { resourceType }));
  const wrong = targets.find(({ targetPath }) => targetPath !== null && !known.has(targetPath));
  if (wrong) throw new HttpError(400, t('„{targetPath}“ gibt es in {resourceType} nicht.', { targetPath: wrong.targetPath, resourceType }));
  await prisma.$transaction(targets.map(({ flatPath, targetPath, note }) => {
    if (targetPath === null) return prisma.mappingTargetPlan.deleteMany({ where: { templateId, flatPath } });
    const data = { resourceType, targetPath, note: note?.trim() || null, updatedBy: updatedBy ?? null };
    return prisma.mappingTargetPlan.upsert({ where: { templateId_flatPath: { templateId, flatPath } }, create: { templateId, flatPath, ...data }, update: data });
  }));
  return (await prisma.mappingTargetPlan.findMany({ where: { templateId } })).map(publicPlan);
}
