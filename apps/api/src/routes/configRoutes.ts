import { t } from 'core';
import { validateSettings } from '../services/settingsValidation';
import { formInstanceTemplateFile } from '../services/formInstanceTemplate';
import { formInstanceIndexRun, rebuildFormInstanceIndex } from '../services/formInstanceIndexService';
import { checkSetting } from '../services/settingsChecks';
import { clearConnectionTokens, listConnectionAuthProviders } from '../services/ehrbaseConnectionPlugins';
import { Router } from 'express';
import prisma from '../db/prisma';
import { getConfig, getSafeConfig, saveConfig, type AppConfig } from '../services/configService';
import { changedFields, noteAuditEvent } from '../services/auditService';
import { requirePermission } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';

const router = Router();

/** Sign-in methods the settings can offer: built in plus those from switched-on plugins. */
function connectionAuthMethods() {
  return listConnectionAuthProviders().map((provider) => ({
    id: provider.id, label: t(provider.displayName), fields: provider.fields || [],
    login: typeof provider.authenticateLogin === 'function', fhirPatient: typeof provider.createFhirPatient === 'function',
  }));
}

router.get('/', requirePermission('system.configure'), (req, res) => {
  try {
    res.json({ ...getSafeConfig(), connectionAuthMethods: connectionAuthMethods() });
  } catch (error: any) {
    res.status(500).json({ error: t('Die Konfigurationsdatei konnte nicht verarbeitet werden.') });
  }
});

// A single, safe field out of the full config (which sits behind
// system.configure) - any form.design tool that lets an author test against
// real patient data (widget preview, FormBuilder's Preview tab, ...) needs
// to know the operator's configured "always test against this patient"
// EHR-ID without getting the rest of AppConfig (secrets included).
router.get('/preview-defaults', requirePermission('form.design'), (_req, res) => {
  res.json({ defaultEhrId: getConfig().defaultEhrId || '' });
});

// Same pattern as preview-defaults above, but for the runtime (form.execute)
// audience instead of the design-time one: LiveForm.tsx's own autosave
// falls back to these when a form doesn't set its own
// settings.runtime.autosaveEnabled/autosaveDebounceMs.
router.get('/runtime-defaults', requirePermission('form.execute'), (_req, res) => {
  const config = getConfig();
  res.json({ autosaveEnabledByDefault: config.autosaveEnabledByDefault ?? true, autosaveDebounceMsDefault: config.autosaveDebounceMsDefault ?? 2500, patientCockpitFormParentId: config.patientCockpitFormParentId || '' });
});

router.get('/hub', requirePermission('form.design'), (_req, res) => {
  res.set('Cache-Control', 'no-store').json(getConfig().hub ?? null);
});

router.get('/plugin-hub', requirePermission('plugin.configure'), (_req, res) => {
  res.set('Cache-Control', 'no-store').json(getConfig().pluginHub);
});

/** For an EHRbase that does not let onEHR add the template itself. */
router.get('/form-instance-template', requirePermission('system.configure'), (_req, res) => {
  res.type('application/xml').download(formInstanceTemplateFile);
});

/** The index of filled-in forms: what is in it, and how far a rebuild is. */
router.get('/form-instance-index', requirePermission('system.configure'), asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ ...formInstanceIndexRun(), forms: await prisma.formInstance.count() });
}));
router.post('/form-instance-index/rebuild', requirePermission('system.configure'), asyncHandler(async (_req, res) => {
  res.status(202).json({ ...rebuildFormInstanceIndex(), forms: await prisma.formInstance.count() });
}));

router.post('/check/:service', requirePermission('system.configure'), async (req, res) => {
  const result = await checkSetting(req.params.service);
  if (!result) return res.status(404).json({ error: t('Unbekannter Dienst.') });
  res.json(result);
});

/** What a save changed, by name. Connections field by field, so that a new address is told apart from a new password. */
function changedSettings(before: AppConfig, after: AppConfig, sent: string[]): string[] {
  // Without the fields that only repeat the active connection for older clients.
  const names = changedFields(before, after).filter((name) => name !== 'ehrbaseConnections' && [...sent, 'activeEhrbaseConnectionId'].includes(name));
  const [old, now] = [before, after].map((config) => new Map((config.ehrbaseConnections || []).map((connection) => [connection.id, connection])));
  const fields = [...new Set([...old.keys(), ...now.keys()])].flatMap((id) => changedFields(old.get(id) ?? {}, now.get(id) ?? {}));
  return [...names, ...new Set(fields.map((field) => `ehrbaseConnections.${field}`))].sort();
}

router.post('/', requirePermission('system.configure'), asyncHandler(async (req, res) => {
  try {
    const error = validateSettings(req.body, getSafeConfig());
    if (error) return res.status(400).json({ error });
    const before = getConfig();
    saveConfig(req.body);
    if (req.body.ehrbaseConnections) clearConnectionTokens();
    const fields = changedSettings(before, getConfig(), Object.keys(req.body));
    if (fields.length) await noteAuditEvent({ actorUserId: req.principal?.userId, action: 'settings.updated', resourceType: 'settings', metadata: { fields } });
    res.json({ message: 'Configuration saved successfully', config: { ...getSafeConfig(), connectionAuthMethods: connectionAuthMethods() } });
  } catch (error: any) {
    res.status(500).json({ error: t('Die Konfigurationsdatei konnte nicht verarbeitet werden.') });
  }
}));

export default router;
