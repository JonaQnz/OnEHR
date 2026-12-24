import { safeStatus } from './diagnostics';
import type { DocumentCandidate } from 'core';
import { NextFunction, Request, RequestHandler, Response } from 'express';

export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly details?: { messages?: Array<{ severity: 'info' | 'warning' | 'error'; code?: string; path?: string; sessionId?: string; message: string }>; code?: string; candidates?: readonly DocumentCandidate[] }) {
    super(message);
    this.name = 'HttpError';
  }
}

export const asyncHandler = (handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) { _next(error); return; }
  // Body-parser may include raw request content in the exception. Only use
  // its known type/status pairs, never its body or diagnostic message.
  if (error instanceof Error && 'type' in error && 'status' in error) {
    if (error.type === 'entity.parse.failed' && error.status === 400) {
      error = new HttpError(400, 'Ungültiges JSON.', { code: 'INVALID_JSON' });
    } else if (error.type === 'entity.too.large' && error.status === 413) {
      error = new HttpError(413, 'Die Anfrage ist zu groß.', { code: 'PAYLOAD_TOO_LARGE' });
    }
  }
  const status = error instanceof HttpError ? error.status : 500;
  const details = error instanceof HttpError ? error.details : undefined;
  const clientMessage = error instanceof HttpError ? error.message : 'Unexpected server error';
  const code = details?.code;
  const category = code === 'INVALID_JSON' || code === 'PAYLOAD_TOO_LARGE' || code === 'SESSION_REVISION_CONFLICT' || code === 'EHRBASE_REQUEST_FAILED'
    ? code : error instanceof HttpError ? 'request_failed' : 'internal_error';
  if (res.locals) res.locals.failureCategory = category;
  console.error('[HTTP ERROR]', JSON.stringify({ requestId: res.locals?.requestId, category,
    status: safeStatus(status) }));
  res.status(status).json({ error: clientMessage, ...(details || {}) });
};
