import { msg, t } from 'core';
import { validSettingsUrl } from '../services/settingsValidation';
import { errorOrigin } from '../middleware/diagnostics';
import { Router } from 'express';
import type { PluginActionContext } from 'plugin-api';
import { pluginRegistry } from '../plugins/pluginRegistry';
import { getConfig, getPluginSettings, getSafePluginSettings, saveConfig, savePluginSettings } from '../services/configService';
import { canSwitchOnPluginPackage, getPluginPackageStatuses, loadPluginPackage, pluginPackageFolder, pluginsRequiredBySettings, unloadPluginPackage } from '../plugins/pluginRegistry';
import { translated } from '../services/languageService';
import { exportPluginSource } from '../services/pluginSourceService';
import { changedFields, noteAuditEvent, writePluginAuditEvent as audit } from '../services/auditService';
import { removeHubPlugin } from '../plugins/pluginInstaller';
import { hasPermission } from '../services/authorizationService';
import { deriveAuthMode, requirePermission } from '../middleware/auth';
import { assertOwner } from '../services/formSessionLifecycle';
import { resolvePatientReference } from '../services/patientService';
import prisma from '../db/prisma';
import { asyncHandler, HttpError } from '../middleware/errorHandler';

const router = Router();

function globalSettingsContribution(pluginId: string): any {
  return pluginRegistry.getContributions().find((item) => item.pluginId === pluginId && item.extensionPoint === 'settings' && (item as any).scope === 'global');
}

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** The first value that does not match its declared kind, as a message; nested objects included. */
export function invalidSettingValue(properties: unknown, values: Record<string, unknown>, prefix = ''): string | undefined {
  if (!properties || typeof properties !== 'object') return undefined;
  for (const [key, schema] of Object.entries(properties as Record<string, any>)) {
    const value = values?.[key];
    if (value === undefined || value === '' || value === '***') continue;
    const title = t(schema?.title || prefix + key);
    if (schema?.type === 'object') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return t('„{title}“ ist ungültig.', { title });
      const nested = invalidSettingValue(schema.properties, value as Record<string, unknown>, `${prefix}${key}.`);
      if (nested) return nested;
      continue;
    }
    if (schema?.type === 'boolean' && typeof value !== 'boolean') return t('„{title}“ muss ein Ja/Nein-Wert sein.', { title });
    if (schema?.type === 'string' && typeof value !== 'string') return t('„{title}“ muss ein Text sein.', { title });
    if (typeof value === 'string' && value.length > 10_000) return t('„{title}“ ist zu lang.', { title });
    if (schema?.format === 'uri' && (typeof value !== 'string' || !validSettingsUrl(value))) return t('„{title}“: Bitte eine HTTP- oder HTTPS-Adresse ohne Zugangsdaten angeben.', { title });
    if (schema?.format === 'email' && (typeof value !== 'string' || !EMAIL.test(value.trim()))) return t('„{title}“ ist keine gültige E-Mail-Adresse.', { title });
    if (Array.isArray(schema?.enum) && !schema.enum.includes(value)) return t('„{title}“ hat einen unbekannten Wert.', { title });
  }
  return undefined;
}

/**
 * A secret or a consent belongs to the address it was given for: the schema
 * names that setting as `boundTo`. With another address a consent is taken back
 * unless it comes along, and a stored secret has to be entered again. Otherwise
 * a changed address would receive what was meant for the old one.
 */
function settleBoundSettings(properties: unknown, stored: Record<string, unknown>, updates: Record<string, unknown>): string | undefined {
  if (!properties || typeof properties !== 'object') return undefined;
  const schemas = properties as Record<string, any>;
  const address = (value: unknown) => String(value ?? '').trim().replace(/\/+$/, '');
  for (const [key, schema] of Object.entries(schemas)) {
    const target = schema?.boundTo;
    if (typeof target !== 'string' || !(target in updates) || address(updates[target]) === address(stored[target])) continue;
    if (schema.type === 'boolean') { if (stored[key] === true && updates[key] === undefined) updates[key] = false; }
    else if (stored[key] && (updates[key] === undefined || updates[key] === '***')) {
      return t('„{title}“ gilt nur für die bisherige Angabe bei „{title2}“. Bitte neu eingeben oder leeren.', { title: t(schema.title || key), title2: t(schemas[target]?.title || target) });
    }
  }
  return undefined;
}

/** Only what a plugin declared can be called, under the rules of the place it was declared for. */
function declaredAction(pluginId: string, actionId: string) {
  for (const item of pluginRegistry.getContributions()) {
    if (item.pluginId !== pluginId) continue;
    if (item.extensionPoint === 'ui') {
      const draws = item.actionId === actionId;
      const action = item.actions?.find((entry) => entry.actionId === actionId);
      if (draws || action) return { contribution: item, readsOnly: draws || action!.readsOnly === true, forAdministrators: item.slot !== 'session', needsSession: item.slot === 'session' };
    } else if ((item.extensionPoint === 'settings' || item.extensionPoint === 'runtime' || item.extensionPoint === 'form') && item.actionId === actionId) {
      return {
        contribution: item, needsSession: false,
        readsOnly: item.extensionPoint === 'settings' || (item.extensionPoint === 'runtime' && item.readsOnly === true),
        forAdministrators: item.extensionPoint === 'settings' && item.scope === 'global',
      };
    }
  }
  return undefined;
}

function declaredSettingsKeys(contribution: any): string[] | undefined {
  const properties = contribution?.propertySchema?.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return undefined;
  return Object.keys(properties);
}

// Runtime clients need the catalog to render declared form contributions, but
// changing plugin packages remains an administrative operation.
router.get('/', requirePermission('form.execute'), (req, res) => {
  res.json(translated({ ...pluginRegistry.snapshot(), packages: hasPermission(req.principal!, 'plugin.configure') ? getPluginPackageStatuses() : [] }));
});

/** What a plugin consists of, as the file the hub on GitHub takes. Reads the package, never runs it. */
router.get('/packages/:packageName/source', requirePermission('plugin.configure'), (req, res) => {
  const folder = pluginPackageFolder(String(req.params.packageName));
  if (!folder) throw new HttpError(404, t('Dieses Plugin ist hier nicht installiert.'));
  res.set('Cache-Control', 'no-store').json(exportPluginSource(folder));
});

/** The Composition designer only exposes explicit widget package contributions. */
router.get('/widget-packages', requirePermission('form.design'), asyncHandler(async (_req, res) => {
  const contributions = pluginRegistry.getContributions()
    .filter((contribution) => contribution.extensionPoint === 'widget') as Array<any>;
  const requestedFunctions = contributions.flatMap((contribution) => contribution.widgets.map((widget: any) => widget.aqlFunction));
  const availableFunctions = await prisma.aqlFunction.findMany({
    where: { enabled: true, OR: requestedFunctions.map((functionRef: any) => ({ packageName: functionRef.packageName, name: functionRef.name })) },
    select: { id: true, packageName: true, name: true },
  });
  const functionIds = new Map(availableFunctions.map((item) => [`${item.packageName}.${item.name}`, item.id]));
  const packages = contributions.map((contribution) => {
    const widgets = contribution.widgets.map((widget: any) => {
      const aqlFunctionId = functionIds.get(`${widget.aqlFunction.packageName}.${widget.aqlFunction.name}`);
      return { ...widget, ...(aqlFunctionId ? { aqlFunctionId } : {}), available: Boolean(aqlFunctionId) };
    });
    return {
      id: `${contribution.pluginId}:${contribution.packageId}`,
      pluginId: contribution.pluginId,
      packageId: contribution.packageId,
      key: contribution.key,
      label: t(contribution.label),
      widgets: translated(widgets),
      available: widgets.some((widget: any) => widget.available),
    };
  });
  // The technical Widget Editor persists configured widgets in the database.
  // They are first-party widget packages for the designer as well: unlike a
  // plugin declaration they already own a validated AQL mapping and must be
  // referenced by widgetId so runtime execution cannot drift from that mapping.
  const storedWidgets = await prisma.dataWidget.findMany({
    where: { enabled: true },
    select: { id: true, name: true, description: true, aqlFunctionId: true, configuration: true },
    orderBy: { name: 'asc' },
  });
  if (storedWidgets.length > 0) {
    const customWidgetsByPackage = new Map<string, typeof storedWidgets>();
    for (const widget of storedWidgets) {
      const configuration = widget.configuration && typeof widget.configuration === 'object' && !Array.isArray(widget.configuration)
        ? widget.configuration as Record<string, unknown>
        : {};
      const pkgName = typeof configuration.packageName === 'string' && configuration.packageName.trim() ? configuration.packageName.trim() : msg('Konfigurierte Widgets');
      if (!customWidgetsByPackage.has(pkgName)) customWidgetsByPackage.set(pkgName, []);
      customWidgetsByPackage.get(pkgName)!.push(widget);
    }
    
    // Sort packages alphabetically, but keep "Konfigurierte Widgets" last
    const packageNames = Array.from(customWidgetsByPackage.keys()).sort((a, b) => {
      if (a === 'Konfigurierte Widgets') return 1;
      if (b === 'Konfigurierte Widgets') return -1;
      return a.localeCompare(b);
    });

    for (const pkgName of packageNames) {
      const widgetsInPkg = customWidgetsByPackage.get(pkgName)!;
      const pkgIdSafe = pkgName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      packages.push({
        id: `watehr:custom-widgets:${pkgIdSafe}`,
        pluginId: `watehr.custom-widgets.${pkgIdSafe}`,
        packageId: `custom-widgets-${pkgIdSafe}`,
        key: `watehr.custom-widgets.${pkgIdSafe}`,
        label: t(pkgName),
        available: true,
        widgets: widgetsInPkg.map((widget) => {
          const configuration = widget.configuration && typeof widget.configuration === 'object' && !Array.isArray(widget.configuration)
            ? widget.configuration as Record<string, unknown>
            : {};
          const display = configuration.display;
          const chartType = ['line', 'area', 'bar', 'metric', 'table', 'text', 'matrix', 'timeline'].includes(String(display)) ? display : 'table';
          return {
            id: widget.id,
            widgetId: widget.id,
            title: widget.name,
            ...(widget.description ? { description: widget.description } : {}),
            aqlFunctionId: widget.aqlFunctionId,
            requiredContext: ['ehrId'],
            columns: {
              value: typeof configuration.valueColumn === 'string' ? configuration.valueColumn : 'value',
              ...(typeof configuration.labelColumn === 'string' ? { label: configuration.labelColumn } : {}),
              ...(typeof configuration.timeColumn === 'string' ? { time: configuration.timeColumn } : {}),
            },
            chart: { type: chartType },
            ...(configuration.referenceRange ? { referenceRange: configuration.referenceRange } : {}),
            available: true,
          };
        }),
      });
    }
  }
  res.json({ packages });
}));

router.get('/settings/:pluginId', requirePermission('plugin.configure'), (req, res) => {
  const pluginId = typeof req.params.pluginId === 'string' ? req.params.pluginId : '';
  const contribution = globalSettingsContribution(pluginId);
  if (!contribution) return res.status(404).json({ error: 'Global plugin settings are not declared' });
  return res.json({
    pluginId,
    settings: getSafePluginSettings(pluginId, contribution.secretKeys || []),
    contribution: translated(contribution),
  });
});

router.post('/settings/:pluginId', requirePermission('plugin.configure'), asyncHandler(async (req, res) => {
  const pluginId = typeof req.params.pluginId === 'string' ? req.params.pluginId : '';
  const contribution = globalSettingsContribution(pluginId);
  if (!contribution) return res.status(404).json({ error: 'Global plugin settings are not declared' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Settings must be an object' });
  const allowedKeys = declaredSettingsKeys(contribution);
  const updates = { ...req.body } as Record<string, unknown>;
  if (allowedKeys && Object.keys(updates).some((key) => !allowedKeys.includes(key))) return res.status(400).json({ error: 'Unknown plugin setting' });
  // Every setting the plugin declares as an address or e-mail is checked, whichever plugin it is.
  const properties = contribution?.propertySchema?.properties;
  const before = getPluginSettings(pluginId);
  const problem = invalidSettingValue(properties, updates) || settleBoundSettings(properties, before, updates);
  if (problem) return res.status(400).json({ error: problem });
  savePluginSettings(pluginId, updates);
  const fields = changedFields(before, getPluginSettings(pluginId));
  if (fields.length) await noteAuditEvent({ actorUserId: req.principal?.userId, action: 'plugin.settings.updated', resourceType: 'plugin', resourceId: pluginId, metadata: { fields } });
  return res.json({
    pluginId,
    settings: getSafePluginSettings(pluginId, contribution.secretKeys || []),
    contribution: translated(contribution),
  });
}));

router.post('/actions/:pluginId/:actionId', requirePermission('form.execute'), asyncHandler(async (req, res) => {
  const pluginId = typeof req.params.pluginId === 'string' ? req.params.pluginId : '';
  const actionId = typeof req.params.actionId === 'string' ? req.params.actionId : '';
  console.log('[PluginRoutes] Action received');

  const declared = declaredAction(pluginId, actionId);
  if (!declared) {
    console.warn('[PluginRoutes] Undeclared action');
    return res.status(404).json({ error: 'Plugin action is not declared' });
  }
  const { contribution, readsOnly, forAdministrators, needsSession } = declared;
  if (forAdministrators && !hasPermission(req.principal!, 'plugin.configure')) return res.status(403).json({ error: t('Dafür ist das Recht nötig, Plugins einzurichten.') });
  if (needsSession && typeof req.body?.sessionId !== 'string') return res.status(400).json({ error: t('Diese Ansicht gehört zu einem geöffneten Formular.') });

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, any> : {};
  // Who the form is about and everything in `metadata` come from the server, never from the caller: without a session
  // there is no patient. `input` is the one place for what the browser has to say.
  const context: PluginActionContext = {
    formId: typeof body.formId === 'string' ? body.formId : undefined,
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
    userId: req.principal?.userId,
    principal: req.principal,
    form: body.form && typeof body.form === 'object' && !Array.isArray(body.form) ? body.form : {},
    data: body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {},
    input: body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {},
    metadata: {
      authSource: req.principal?.authSource || 'local',
      pluginSettings: getPluginSettings(contribution.pluginId) as Record<string, any>,
    },
  };
  let patientNamespace: string | undefined;
  if (context.sessionId) {
    // An action on a session (print it, hand it to the patient) is only for whoever may open that session.
    const session = await prisma.formSession.findUnique({ where: { id: context.sessionId } });
    if (!session) return res.status(404).json({ error: 'Form session not found' });
    try { assertOwner(session, { userId: req.principal?.userId || '', authMode: deriveAuthMode(req.principal?.authSource) }); } catch {
      return res.status(403).json({ error: 'You do not have access to this form session' });
    }
    // The browser greys these out, but the rule holds here: a sent or view-only form no longer changes.
    if (!readsOnly && (session.mode === 'view' || ['submitted', 'cancelled'].includes(session.status))) {
      return res.status(409).json({ error: t('Das Formular ist abgeschlossen und lässt sich nicht mehr ändern.') });
    }
    context.formId = session.formId;
    context.patientId = session.patientId;
    patientNamespace = session.patientNamespace || undefined;
    context.metadata = { ...context.metadata, status: session.status, mode: session.mode };
    // The stored form, not a copy from the browser: forms can exceed the size of a request, and a copy could be altered.
    const form = await prisma.form.findUnique({ where: { id: session.formId } });
    if (form) context.form = { ...(form.canonical_json as Record<string, any>), id: form.id, version: form.version, name: form.name };
  }
  try {
    // A plugin that declares patient:read (e.g. to print a letter) gets who the form is about, if the user may see that.
    const mayReadPatient = pluginRegistry.getManifests().find((item) => item.id === contribution.pluginId)?.permissions?.includes('patient:read');
    if (context.patientId && mayReadPatient && req.principal && hasPermission(req.principal, 'patient.read')) {
      const patient = await resolvePatientReference(context.patientId, patientNamespace);
      if (patient) {
        context.metadata = {
          ...context.metadata,
          patient: { firstName: patient.firstName, lastName: patient.lastName, identifier: patient.patientId, ...(patient.birthDate ? { birthDate: patient.birthDate } : {}), ...(patient.gender ? { gender: patient.gender } : {}) },
        };
      }
    }
    if (contribution.extensionPoint === 'settings' && context.formId) {
      const storedForm = await prisma.form.findUnique({ where: { id: context.formId } });
      if (!storedForm) return res.status(404).json({ error: 'Form not found' });
      context.form = {
        ...(storedForm.canonical_json as Record<string, any>),
        id: storedForm.id,
        version: storedForm.version,
        name: storedForm.name,
      };
    }
    const result = await pluginRegistry.runAction(contribution.pluginId, actionId, context);
    if (result.errors && result.errors.length > 0) {
      console.warn('[PluginRoutes] Action returned errors', JSON.stringify({ pluginId, actionId }));
      return res.status(422).json(result);
    }
    return res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to execute plugin action';
    console.error('[PluginRoutes] Action failed', JSON.stringify({ pluginId, actionId, ...errorOrigin(error) }));
    return res.status(error instanceof HttpError ? error.status : 400).json({ error: message });
  }
}));

router.post('/load', requirePermission('plugin.configure'), asyncHandler(async (req, res) => {
  const packageName = typeof req.body?.packageName === 'string' ? req.body.packageName.trim() : '';
  if (!packageName) return res.status(400).json({ error: 'packageName is required' });
  if (!canSwitchOnPluginPackage(packageName)) return res.status(404).json({ error: t('Dieses Plugin ist auf dem Server nicht installiert.') });

  let manifest;
  try {
    const wasOn = getPluginPackageStatuses().some((item) => item.packageName === packageName && item.enabled);
    manifest = await loadPluginPackage(packageName);
    // No plugin code without a trace of who switched it on.
    try { await audit(req.principal, 'plugin.enabled', packageName, { pluginId: manifest.id, version: manifest.version, permissions: [...(manifest.permissions || [])] }); }
    catch {
      if (!wasOn) unloadPluginPackage(packageName);
      return res.status(503).json({ error: t('Das Plugin wurde nicht eingeschaltet, weil sich der Vorgang nicht protokollieren ließ.') });
    }
    const configured = getConfig().pluginPackages || [];
    if (!configured.includes(packageName)) saveConfig({ pluginPackages: [...configured, packageName] });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to load plugin';
    return res.status(400).json({ error: message });
  }
  return res.status(201).json(translated({ ...pluginRegistry.snapshot(), packageName, manifest, packages: getPluginPackageStatuses() }));
}));

router.post('/unload', requirePermission('plugin.configure'), asyncHandler(async (req, res) => {
  const packageName = typeof req.body?.packageName === 'string' ? req.body.packageName.trim() : '';
  if (!packageName) return res.status(400).json({ error: 'packageName is required' });
  const usedBy = pluginsRequiredBySettings().get(packageName);
  if (usedBy) return res.status(409).json({ error: t('Die Systemverbindung „{usedBy}“ meldet sich über dieses Plugin an. Stelle sie zuerst unter „Einstellungen“ um.', { usedBy }) });

  try {
    const removed = unloadPluginPackage(packageName);
    if (!removed) return res.status(404).json({ error: 'Plugin package is not loaded' });
    const configured = (getConfig().pluginPackages || []).filter((name) => name !== packageName);
    saveConfig({ pluginPackages: configured });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to unload plugin';
    return res.status(400).json({ error: message });
  }
  // Switching off has to work even when the log does not.
  await audit(req.principal, 'plugin.disabled', packageName).catch((error) => console.error('[PluginRoutes] Audit event could not be written', JSON.stringify(errorOrigin(error))));
  return res.json(translated({ ...pluginRegistry.snapshot(), packageName, enabled: false, packages: getPluginPackageStatuses() }));
}));

/** Undoes an installation from the local hub (pluginHubRoutes.ts). */
router.delete('/packages/:packageName', requirePermission('plugin.configure'), asyncHandler(async (req, res) => {
  const packageName = String(req.params.packageName);
  await removeHubPlugin(packageName, () => audit(req.principal, 'plugin.removed', packageName));
  // It may still be listed if it was switched on and did not start.
  const configured = getConfig().pluginPackages || [];
  if (configured.includes(packageName)) saveConfig({ pluginPackages: configured.filter((name) => name !== packageName) });
  res.json({ ...pluginRegistry.snapshot(), packages: getPluginPackageStatuses() });
}));

export default router;
