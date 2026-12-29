import type { NextFunction, Request, Response } from 'express';
import type { Principal } from 'core';
import { AuthorizationError, permissionsForRoles, requirePermission as assertPermission } from '../services/authorizationService';
import { getConfig } from '../services/configService';
import { getCurrentAuthContext, getUserAuthMode, type AuthContext } from '../services/userAuthService';

declare global {
  namespace Express {
    interface Request { auth?: AuthContext; principal?: Principal; }
  }
}

export function attachAuth(req: Request, _res: Response, next: NextFunction): void {
  void getCurrentAuthContext(req).then((context) => { if (context) { req.auth = context; req.principal = context.principal; } else req.principal = developmentPrincipal(); next(); }).catch(next);
}

/** Whether a principal's identity is federated through the
 * platform of the active connection, or a purely local Forms-managed account - handed to
 * plugins/script connectors/n8n workflows as SessionActor.authMode (e.g.
 * to choose delegated-vs-service-account EHRbase auth).
 *
 * QA review finding: this used to be checked independently as
 * `authSource === 'oidc'` in 4 separate route files. Principal
 * ['authSource'] (packages/core/src/auth.ts) is actually
 * `'local' | 'oidc' | 'launch' | \`plugin:${string}\``, and the platform
 * login flow (userAuthService.ts's loginThroughConnection) always sets authSource to
 * 'plugin:' and the id of the sign-in method, never 'oidc' - every such
 * clinician was silently getting authMode: 'local' everywhere this
 * value flowed (form sessions, Composition sessions, form launches,
 * script connectors). One shared helper instead of four copies, so a
 * future fix can't need to land in four places again. */
export function deriveAuthMode(authSource: Principal['authSource'] | undefined): 'local' | 'platform' {
  return authSource?.startsWith('plugin:') ? 'platform' : 'local';
}

function developmentPrincipal(): Principal | undefined {
  if (getUserAuthMode(getConfig()) !== 'disabled-development-only' || process.env.NODE_ENV === 'production') return undefined;
  return { userId: 'development', subject: 'development', issuer: 'forms:development', authSource: 'local', displayName: 'Development user', roles: ['ADMIN'], permissions: permissionsForRoles(['ADMIN']) };
}

export function requireAuthentication(req: Request, res: Response, next: NextFunction): void {
  req.principal = req.principal || developmentPrincipal();
  if (req.principal) return next();
  res.status(401).json({ error: 'Authentication required', authRequired: true });
}
/** Compatibility alias for existing routes; new routes should use requireAuthentication. */
export const requireAuth = requireAuthentication;

export function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    requireAuthentication(req, res, () => {
      try { assertPermission(req.principal, permission); next(); }
      catch (error) { const status = error instanceof AuthorizationError ? error.status : 403; res.status(status).json({ error: error instanceof Error ? error.message : 'Permission denied' }); }
    });
  };
}
