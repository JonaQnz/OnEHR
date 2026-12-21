import { clinicalTemplateVersion } from '../services/templateBindingService';
import { Router } from 'express';
import { parseWebTemplate, isContextOrIgnoredNode } from '../parsers/webTemplateParser';
import prisma from '../db/prisma';
import { listRemoteTemplates, getRemoteWebTemplate } from '../services/ehrbaseService';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { upsertTemplate } from '../services/templateStore';
import { requirePermission } from '../middleware/auth';

const router = Router();

router.get('/', requirePermission('form.execute'), asyncHandler(async (_req, res) => {
  const templates = await prisma.template.findMany();
  res.json(templates);
}));

router.get('/remote', requirePermission('form.design'), asyncHandler(async (_req, res) => {
  res.json(await listRemoteTemplates());
}));

router.post('/remote/:templateId/import', requirePermission('form.design'), asyncHandler(async (req, res) => {
  const templateId = typeof req.params.templateId === 'string' ? req.params.templateId : undefined;
  if (!templateId) throw new HttpError(400, 'templateId is required');
  const webTemplate = await getRemoteWebTemplate(templateId);
  const parsed = parseWebTemplate(webTemplate);
  const template = await upsertTemplate(parsed, clinicalTemplateVersion(webTemplate));
  res.json({ message: 'Template imported from EHRbase', template });
}));

router.post('/import', requirePermission('form.design'), asyncHandler(async (req, res) => {
  const webTemplate = req.body;
  const parsed = parseWebTemplate(webTemplate);
  const template = await upsertTemplate(parsed, clinicalTemplateVersion(webTemplate));
  res.json({ message: 'Template imported', template });
}));

router.get('/:id/fields', requirePermission('form.execute'), asyncHandler(async (req, res) => {
  const templateId = typeof req.params.id === 'string' ? req.params.id : undefined;
  if (!templateId) throw new HttpError(400, 'id is required');
  const template = await prisma.template.findUnique({ where: { id: templateId } });
  if (!template) throw new HttpError(404, 'Template not found');
  const data = template.parsed_registry_json as any;
  const fields = Array.isArray(data) ? data : (data?.fields || []);
  res.json(fields.filter((field: any) => !isContextOrIgnoredNode(field)));
}));

export default router;
