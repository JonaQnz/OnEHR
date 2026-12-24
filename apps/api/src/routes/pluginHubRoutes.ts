import { Router, json } from 'express';
import { requirePermission } from '../middleware/auth';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { hasPermission } from '../services/authorizationService';
import { digest, hubStore, type HubRecord } from '../services/hubStore';
import { checkPluginSubmission, exportPluginSource, withScreenshots, type PluginEntry } from '../services/pluginSourceService';
import { pluginPackageFolder } from '../plugins/pluginRegistry';

/**
 * The local plugin hub: submit, review, list - like hubRoutes.ts for forms.
 * Submissions are kept as text. Nothing here installs or runs them.
 */
const hub = Router();
hub.use(requirePermission('plugin.configure'), json({ limit: '16mb' }));

type Submission = HubRecord & PluginEntry;
const store = hubStore<Submission>('plugin-hub');

hub.get('/', asyncHandler(async (req, res) => {
  const canReview = hasPermission(req.principal!, 'system.configure');
  const items = (await store.list()).filter(r => canReview || r.owner === req.principal!.userId || r.status === 'approved');
  res.set('Cache-Control', 'no-store').json({ canReview, items: items.map(({ owner, reviewer, ...item }) =>
    ({ ...item, mine: owner === req.principal!.userId })) });
}));

/** Either a plugin installed here ({ metadata, packageName, screenshots? }) or a prepared file ({ metadata, plugin }). */
hub.post('/', asyncHandler(async (req, res) => {
  const { metadata, packageName, screenshots, plugin: file } = req.body ?? {};
  let source = file;
  if (packageName !== undefined) {
    const folder = pluginPackageFolder(String(packageName));
    if (!folder) throw new HttpError(404, 'Dieses Plugin ist hier nicht installiert.');
    source = withScreenshots(exportPluginSource(folder), screenshots);
  }
  const { entry, plugin } = checkPluginSubmission({ metadata, plugin: source });
  const previous = (await store.list()).filter(r => r.packageName === entry.packageName && r.version === entry.version);
  if (previous.some(r => r.status !== 'rejected')) throw new HttpError(409, 'Diese Version ist bereits eingereicht oder freigegeben.');
  const id = digest(JSON.stringify([entry.packageName, entry.version, previous.length]));
  await store.create({ ...entry, id, owner: req.principal!.userId, submittedAt: new Date().toISOString(), status: 'pending' }, { plugin });
  res.status(201).json({ id, status: 'pending' });
}));

hub.get('/:id', asyncHandler(async (req, res) => {
  const entry = await store.read(String(req.params.id));
  if (entry.status !== 'approved' && entry.owner !== req.principal!.userId && !hasPermission(req.principal!, 'system.configure'))
    throw new HttpError(403, 'Keine Berechtigung für diese Einreichung.');
  const { plugin } = await store.content(entry.id);
  if (digest(JSON.stringify(plugin)) !== entry.sha256) throw new HttpError(409, 'Paket wurde verändert.');
  res.set('Cache-Control', 'no-store').json({ plugin });
}));

hub.post('/:id/decision', requirePermission('system.configure'), asyncHandler(async (req, res) => {
  res.json(await store.decide(String(req.params.id), req.body, req.principal!.userId));
}));

export default hub;
