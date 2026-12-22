import { Router } from 'express';
import { requirePermission } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { createDataWidget, deleteDataWidget, executeDataWidget, listDataWidgets, updateDataWidget } from '../services/dataWidgetService';
import { resolveWidgetPatient } from '../services/patientService';

const router = Router();
router.get('/', requirePermission('form.design'), asyncHandler(async (_req, res) => res.json({ widgets: await listDataWidgets() })));
router.post('/', requirePermission('form.design'), asyncHandler(async (req, res) => res.status(201).json(await createDataWidget(req.body))));
router.put('/:id', requirePermission('form.design'), asyncHandler(async (req, res) => res.json(await updateDataWidget(String(req.params.id), req.body))));
router.delete('/:id', requirePermission('form.design'), asyncHandler(async (req, res) => { await deleteDataWidget(String(req.params.id)); res.status(204).end(); }));
// Resolve ehrId server-side from the patient record instead of trusting the
// client-supplied value directly - see formRoutes.ts composition-data for why.
router.post('/:id/query', requirePermission('form.execute'), asyncHandler(async (req, res) => {
  const patient = await resolveWidgetPatient(req.body?.patientId, req.body?.patientNamespace);
  const encounter = typeof req.body?.encounterId === 'string' ? { encounterId: req.body.encounterId } : {};
  res.json(await executeDataWidget(String(req.params.id), { ...patient, ...encounter }));
}));
export default router;
