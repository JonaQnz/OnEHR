import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LoginProvider } from 'plugin-api';
import { pluginRegistry } from '../plugins/pluginRegistry';
import { writeAuditEvent } from './auditService';
import { createSession, getUserAuthMode } from './userAuthService';
import { resolveExternalIdentity, UserServiceError } from './userService';

/** What the sign-in page explains; nothing more about the reason leaves the server. */
export type SsoFailure = 'expired' | 'denied' | 'not-allowed' | 'locked' | 'unavailable' | 'failed';

const STATE_COOKIE = 'onehr_sso';
const WAIT_MS = 10 * 60_000;
const MAX_PENDING = 5_000;
const ROUTE = '/api/auth/sso';

interface Pending { providerId: string; nonce: string; verifier: string; redirectUri: string; returnTo: string; expiresAt: number }
const pending = new Map<string, Pending>();

const token = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value);

interface ReadyProvider { provider: LoginProvider; label: string; base: URL }
function ready(provider: LoginProvider): ReadyProvider | undefined {
  try {
    const config = provider.config();
    if (!config) return undefined;
    const base = new URL(config.publicUrl);
    if (!/^https?:$/.test(base.protocol) || base.username || base.password) return undefined;
    base.search = ''; base.hash = ''; base.pathname = base.pathname.replace(/\/+$/, '');
    return { provider, label: config.label, base };
  } catch { return undefined; }
}
const address = ({ base }: ReadyProvider, path: string) => `${base.origin}${base.pathname === '/' ? '' : base.pathname}${path}`;
const find = (id: string) => pluginRegistry.listLoginProviders().filter((provider) => provider.id === id).map(ready)[0];

export function listSsoProviders(): { id: string; label: string; url: string }[] {
  if (getUserAuthMode() === 'disabled-development-only') return [];
  return pluginRegistry.listLoginProviders().map(ready).filter((entry): entry is ReadyProvider => Boolean(entry))
    // The full address: the way back only works in the browser that holds the cookie of exactly this host.
    .map((entry) => ({ id: entry.provider.id, label: entry.label, url: address(entry, `${ROUTE}/${entry.provider.id}/start`) }));
}

/** Only a place inside onEHR, whatever a link asks for. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000 || !/^\/(?![/\\])[^\\\u0000-\u0020\u007f]*$/.test(value)) return '/';
  const url = new URL(value, 'http://onehr.invalid');
  return url.origin === 'http://onehr.invalid' && !url.pathname.startsWith('//') ? `${url.pathname}${url.search}${url.hash}` : '/';
}

function stateCookie(entry: ReadyProvider, value: string, seconds: number): string {
  const path = `${entry.base.pathname === '/' ? '' : entry.base.pathname}${ROUTE}`;
  return `${STATE_COOKIE}=${value}; Max-Age=${seconds}; HttpOnly; Path=${path}; SameSite=Lax${entry.base.protocol === 'https:' ? '; Secure' : ''}`;
}
const sameText = (a: string, b: string) => timingSafeEqual(sha256(a).digest(), sha256(b).digest());
const cookieValue = (header: string | undefined) => (header || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1) || '';

export interface SsoStep { location: string; cookies: string[] }

function failure(entry: ReadyProvider | undefined, reason: SsoFailure): SsoStep {
  return { location: entry ? address(entry, `/?sso=${reason}`) : `/?sso=${reason}`, cookies: entry ? [stateCookie(entry, '', 0)] : [] };
}

export async function startSso(providerId: string, returnTo: unknown): Promise<SsoStep | undefined> {
  const entry = getUserAuthMode() === 'disabled-development-only' ? undefined : find(providerId);
  if (!entry) return undefined;
  const now = Date.now();
  for (const [key, item] of pending) if (item.expiresAt <= now || pending.size >= MAX_PENDING) pending.delete(key);
  const state = token();
  const request = { providerId, nonce: token(), verifier: token(), redirectUri: address(entry, `${ROUTE}/${providerId}/callback`), returnTo: safeReturnTo(returnTo), expiresAt: now + WAIT_MS };
  try {
    const location = await entry.provider.begin({ redirectUri: request.redirectUri, state, nonce: request.nonce, codeChallenge: sha256(request.verifier).digest('base64url') });
    if (!/^https?:\/\//i.test(location)) throw new Error('The login provider returned no web address');
    pending.set(state, request);
    return { location, cookies: [stateCookie(entry, state, WAIT_MS / 1000)] };
  } catch (error) {
    console.error('[AUTH] Single sign-on could not start:', error instanceof Error ? error.message : error);
    return failure(entry, 'unavailable');
  }
}

export async function finishSso(providerId: string, query: Record<string, unknown>, cookieHeader: string | undefined): Promise<SsoStep> {
  const entry = find(providerId);
  const params = Object.fromEntries(Object.entries(query).filter((item): item is [string, string] => typeof item[1] === 'string'));
  const request = params.state ? pending.get(params.state) : undefined;
  // Only the browser that began it may finish it: otherwise a link could sign someone in to a stranger's account.
  if (!entry || !request || request.providerId !== providerId || request.expiresAt <= Date.now() || !sameText(cookieValue(cookieHeader), params.state)) return failure(entry, 'expired');
  pending.delete(params.state);
  const source = `sso:${providerId}`;
  try {
    if (params.error) throw Object.assign(new Error(`The service answered ${params.error.slice(0, 100)}`), { code: params.error === 'access_denied' ? 'LOGIN_DENIED' : undefined });
    const identity = await entry.provider.complete({ redirectUri: request.redirectUri, params, nonce: request.nonce, codeVerifier: request.verifier });
    // Never an issuer that onEHR itself or another way to sign in uses.
    if (!/^https?:\/\//i.test(identity.issuer) || !identity.subject) throw new Error('The login provider named nobody');
    const principal = await resolveExternalIdentity({ ...identity, source });
    const session = await createSession(principal, entry.base.protocol === 'https:');
    await writeAuditEvent({ actorUserId: principal.userId, action: 'auth.login.success', resourceType: 'session', resourceId: session.context.sessionId, metadata: { source, issuer: identity.issuer } });
    return { location: address(entry, request.returnTo), cookies: [session.cookie, stateCookie(entry, '', 0)] };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    const reason: SsoFailure = error instanceof UserServiceError ? 'locked' : code === 'LOGIN_NOT_ALLOWED' ? 'not-allowed' : code === 'LOGIN_DENIED' ? 'denied' : code === 'LOGIN_UNAVAILABLE' ? 'unavailable' : 'failed';
    console.error('[AUTH] Single sign-on failed:', error instanceof Error ? error.message : error);
    await writeAuditEvent({ action: 'auth.login.failed', resourceType: 'auth', metadata: { source, reason } });
    return failure(entry, reason);
  }
}
