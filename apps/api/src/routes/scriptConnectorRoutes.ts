import { Router } from 'express';
import { migrateCanonicalFormToV1 } from 'core';
import prisma from '../db/prisma';
import { deriveAuthMode, requirePermission } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { assertOwner } from '../services/formSessionLifecycle';
import { resolvePatientReference } from '../services/patientService';
import {
  ScriptConnectorError,
  scriptConnectorRegistry,
} from '../services/scriptConnectorRegistry';

const router = Router();

router.use(requirePermission('form.execute'));

router.get('/', (_req, res) => {
  res.json({ operations: scriptConnectorRegistry.list() });
});

router.post('/forms/:formId/call', asyncHandler(async (req, res) => {
  const actor = { userId: req.principal?.userId || '', authMode: deriveAuthMode(req.principal?.authSource) };
  // The browser names the open session and nothing else: which form and which patient a call is about comes from the
  // stored session, and only for the person who owns it. Without a session (a preview) there is no patient.
  const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
  const session = sessionId ? await prisma.formSession.findUnique({ where: { id: sessionId } }) : null;
  if (sessionId && !session) return res.status(404).json({ code: 'SCRIPT_CONNECTOR_SESSION_NOT_FOUND', error: 'Form session not found.' });
  if (session) {
    try { assertOwner(session, actor); } catch {
      return res.status(403).json({ code: 'SCRIPT_CONNECTOR_SESSION_FORBIDDEN', error: 'You do not have access to this form session.' });
    }
  }
  const formId = session?.formId || (typeof req.params.formId === 'string' ? req.params.formId.trim() : '');
  const operation = typeof req.body?.operation === 'string' ? req.body.operation.trim() : '';
  if (!formId) return res.status(400).json({ code: 'SCRIPT_CONNECTOR_INPUT_INVALID', error: 'formId is required.' });
  if (!operation) return res.status(400).json({ code: 'SCRIPT_CONNECTOR_INPUT_INVALID', error: 'operation is required.' });

  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) return res.status(404).json({ code: 'SCRIPT_CONNECTOR_FORM_NOT_FOUND', error: 'Form not found.' });
  const form = migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id);
  const patient = session ? await resolvePatientReference(session.patientId, session.patientNamespace || undefined) : null;
  const abortController = new AbortController();
  req.once('aborted', () => abortController.abort());
  res.once('close', () => {
    if (!res.writableEnded) abortController.abort();
  });
  const startedAt = Date.now();

  try {
    const result = await scriptConnectorRegistry.execute(
      operation,
      req.body?.input,
      {
        formId,
        form,
        ...actor,
        principal: req.principal,
        ...(session ? {
          session: { id: session.id, status: session.status, mode: session.mode, patientId: session.patientId, ehrId: patient?.ehrId || undefined },
          patient,
        } : {}),
      },
      abortController.signal,
      typeof req.body?.timeoutMs === 'number' ? req.body.timeoutMs : undefined,
    );
    return res.json({
      requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : undefined,
      result,
      durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    if (error instanceof ScriptConnectorError) {
      return res.status(error.status).json({
        requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : undefined,
        code: error.code,
        error: error.message,
        durationMs: Date.now() - startedAt,
      });
    }
    return res.status(500).json({
      code: 'SCRIPT_CONNECTOR_FAILED',
      error: 'Script connector request failed.',
      durationMs: Date.now() - startedAt,
    });
  }
}));

export default router;
