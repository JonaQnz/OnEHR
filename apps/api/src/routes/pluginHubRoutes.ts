import { t } from 'core';
import { Router, json } from 'express';
import { requirePermission } from '../middleware/auth';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { hasPermission } from '../services/authorizationService';
import { digest, hubStore, type HubRecord } from '../services/hubStore';
import { checkPluginSubmission, exportPluginSource, withScreenshots, type PluginEntry, type PluginSource } from '../services/pluginSourceService';
import { getPluginPackageStatuses, pluginPackageFolder, pluginRegistry } from '../plugins/pluginRegistry';
import { installHubPlugin } from '../plugins/pluginInstaller';
import { writePluginAuditEvent } from '../services/auditService';

/**
 * The local plugin hub: submit, review, list, install - like hubRoutes.ts for forms.
 * Submissions are kept as text. Only an approved one can be installed, and its code runs once it is switched on.
 */
const hub = Router();
hub.use(requirePermission('plugin.configure'), json({ limit: '16mb' }));

type Submission = HubRecord & PluginEntry;
const store = hubStore<Submission>('plugin-hub');

async function sourceOf(entry: Submission): Promise<PluginSource> {
  const { plugin } = await store.content(entry.id);
  if (digest(JSON.stringify(plugin)) !== entry.sha256) throw new HttpError(409, t('Paket wurde verändert.'));
  return plugin;
}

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
    if (!folder) throw new HttpError(404, t('Dieses Plugin ist hier nicht installiert.'));
    source = withScreenshots(exportPluginSource(folder), screenshots);
  }
  const { entry, plugin } = checkPluginSubmission({ metadata, plugin: source });
  const previous = (await store.list()).filter(r => r.packageName === entry.packageName && r.version === entry.version);
  if (previous.some(r => r.status !== 'rejected')) throw new HttpError(409, t('Diese Version ist bereits eingereicht oder freigegeben.'));
  const id = digest(JSON.stringify([entry.packageName, entry.version, previous.length]));
  await store.create({ ...entry, id, owner: req.principal!.userId, submittedAt: new Date().toISOString(), status: 'pending' }, { plugin });
  res.status(201).json({ id, status: 'pending' });
}));

hub.get('/:id', asyncHandler(async (req, res) => {
  const entry = await store.read(String(req.params.id));
  if (entry.status !== 'approved' && entry.owner !== req.principal!.userId && !hasPermission(req.principal!, 'system.configure'))
    throw new HttpError(403, t('Keine Berechtigung für diese Einreichung.'));
  res.set('Cache-Control', 'no-store').json({ plugin: await sourceOf(entry) });
}));

/** Takes the code from the hub's own copy, never from the request, so what runs is what was reviewed. */
hub.post('/:id/install', asyncHandler(async (req, res) => {
  const entry = await store.read(String(req.params.id));
  if (entry.status !== 'approved') throw new HttpError(409, t('Nur freigegebene Plugins lassen sich installieren.'));
  await installHubPlugin(await sourceOf(entry), async () => {
    try { await writePluginAuditEvent(req.principal, 'plugin.installed', entry.packageName, { version: entry.version, sha256: entry.sha256 }); }
    catch { throw new HttpError(503, t('Das Plugin wurde nicht installiert, weil sich der Vorgang nicht protokollieren ließ.')); }
  });
  res.status(201).json({ ...pluginRegistry.snapshot(), packages: getPluginPackageStatuses() });
}));

hub.post('/:id/decision', requirePermission('system.configure'), asyncHandler(async (req, res) => {
  res.json(await store.decide(String(req.params.id), req.body, req.principal!.userId));
}));

export default hub;
