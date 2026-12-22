import { Router } from 'express';
import { deriveAuthMode, requirePermission } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { writeAuditEvent } from '../services/auditService';
import { retryPostCommitStep } from '../services/postCommitSteps';
import { getSectionDocument, getTechnicalDetails, listPostCommitSteps } from '../services/technicalDetailsService';

/** Shows raw documents, AQL and save attempts - administrators only. */
const router = Router();
router.use(requirePermission('system.configure'));
const actor = (req: Express.Request) => ({ userId: req.principal?.userId || 'anonymous', authMode: deriveAuthMode(req.principal?.authSource) });
const query = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

router.get('/composition-sessions/:id', asyncHandler(async (req, res) => {
  res.json(await getTechnicalDetails(String(req.params.id), actor(req), query(req.query.encounterId)));
}));
router.get('/composition-sessions/:id/sections/:formSessionId/document', asyncHandler(async (req, res) => {
  res.json(await getSectionDocument(String(req.params.id), String(req.params.formSessionId), actor(req)));
}));
router.get('/post-commit-steps', asyncHandler(async (req, res) => {
  res.json({ steps: await listPostCommitSteps({ ehrId: query(req.query.ehrId), open: req.query.open === 'true' }) });
}));
router.post('/post-commit-steps/:id/retry', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const status = await retryPostCommitStep(id);
  // Development mode without a login has no user record to refer to.
  const actorUserId = req.principal?.issuer === 'forms:development' ? undefined : req.principal?.userId;
  await writeAuditEvent({ actorUserId, action: 'post_commit_step.retry', resourceType: 'post_commit_step', resourceId: id, metadata: { status } });
  res.json({ status });
}));

export default router;
