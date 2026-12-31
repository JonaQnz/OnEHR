import { t } from 'core';
import { Router, type Response } from 'express';
import { AttemptLimiter } from '../middleware/attemptLimiter';
import { asyncHandler } from '../middleware/errorHandler';
import { getConfig } from '../services/configService';
import { getDemoInfo, isDemo, loginDemo } from '../services/demoMode';
import { finishSso, listSsoProviders, startSso, type SsoStep } from '../services/ssoLoginService';
import { clearSession, frontendSafePrincipal, getUserAuthMode, isUserAuthConfigured, loginThroughConnection, loginLocal, UserAuthError, usesHttps } from '../services/userAuthService';

const router = Router();
router.get('/config', asyncHandler(async (_req, res) => { const config = getConfig(); const demo = await getDemoInfo(); res.json({ mode: getUserAuthMode(config), authRequired: isUserAuthConfigured(config), providers: listSsoProviders(), ...(demo ? { demo } : {}) }); }));
router.get('/me', (req, res) => { const config = getConfig(); const principal = req.principal; const safe = frontendSafePrincipal(req.auth || null) || (principal ? { user: { id: principal.userId, displayName: principal.displayName || principal.subject, authSource: principal.authSource, ...(principal.email ? { email: principal.email } : {}) }, roles: principal.roles, permissions: principal.permissions } : { user: null, roles: [], permissions: [] }); res.json({ authenticated: Boolean(req.auth || principal), authRequired: isUserAuthConfigured(config), mode: getUserAuthMode(config), ...(isDemo() ? { demo: true } : {}), ...safe }); });
// Brakes password guessing. The tight limit counts one user name from one address, so nobody can lock
// out someone else from afar. The wide one counts an address alone: a whole practice may share it
// (proxy, NAT), so it only stops trying many names.
const perUser = new AttemptLimiter(10, 15 * 60 * 1000);
const perAddress = new AttemptLimiter(100, 15 * 60 * 1000);
router.post('/login', asyncHandler(async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.slice(0, 256) : '';
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 1024) : '';
  const address = req.ip || 'unknown';
  const user = `${address} ${username.trim().toLowerCase()}`;
  if (perUser.blocked(user) || perAddress.blocked(address)) {
    res.set('Retry-After', String(Math.max(perUser.blocked(user) ? perUser.retryAfter(user) : 0, perAddress.blocked(address) ? perAddress.retryAfter(address) : 0)));
    return res.status(429).json({ error: t('Zu viele fehlgeschlagene Anmeldungen. Bitte in einigen Minuten erneut versuchen.') });
  }
  try {
    const https = usesHttps(req);
    // Only a browser names its address here; tools on the server itself may use plain HTTP.
    if (!https && process.env.APP_ENV === 'production' && /^http:\/\/(?!localhost\b|127\.|\[::1\])/i.test(req.get('origin') || '')) {
      console.warn('[AUTH] Someone signs in over plain HTTP. Passwords and sessions can be read on the way; put HTTPS in front of onEHR.');
    }
    const result = getUserAuthMode() === 'platform' ? await loginThroughConnection(username, password, https) : await loginLocal(username, password, https);
    perUser.reset(user);
    res.setHeader('Set-Cookie', result.cookie);
    res.json({ authenticated: true, ...frontendSafePrincipal(result.context) });
  } catch (error) {
    const known = error instanceof UserAuthError ? error : undefined;
    const status = known?.status ?? 500;
    // Someone who is not signed in learns nothing about the inside of the server.
    if (!known) console.error('[AUTH] Sign-in failed unexpectedly:', error instanceof Error ? error.message : error);
    if (status === 401) { perUser.fail(user); perAddress.fail(address); }
    res.status(status).json({ error: status === 401 ? t('Benutzername oder Passwort ist falsch.') : known?.message ?? t('Die Anmeldung ist gerade nicht möglich. Bitte später erneut versuchen.') });
  }
}));
// Only in the isolated demo, see demoMode.ts. The JSON body keeps other websites from calling this:
// browsers ask before they send one to another address.
router.post('/demo-login', asyncHandler(async (req, res) => {
  try {
    const session = await loginDemo(typeof req.body?.username === 'string' ? req.body.username : '', usesHttps(req));
    res.setHeader('Set-Cookie', session.cookie);
    res.json({ authenticated: true, ...frontendSafePrincipal(session.context) });
  } catch (error) {
    if (!(error instanceof UserAuthError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
}));
// Signing in at another service. Both are pages the browser opens itself, so they answer with a redirect.
const ssoStarts = new AttemptLimiter(300, 15 * 60 * 1000);
const redirect = (res: Response, step: SsoStep) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  if (step.cookies.length) res.setHeader('Set-Cookie', step.cookies);
  res.redirect(302, step.location);
};
router.get('/sso/:provider/start', asyncHandler(async (req, res) => {
  const from = req.ip || 'unknown';
  if (ssoStarts.blocked(from)) { res.set('Retry-After', String(ssoStarts.retryAfter(from))); return res.status(429).json({ error: t('Zu viele Anmeldeversuche. Bitte in einigen Minuten erneut versuchen.') }); }
  ssoStarts.fail(from);
  const step = await startSso(String(req.params.provider), req.query.returnTo);
  if (!step) return res.status(404).json({ error: t('Diese Anmeldung gibt es hier nicht.') });
  redirect(res, step);
}));
router.get('/sso/:provider/callback', asyncHandler(async (req, res) => { redirect(res, await finishSso(String(req.params.provider), req.query, req.headers.cookie)); }));
router.post('/logout', asyncHandler(async (req, res) => { res.setHeader('Set-Cookie', await clearSession(req)); res.json({ authenticated: false }); }));
export default router;
