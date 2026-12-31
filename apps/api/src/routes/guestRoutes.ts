/**
 * Forms opened without an account, e.g. a patient by link. A guest access
 * plugin vouches for the code; this route then serves exactly that one
 * session - its form, its values, saving and sending - and nothing else.
 * No patient name or other record leaves here.
 */
import { Router, type Request, type Response } from 'express';
import { collectRuntimeFields, collectRuntimeGroups, computedFieldIds, currentLanguage, formName, type CanonicalForm, msg, t } from 'core';
import type { GuestAccessGrant, GuestAccessProvider } from 'plugin-api';
import prisma from '../db/prisma';
import { AttemptLimiter } from '../middleware/attemptLimiter';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { pluginRegistry } from '../plugins/pluginRegistry';
import { writeAuditEvent } from '../services/auditService';
import { patchFormSession, validateFormSession } from '../services/formSessionService';
import { persistedAuthMode } from '../services/formSessionLifecycle';
import { searchConcepts, validateCode } from './terminologyRoutes';

const router = Router();
const INVALID = msg('Dieser Link ist ungültig, abgelaufen oder wurde schon benutzt. Bitte wenden Sie sich an Ihre Praxis.');

// Guessing a code is hopeless (256 bit). The brake only slows whoever keeps sending wrong codes: a
// valid link is checked first and always opens, since many patients may share one address (proxy, clinic Wi-Fi).
const attempts = new AttemptLimiter(30, 10 * 60 * 1000);

async function grantFor(req: Request, res: Response): Promise<{ provider: GuestAccessProvider; grant: GuestAccessGrant; token: string }> {
  const token = String(req.params.token || '');
  for (const provider of pluginRegistry.listGuestAccessProviders()) {
    const grant = await provider.resolve(token).catch(() => undefined);
    if (grant && typeof grant.sessionId === 'string') return { provider, grant, token };
  }
  const address = req.ip || 'unknown';
  if (attempts.blocked(address)) {
    res.set('Retry-After', String(attempts.retryAfter(address)));
    throw new HttpError(429, t('Zu viele ungültige Versuche. Bitte später erneut versuchen.'));
  }
  attempts.fail(address);
  throw new HttpError(404, t(INVALID), { code: 'guest-link-invalid' });
}

async function openSession(req: Request, res: Response) {
  const access = await grantFor(req, res);
  const record = await prisma.formSession.findUnique({ where: { id: access.grant.sessionId } });
  if (!record) throw new HttpError(404, t(INVALID), { code: 'guest-link-invalid' });
  if (record.mode === 'view' || record.status === 'submitted' || record.status === 'cancelled' || record.lifecycleState === 'deleted') {
    throw new HttpError(410, t('Dieses Formular kann nicht mehr ausgefüllt werden. Bitte wenden Sie sich an Ihre Praxis.'), { code: 'guest-form-closed' });
  }
  // The guest acts on behalf of whoever made the link and owns the session.
  const actor = { userId: record.userId, authMode: persistedAuthMode(record.authMode) };
  return { ...access, record, actor };
}

const valuesOf = (body: unknown) => {
  const values = (body as { values?: unknown })?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, t('Die Angaben fehlen.'));
  return values as Record<string, unknown>;
};

/**
 * A guest changes only what they can fill in: visible, editable fields and
 * repeated groups of the form. Everything else - read-only or hidden values
 * the team filled in beforehand, keys the form does not know - stays as stored.
 * What the form calculates from their input (a score, a duration) comes along:
 * the old result would no longer belong to the new input.
 */
export function guestValues(form: Pick<CanonicalForm, 'layout' | 'locales'> & { formScript?: { source?: unknown } }, stored: unknown, submitted: Record<string, unknown>): Record<string, any> {
  const result: Record<string, any> = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, unknown>) } : {};
  const editable = new Set(collectRuntimeFields(form).filter((field) => !field.repeatableGroupId && !field.readOnly && !field.alwaysHidden).map((field) => field.id));
  for (const group of collectRuntimeGroups(form)) if (!group.parentGroupId) editable.add(group.id);
  const computed = computedFieldIds(form.formScript);
  for (const field of collectRuntimeFields(form)) if (!field.repeatableGroupId && computed.has(field.id)) editable.add(field.id);
  for (const [key, value] of Object.entries(submitted)) {
    if (editable.has(key) && !['__proto__', 'constructor', 'prototype'].includes(key)) result[key] = value;
  }
  return result;
}

/** What a guest may see: values of the form's own fields, without those the form never shows. */
export function visibleValues(form: Pick<CanonicalForm, 'layout' | 'locales'>, stored: unknown): Record<string, unknown> {
  const values = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
  const fields = collectRuntimeFields(form);
  const hidden = new Set(fields.filter((field) => field.alwaysHidden).map((field) => field.id));
  const known = new Set([...fields.filter((field) => !field.repeatableGroupId).map((field) => field.id), ...collectRuntimeGroups(form).filter((group) => !group.parentGroupId).map((group) => group.id)]);
  const strip = (value: unknown): unknown => Array.isArray(value) ? value.map(strip)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => !hidden.has(key)).map(([key, item]) => [key, strip(item)])) : value;
  return Object.fromEntries(Object.entries(values).filter(([key]) => known.has(key) && !hidden.has(key)).map(([key, value]) => [key, strip(value)]));
}

const revisionOf = (body: unknown) => {
  const revision = (body as { revision?: unknown })?.revision;
  return typeof revision === 'number' ? revision : undefined;
};

router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); next(); });

router.get('/:token', asyncHandler(async (req, res) => {
  const { grant, record } = await openSession(req, res);
  const form = await formOf(record.formId);
  res.json({
    title: formName(form, currentLanguage()), organisation: grant.organisation, intro: grant.intro, expiresAt: grant.expiresAt,
    form: form.canonical_json, values: visibleValues(form.canonical_json as unknown as CanonicalForm, record.values), revision: record.revision, status: record.status,
  });
}));

async function formOf(formId: string) {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, t(INVALID), { code: 'guest-link-invalid' });
  return form;
}

/** The code lists a form offers in its visible fields. A guest gets no other catalogue. */
export function offersCodeList(form: Pick<CanonicalForm, 'layout' | 'locales'>, query: Record<string, unknown>): boolean {
  return collectRuntimeFields(form).some((field) => !field.alwaysHidden && field.codeMappings?.enabled && field.codeMappings.terminologies.some((list) =>
    Boolean(list.providerId) && list.providerId === query.provider
    && (['bindingId', 'bindingVersion', 'namespace', 'namespaceVersion'] as const).every((key) => (list[key] || '') === (query[key] ?? ''))));
}

for (const [path, answer] of [['search', (req: Request) => searchConcepts(req, 50)], ['validate', validateCode]] as const) {
  router.get(`/:token/terminology/${path}`, asyncHandler(async (req, res) => {
    const { record } = await openSession(req, res);
    const form = await formOf(record.formId);
    if (!offersCodeList(form.canonical_json as unknown as CanonicalForm, req.query)) throw new HttpError(403, t('Diese Codeliste gehört nicht zum Formular.'));
    res.json(await answer(req));
  }));
}

router.put('/:token/values', asyncHandler(async (req, res) => {
  const { record, actor } = await openSession(req, res);
  const form = await formOf(record.formId);
  const values = guestValues(form.canonical_json as unknown as CanonicalForm, record.values, valuesOf(req.body));
  const session = await patchFormSession(record.id, { values, expectedRevision: revisionOf(req.body) }, actor);
  res.json({ revision: session.revision });
}));

router.post('/:token/submit', asyncHandler(async (req, res) => {
  const { provider, token, record, actor } = await openSession(req, res);
  const form = await formOf(record.formId);
  const values = guestValues(form.canonical_json as unknown as CanonicalForm, record.values, valuesOf(req.body));
  const saved = await patchFormSession(record.id, { values, expectedRevision: revisionOf(req.body) }, actor);
  const checked = await validateFormSession(record.id, actor, saved.revision);
  if (!checked.valid) {
    return res.status(422).json({ error: t('Bitte die markierten Angaben prüfen.'), revision: checked.session.revision, issues: checked.issues });
  }
  await provider.complete(token);
  await writeAuditEvent({ action: 'guest.submitted', resourceType: 'form-session', resourceId: record.id, metadata: { provider: provider.id, formId: record.formId } });
  res.json({ done: true });
}));

export default router;
