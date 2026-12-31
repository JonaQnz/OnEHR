import { t } from 'core';
import { createHash, randomBytes } from 'crypto';
import type { Principal } from 'core';
import type { Request } from 'express';
import prisma from '../db/prisma';
import { getActiveEhrbaseConnection, getConfig, type AppConfig, type UserAuthMode } from './configService';
import { authenticateThroughConnection, connectionOfIssuer, findConnectionAuthProvider } from './ehrbaseConnectionPlugins';
import { writeAuditEvent } from './auditService';
import { createLocalUser, resolveExternalIdentity, UserServiceError, verifyLocalPassword } from './userService';
import { permissionsForRoles } from './authorizationService';

const SESSION_COOKIE = 'forms_session';
/** `sessionId` names the session in the database and the audit log. It is not the token in the cookie. */
export interface AuthContext { principal: Principal; sessionId: string; }
export class UserAuthError extends Error { constructor(public readonly status: number, message: string) { super(message); } }

function base64Url(value: Buffer): string { return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function newSessionToken(): string { return base64Url(randomBytes(32)); }
/**
 * What onEHR stores about a session. Only the browser has the token itself, so
 * nobody can take a session over with what the database, a backup or the audit
 * log shows. The token is random, so a plain hash cannot be guessed back.
 */
export function sessionIdOf(token: string): string { return createHash('sha256').update(token).digest('hex'); }
/** Cookies of other applications on the same host come along too, and theirs may be encoded in any way. */
function decodeCookie(value: string): string { try { return decodeURIComponent(value); } catch { return value; } }
function parseCookies(header: string | undefined): Record<string, string> { return header ? Object.fromEntries(header.split(';').map((entry) => { const [key, ...value] = entry.trim().split('='); return [key, decodeCookie(value.join('='))]; }).filter(([key]) => Boolean(key))) : {}; }
/** Whether the browser uses HTTPS. Behind a proxy the request itself is plain HTTP, but the browser names its own address when it signs in or out. */
export function usesHttps(req: Request): boolean { return req.secure || /^https:\/\//i.test(req.get('origin') || ''); }
/** SESSION_COOKIE_SECURE decides if it is set; otherwise the cookie is Secure as soon as the browser uses HTTPS. */
function sessionCookie(value: string, maxAgeSeconds: number, https: boolean, config: AppConfig): string { return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; HttpOnly; Path=/; SameSite=Lax${config.sessionCookieSecure ?? https ? '; Secure' : ''}`; }
function sessionLifetimeMs(config: AppConfig): number { return Math.max(5, Math.min(7 * 24 * 60, config.sessionLifetimeMinutes || 480)) * 60_000; }
/** However busy someone is: after this long they enter their password again. Only then does onEHR learn that the platform blocked the account or took a role away. */
const LONGEST_SESSION_MS = 12 * 60 * 60_000;
function longestSessionMs(config: AppConfig): number { return Math.max(LONGEST_SESSION_MS, sessionLifetimeMs(config)); }
/** A session ends after the set time without activity, and at the latest after the longest time. */
export function sessionEnd(signedInAt: Date, now: Date, config: AppConfig): Date {
  return new Date(Math.min(now.getTime() + sessionLifetimeMs(config), signedInAt.getTime() + longestSessionMs(config)));
}
function localIssuer(): string { return 'forms:local'; }
function isPlatformSignInConfigured(config: AppConfig = getConfig()): boolean {
  const connections = config.ehrbaseConnections || [];
  const active = connections.find((connection) => connection.id === config.activeEhrbaseConnectionId) || connections[0];
  const provider = active && findConnectionAuthProvider(active.authPlugin);
  if (!active || !provider?.authenticateLogin) return false;
  return (provider.fields || []).every((field) => !field.required || Boolean(String((active as any)[field.key] ?? '').trim()));
}

export function getUserAuthMode(config: AppConfig = getConfig()): UserAuthMode { return config.userAuthMode === 'platform' ? 'platform' : config.userAuthMode === 'disabled-development-only' ? 'disabled-development-only' : 'local'; }
export function isUserAuthConfigured(config: AppConfig = getConfig()): boolean { if (getUserAuthMode(config) === 'disabled-development-only') return process.env.NODE_ENV !== 'production'; return getUserAuthMode(config) !== 'platform' || isPlatformSignInConfigured(config); }
export function frontendSafePrincipal(context: AuthContext | null) { if (!context) return null; const { principal } = context; return { user: { id: principal.userId, displayName: principal.displayName || principal.subject, authSource: principal.authSource, ...(principal.email ? { email: principal.email } : {}) }, roles: principal.roles, permissions: principal.permissions }; }

export async function createSession(principal: Principal, https: boolean, config = getConfig()): Promise<{ context: AuthContext; cookie: string }> {
  const token = newSessionToken();
  const sessionId = sessionIdOf(token);
  await prisma.applicationSession.create({ data: { id: sessionId, userId: principal.userId, expiresAt: sessionEnd(new Date(), new Date(), config) } });
  // The browser keeps the cookie for the longest time; the server alone decides when the session is over.
  return { context: { principal, sessionId }, cookie: sessionCookie(token, Math.floor(longestSessionMs(config) / 1000), https, config) };
}
function sessionIdFromRequest(req: Request): string | undefined {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return token ? sessionIdOf(token) : undefined;
}
export async function getCurrentAuthContext(req: Request): Promise<AuthContext | null> {
  const sessionId = sessionIdFromRequest(req); if (!sessionId) return null;
  const session = await prisma.applicationSession.findUnique({ where: { id: sessionId }, include: { user: { include: { roles: true, identities: true } } } });
  const now = new Date();
  if (!session || session.revokedAt || session.expiresAt <= now || session.user.status !== 'active') return null;
  const roles = session.user.roles.map((item) => item.role);
  const identity = session.user.identities[0];
  const method = identity && connectionOfIssuer(identity.issuer);
  const principal: Principal = { userId: session.user.id, subject: session.user.username || identity?.externalSubject || session.user.id, issuer: identity?.issuer || localIssuer(), authSource: method ? `plugin:${method}` : identity ? 'oidc' : 'local', ...(session.user.displayName ? { displayName: session.user.displayName } : {}), ...(session.user.email ? { email: session.user.email } : {}), roles, permissions: permissionsForRoles(roles) };
  void prisma.applicationSession.update({ where: { id: session.id }, data: { lastSeenAt: now, expiresAt: sessionEnd(session.createdAt, now, getConfig()) } }).catch(() => undefined);
  return { principal, sessionId: session.id };
}

export interface BootstrapAdminInput { username: string; password: string; displayName: string; email?: string; allowWeakPassword: boolean; }

/** Pure decision of whether/how to bootstrap an admin from config, split out
 * of `ensureBootstrapAdmin` so it's unit-testable without a database: `null`
 * means "nothing configured, do nothing"; otherwise the normalized input to
 * create the account with, or a thrown UserAuthError for a production policy
 * violation. Does not know whether an admin already exists - that DB check
 * stays in `ensureBootstrapAdmin`. */
export const TEST_DEFAULT_ADMIN_PASSWORD = 'admin';

/** `appEnv` is the deployment environment (APP_ENV). Only the TEST environment
 * gets a known default password and skips the production length policy; PROD
 * still requires an explicitly configured password of at least 12 characters. */
export function resolveBootstrapAdminInput(config: AppConfig, isProduction: boolean, appEnv?: string): BootstrapAdminInput | null {
  const isTestEnv = appEnv === 'test';
  const username = config.bootstrapAdminUsername || config.localUsername || (isTestEnv ? 'admin' : '');
  const password = config.bootstrapAdminPassword || config.localPassword || (isTestEnv ? TEST_DEFAULT_ADMIN_PASSWORD : '');
  if (!username || !password) return null;
  if (password.length < 12 && isProduction && !isTestEnv) throw new UserAuthError(400, 'A production bootstrap administrator password must contain at least 12 characters');
  return { username, password, displayName: config.bootstrapAdminDisplayName || username, ...(config.bootstrapAdminEmail ? { email: config.bootstrapAdminEmail } : {}), allowWeakPassword: password.length < 12 };
}

export async function ensureBootstrapAdmin(): Promise<void> {
  const input = resolveBootstrapAdminInput(getConfig(), process.env.NODE_ENV === 'production', process.env.APP_ENV);
  if (!input) return;
  const admins = await prisma.roleAssignment.count({ where: { role: 'ADMIN' } });
  if (admins > 0) return;
  await createLocalUser({ username: input.username, password: input.password, displayName: input.displayName, ...(input.email ? { email: input.email } : {}), roles: ['ADMIN'], allowWeakBootstrapPassword: input.allowWeakPassword });
  console.info('[AUTH] Bootstrap administrator created from explicit environment configuration');
}

export async function loginLocal(username: string, password: string, https = false): Promise<{ context: AuthContext; cookie: string }> {
  if (getUserAuthMode() !== 'local') throw new UserAuthError(400, 'Local login is disabled');
  const principal = await verifyLocalPassword(username, password);
  if (!principal) {
    await writeAuditEvent({ action: 'auth.login.failed', resourceType: 'auth', metadata: { source: 'local' } });
    throw new UserAuthError(401, 'Invalid username or password');
  }
  const session = await createSession(principal, https);
  await writeAuditEvent({ actorUserId: principal.userId, action: 'auth.login.success', resourceType: 'session', resourceId: session.context.sessionId, metadata: { source: 'local' } });
  return session;
}

export async function loginThroughConnection(username: string, password: string, https = false): Promise<{ context: AuthContext; cookie: string }> {
  if (getUserAuthMode() !== 'platform' || !isPlatformSignInConfigured()) throw new UserAuthError(503, t('Die Anmeldung über die Plattform ist für die aktive Verbindung nicht eingerichtet.'));
  const method = getActiveEhrbaseConnection().authPlugin;
  let identity: Awaited<ReturnType<typeof authenticateThroughConnection>> | undefined;
  try {
    // Never ask a provider about nobody: it could answer for its own system account.
    if (!username.trim() || !password) throw new UserAuthError(401, 'A user name and a password are required');
    identity = await authenticateThroughConnection(username, password);
    const principal = await resolveExternalIdentity(identity);
    const session = await createSession({ ...principal, authSource: `plugin:${method}` }, https);
    await writeAuditEvent({ actorUserId: principal.userId, action: 'auth.login.success', resourceType: 'session', resourceId: session.context.sessionId, metadata: { source: method, issuer: identity.issuer } });
    return session;
  } catch (error) {
    const unavailable = (error as { code?: string })?.code === 'LOGIN_UNAVAILABLE';
    await writeAuditEvent({ action: 'auth.login.failed', resourceType: 'auth', metadata: { source: method, ...(unavailable ? { reason: 'unavailable' } : {}) } });
    if (error instanceof UserServiceError) throw new UserAuthError(error.status, t('Dieses Benutzerkonto ist gesperrt. Bitte an die Administration wenden.'));
    if (unavailable) {
      console.error('[AUTH] The sign-in service could not be asked:', (error as Error).message);
      throw new UserAuthError(503, t('Der Anmeldedienst der Plattform antwortet nicht. Das liegt nicht an Benutzername oder Passwort. Bitte später erneut versuchen.'));
    }
    if (identity) throw error; // the password was right; something of our own failed
    throw new UserAuthError(401, 'Platform login failed');
  }
}

export async function clearSession(req: Request): Promise<string> {
  const id = sessionIdFromRequest(req);
  if (id) {
    const session = await prisma.applicationSession.findUnique({ where: { id } });
    await prisma.applicationSession.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (session) await writeAuditEvent({ actorUserId: session.userId, action: 'auth.logout', resourceType: 'session', resourceId: id });
  }
  return sessionCookie('', 0, usesHttps(req), getConfig());
}
