import { Router, json } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile, link, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { requirePermission } from '../middleware/auth';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { hasPermission } from '../services/authorizationService';
import { exportFormBundle, stableStringify, validateFormBundle } from '../services/formBundleService';

const hub = Router();
hub.use(requirePermission('form.design'), json({ limit: '4mb' }));
const root = () => join(process.env.DATA_DIR || resolve(__dirname, '../../../../data'), 'hub');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const validId = /^[a-f0-9]{64}$/;
type Submission = {
  id: string; author: string; category: string; description: string; language: string; license: string;
  packageId: string; name: string; version: string; lineage: string; rootHash: string; sha256: string;
  owner: string; submittedAt: string; status: 'pending' | 'approved' | 'rejected';
  reviewer?: string; reason?: string; reviewedAt?: string;
};

async function read(id: string): Promise<Submission> {
  if (!validId.test(id)) throw new HttpError(404, 'Einreichung nicht gefunden.');
  const folder = join(root(), id);
  try {
    const record = JSON.parse(await readFile(join(folder, 'entry.json'), 'utf8'));
    try { return { ...record, ...JSON.parse(await readFile(join(folder, 'decision.json'), 'utf8')) }; }
    catch (e: any) { if (e.code !== 'ENOENT') throw e; return record; }
  } catch (e: any) {
    if (e.code === 'ENOENT') throw new HttpError(404, 'Einreichung nicht gefunden.');
    throw e;
  }
}
async function records() {
  await mkdir(root(), { recursive: true, mode: 0o700 });
  const ids = (await readdir(root())).filter(id => validId.test(id));
  return (await Promise.all(ids.map(read))).sort((a,b) => b.submittedAt.localeCompare(a.submittedAt));
}

hub.get('/', asyncHandler(async (req, res) => {
  const canReview = hasPermission(req.principal!, 'system.configure');
  const items = (await records()).filter(r => canReview || r.owner === req.principal!.userId || r.status === 'approved');
  res.set('Cache-Control', 'no-store').json({ canReview, items: items.map(({ owner, reviewer, ...item }) =>
    ({ ...item, mine: owner === req.principal!.userId })) });
}));

hub.post('/', asyncHandler(async (req, res) => {
  const { metadata, formId, screenshot, items } = req.body ?? {};
  const field = (key: string, max = 150) => {
    const value = metadata?.[key];
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, 'Ungültige Angabe: ' + key);
    return value.trim();
  };
  const packageId = field('packageId', 100);
  if (!/^[a-z0-9][a-z0-9.-]{2,99}$/.test(packageId) || typeof formId !== 'string' || !formId || !Array.isArray(items))
    throw new HttpError(400, 'Ungültige Paket-ID oder Formularreferenz.');
  if (screenshot !== undefined && (typeof screenshot !== 'string' || screenshot.length > 2796226 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(screenshot))) throw new HttpError(400, 'Ungültiges PNG.');
  // Re-export from the authenticated instance. Never accept executable content in the request.
  const bundle = await exportFormBundle(formId);
  const a = bundle.manifest;
  if (stableStringify(items) !== stableStringify(a.items)) throw new HttpError(409, 'Paket hat sich geändert. Bitte Export neu laden.');
  if (validateFormBundle(bundle).errors.length || bundle.warnings.length) throw new HttpError(422, 'Unvollständiges Paket. Bitte Exportwarnungen prüfen.');
  a.source.instance = 'OnEHR Hub';
  const raw = JSON.stringify(bundle);
  if (Buffer.byteLength(raw) >= 50 * 1024 ** 2 || /"(?:password|accessToken|apiKey|clientSecret|authorization)"\s*:\s*"[^"]+"/i.test(raw))
    throw new HttpError(422, 'Paket zu groß oder mögliche Zugangsdaten enthalten.');
  const history = (await records()).filter(r => r.packageId === packageId || r.lineage === a.source.lineageId);
  if (history.some(r => r.lineage !== a.source.lineageId || r.packageId !== packageId))
    throw new HttpError(409, 'Formularlinie und Paket-ID müssen zusammenbleiben.');
  const previous = history.filter(r => r.version === a.version);
  if (previous.some(r => r.status !== 'rejected')) throw new HttpError(409, 'Diese Version ist bereits eingereicht oder freigegeben.');
  const id = digest(JSON.stringify([packageId, a.version, previous.length]));
  const record: Submission = { id, packageId, author: field('author'), category: field('category',60), language: field('language',32),
    description: field('description',1500), license: field('license',120), name: a.name, version: a.version, lineage: a.source.lineageId,
    rootHash: a.items.find(i => i.key === a.root)!.checksum, sha256: digest(raw),
    owner: req.principal!.userId, submittedAt: new Date().toISOString(), status: 'pending' };
  const temp = join(root(), randomUUID());
  await mkdir(temp, { mode: 0o700 });
  try {
    await writeFile(join(temp, 'entry.json'), JSON.stringify(record));
    await writeFile(join(temp, 'package.json'), JSON.stringify({ bundle, screenshot }));
    await rename(temp, join(root(), id));
  } catch (e: any) {
    await rm(temp, { recursive:true, force:true });
    if (['EEXIST','ENOTEMPTY'].includes(e.code)) throw new HttpError(409, 'Bereits eingereicht.');
    throw e;
  }
  res.status(201).json({ id, status: 'pending' });
}));

hub.get('/:id', asyncHandler(async (req, res) => {
  const entry = await read(String(req.params.id));
  if (entry.status !== 'approved' && entry.owner !== req.principal!.userId && !hasPermission(req.principal!, 'system.configure'))
    throw new HttpError(403, 'Keine Berechtigung für diese Einreichung.');
  const data = JSON.parse(await readFile(join(root(), entry.id, 'package.json'), 'utf8'));
  if (digest(JSON.stringify(data.bundle)) !== entry.sha256) throw new HttpError(409, 'Paket wurde verändert.');
  res.set('Cache-Control', 'no-store').json(data);
}));

hub.post('/:id/decision', requirePermission('system.configure'), asyncHandler(async (req,res) => {
  const { status, reason } = req.body ?? {};
  if (!['approved','rejected'].includes(status) || typeof reason !== 'string' || reason.length > 500 || (status === 'rejected' && !reason.trim()))
    throw new HttpError(400, 'Für eine Ablehnung ist eine Begründung erforderlich.');
  const entry = await read(String(req.params.id));
  const folder = join(root(), entry.id);
  const temp = join(folder, randomUUID());
  const decision = { status, reason:reason.trim(), reviewer:req.principal!.userId, reviewedAt:new Date().toISOString() };
  await writeFile(temp, JSON.stringify(decision));
  try { await link(temp, join(folder, 'decision.json')); }
  catch (e: any) {
    if (e.code === 'EEXIST') throw new HttpError(409, 'Diese Einreichung wurde bereits geprüft.');
    throw e;
  } finally { await unlink(temp); }
  res.json({ status });
}));

export default hub;
