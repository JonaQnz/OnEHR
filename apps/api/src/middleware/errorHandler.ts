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
  const status = error instanceof HttpError ? error.status : 500;
  const details = error instanceof HttpError ? error.details : undefined;
  const clientMessage = error instanceof HttpError ? error.message : 'Unexpected server error';
  const code = details?.code;
  const category = code === 'SESSION_REVISION_CONFLICT' || code === 'EHRBASE_REQUEST_FAILED'
    ? code : error instanceof HttpError ? 'request_failed' : 'internal_error';
  if (res.locals) res.locals.failureCategory = category;
  console.error('[HTTP ERROR]', JSON.stringify({ requestId: res.locals?.requestId, category,
    status: safeStatus(status) }));
  res.status(status).json({ error: clientMessage, ...(details || {}) });
};
