import { t } from 'core';
import type { MappingTestValue, MappingTestValues } from 'core';
import { Router, type Request } from 'express';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { requirePermission } from '../middleware/auth';
import { getMappingFindings, getMappingOverview, getMappingTemplate, planMappingTargets, type PlannedTarget } from '../services/mappingPageService';
import { cancelMappingProbe, getMappingProbe, startMappingProbe, tidyUpMappingProbe } from '../services/mappingProbeService';
import { testMappingValues } from '../services/mappingTestService';
import { requireNonEmptyString } from '../validation/formValidation';

const router = Router();
router.use(requirePermission('form.design'));

const MOST_TARGETS = 500;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1000;

function plannedTargets(body: unknown): PlannedTarget[] {
  const targets = (body as { targets?: unknown } | undefined)?.targets;
  if (!Array.isArray(targets) || !targets.length || targets.length > MOST_TARGETS) throw new HttpError(400, t('targets muss eine Liste mit Zielen sein.'));
  return targets.map((entry: Record<string, unknown> | null) => {
    const { flatPath, targetPath, note } = entry ?? {};
    if (!text(flatPath) || !(targetPath === null || text(targetPath)) || !(note === undefined || note === '' || text(note))) {
      throw new HttpError(400, t('Jedes Ziel braucht flatPath und targetPath, dazu höchstens eine note.'));
    }
    return { flatPath, targetPath, ...(note ? { note } : {}) };
  });
}

const optionalText = (value: unknown): value is string | undefined => value === undefined || (typeof value === 'string' && value.length <= 1000);

function testValues(body: unknown): MappingTestValues {
  const values = (body as { values?: unknown } | undefined)?.values;
  if (typeof values !== 'object' || values === null || Array.isArray(values) || Object.keys(values).length > MOST_TARGETS) throw new HttpError(400, t('values muss zu jedem Feld einen Testwert nennen.'));
  return Object.fromEntries(Object.entries(values as Record<string, Partial<MappingTestValue> | null>).map(([flatPath, entry]) => {
    const { value, unit, code, terminology, coded } = entry ?? {};
    if (!text(flatPath) || value === undefined || ![value, unit, code, terminology].every(optionalText)) throw new HttpError(400, t('Jeder Testwert braucht value, dazu höchstens unit, code, terminology und coded.'));
    return [flatPath, { value, ...(unit ? { unit } : {}), ...(code ? { code } : {}), ...(terminology ? { terminology } : {}), ...(coded === true ? { coded } : {}) }];
  }));
}

const userOf = (req: Request): string | undefined => req.principal?.userId;

router.get('/', asyncHandler(async (req, res) => {
  res.json(await getMappingOverview(req.query.refresh === 'true'));
}));

router.get('/templates/:templateId', asyncHandler(async (req, res) => {
  res.json(await getMappingTemplate(requireNonEmptyString(req.params.templateId, 'templateId')));
}));

router.get('/templates/:templateId/findings', asyncHandler(async (req, res) => {
  res.json(await getMappingFindings(requireNonEmptyString(req.params.templateId, 'templateId')));
}));

router.put('/templates/:templateId/plan', asyncHandler(async (req, res) => {
  const templateId = requireNonEmptyString(req.params.templateId, 'templateId');
  const resourceType = requireNonEmptyString(req.body?.resourceType, 'resourceType');
  res.json({ plan: await planMappingTargets(templateId, resourceType, plannedTargets(req.body), userOf(req)) });
}));

router.post('/templates/:templateId/probes', asyncHandler(async (req, res) => {
  res.status(202).json(await startMappingProbe(requireNonEmptyString(req.params.templateId, 'templateId'), userOf(req)));
}));

router.post('/templates/:templateId/tests', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await testMappingValues(requireNonEmptyString(req.params.templateId, 'templateId'), testValues(req.body), userOf(req)));
}));

router.get('/probes/:id', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await getMappingProbe(requireNonEmptyString(req.params.id, 'id')));
}));

router.post('/probes/:id/cancel', asyncHandler(async (req, res) => {
  res.json(await cancelMappingProbe(requireNonEmptyString(req.params.id, 'id')));
}));

router.post('/probes/:id/tidy', asyncHandler(async (req, res) => {
  res.json(await tidyUpMappingProbe(requireNonEmptyString(req.params.id, 'id')));
}));

export default router;
