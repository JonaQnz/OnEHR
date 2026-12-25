import { Router, type Request } from 'express';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { requirePermission } from '../middleware/auth';
import { getMappingFindings, getMappingOverview, getMappingTemplate, planMappingTargets, type PlannedTarget } from '../services/mappingPageService';
import { cancelMappingProbe, getMappingProbe, startMappingProbe, tidyUpMappingProbe } from '../services/mappingProbeService';
import { requireNonEmptyString } from '../validation/formValidation';

const router = Router();
router.use(requirePermission('form.design'));

const MOST_TARGETS = 500;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1000;

function plannedTargets(body: unknown): PlannedTarget[] {
  const targets = (body as { targets?: unknown } | undefined)?.targets;
  if (!Array.isArray(targets) || !targets.length || targets.length > MOST_TARGETS) throw new HttpError(400, 'targets muss eine Liste mit Zielen sein.');
  return targets.map((entry: Record<string, unknown> | null) => {
    const { flatPath, targetPath, note } = entry ?? {};
    if (!text(flatPath) || !(targetPath === null || text(targetPath)) || !(note === undefined || note === '' || text(note))) {
      throw new HttpError(400, 'Jedes Ziel braucht flatPath und targetPath, dazu höchstens eine note.');
    }
    return { flatPath, targetPath, ...(note ? { note } : {}) };
  });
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
