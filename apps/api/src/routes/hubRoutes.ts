import { t } from 'core';
import { Router } from 'express';
import { requirePermission } from '../middleware/auth';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { jsonBody } from '../middleware/requestBody';
import { hasPermission } from '../services/authorizationService';
import { digest, hubStore, type HubRecord } from '../services/hubStore';
import { exportFormBundle, stableStringify, validateFormBundle } from '../services/formBundleService';

const hub = Router();
hub.use(requirePermission('form.design'), jsonBody('4mb'));
type Submission = HubRecord & {
  author: string; category: string; description: string; language: string; license: string;
  packageId: string; name: string; lineage: string; rootHash: string;
};
const store = hubStore<Submission>('hub');

hub.get('/', asyncHandler(async (req, res) => {
  const canReview = hasPermission(req.principal!, 'system.configure');
  const items = (await store.list()).filter(r => canReview || r.owner === req.principal!.userId || r.status === 'approved');
  res.set('Cache-Control', 'no-store').json({ canReview, items: items.map(({ owner, reviewer, ...item }) =>
    ({ ...item, mine: owner === req.principal!.userId })) });
}));

hub.post('/', asyncHandler(async (req, res) => {
  const { metadata, formId, screenshot, items } = req.body ?? {};
  const field = (key: string, max = 150) => {
    const value = metadata?.[key];
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, t('Ungültige Angabe: ') + key);
    return value.trim();
  };
  const packageId = field('packageId', 100);
  if (!/^[a-z0-9][a-z0-9.-]{2,99}$/.test(packageId) || typeof formId !== 'string' || !formId || !Array.isArray(items))
    throw new HttpError(400, t('Ungültige Paket-ID oder Formularreferenz.'));
  if (screenshot !== undefined && (typeof screenshot !== 'string' || screenshot.length > 2796226 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(screenshot))) throw new HttpError(400, t('Ungültiges PNG.'));
  // Re-export from the authenticated instance. Never accept executable content in the request.
  const bundle = await exportFormBundle(formId);
  const a = bundle.manifest;
  if (stableStringify(items) !== stableStringify(a.items)) throw new HttpError(409, t('Paket hat sich geändert. Bitte Export neu laden.'));
  if (validateFormBundle(bundle).errors.length || bundle.warnings.length) throw new HttpError(422, t('Unvollständiges Paket. Bitte Exportwarnungen prüfen.'));
  a.source.instance = 'OnEHR Hub';
  const raw = JSON.stringify(bundle);
  if (Buffer.byteLength(raw) >= 50 * 1024 ** 2 || /"(?:password|accessToken|apiKey|clientSecret|authorization)"\s*:\s*"[^"]+"/i.test(raw))
    throw new HttpError(422, t('Paket zu groß oder mögliche Zugangsdaten enthalten.'));
  const history = (await store.list()).filter(r => r.packageId === packageId || r.lineage === a.source.lineageId);
  if (history.some(r => r.lineage !== a.source.lineageId || r.packageId !== packageId))
    throw new HttpError(409, t('Formularlinie und Paket-ID müssen zusammenbleiben.'));
  const previous = history.filter(r => r.version === a.version);
  if (previous.some(r => r.status !== 'rejected')) throw new HttpError(409, t('Diese Version ist bereits eingereicht oder freigegeben.'));
  const id = digest(JSON.stringify([packageId, a.version, previous.length]));
  const record: Submission = { id, packageId, author: field('author'), category: field('category',60), language: field('language',32),
    description: field('description',1500), license: field('license',120), name: a.name, version: a.version, lineage: a.source.lineageId,
    rootHash: a.items.find(i => i.key === a.root)!.checksum, sha256: digest(raw),
    owner: req.principal!.userId, submittedAt: new Date().toISOString(), status: 'pending' };
  await store.create(record, { bundle, screenshot });
  res.status(201).json({ id, status: 'pending' });
}));

hub.get('/:id', asyncHandler(async (req, res) => {
  const entry = await store.read(String(req.params.id));
  if (entry.status !== 'approved' && entry.owner !== req.principal!.userId && !hasPermission(req.principal!, 'system.configure'))
    throw new HttpError(403, t('Keine Berechtigung für diese Einreichung.'));
  const data = await store.content(entry.id);
  if (digest(JSON.stringify(data.bundle)) !== entry.sha256) throw new HttpError(409, t('Paket wurde verändert.'));
  res.set('Cache-Control', 'no-store').json(data);
}));

hub.post('/:id/decision', requirePermission('system.configure'), asyncHandler(async (req,res) => {
  res.json(await store.decide(String(req.params.id), req.body, req.principal!.userId));
}));

export default hub;
