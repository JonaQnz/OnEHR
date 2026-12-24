import { validateSettings } from '../services/settingsValidation';
import { checkSetting } from '../services/settingsChecks';
import { clearConnectionTokens } from '../services/ehrbaseConnectionPlugins';
import { Router } from 'express';
import { getConfig, getSafeConfig, saveConfig } from '../services/configService';
import { requirePermission } from '../middleware/auth';

const router = Router();

router.get('/', requirePermission('system.configure'), (req, res) => {
  try {
    res.json(getSafeConfig());
  } catch (error: any) {
    res.status(500).json({ error: 'Die Konfigurationsdatei konnte nicht verarbeitet werden.' });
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

router.post('/check/:service', requirePermission('system.configure'), async (req, res) => {
  const result = await checkSetting(req.params.service);
  if (!result) return res.status(404).json({ error: 'Unbekannter Dienst.' });
  res.json(result);
});

router.post('/', requirePermission('system.configure'), (req, res) => {
  try {
    const error = validateSettings(req.body, getSafeConfig());
    if (error) return res.status(400).json({ error });
    saveConfig(req.body);
    if (req.body.ehrbaseConnections) clearConnectionTokens();
    res.json({ message: 'Configuration saved successfully', config: getSafeConfig() });
  } catch (error: any) {
    res.status(500).json({ error: 'Die Konfigurationsdatei konnte nicht verarbeitet werden.' });
  }
});

export default router;
