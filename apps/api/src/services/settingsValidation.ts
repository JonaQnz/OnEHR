import { availableLanguages, msg, t } from 'core';
import { SYSTEM_PURPOSES, type AppConfig } from './configService';
import { ConnectionAuthUnavailableError, findConnectionAuthProvider } from './ehrbaseConnectionPlugins';

const ranges = {
  sessionLifetimeMinutes: [5, 10080, msg('Sitzungsdauer in Minuten')],
  patientSyncIntervalSeconds: [10, 86400, msg('Synchronisierungsintervall in Sekunden')],
  autosaveDebounceMsDefault: [500, 60000, msg('Speicherverzögerung in Millisekunden')],
} as const;
const flags = ['requireAtomicCommitByDefault', 'autosaveEnabledByDefault', 'pushDraftsToProviderByDefault'];
const strings = ['patientRegistryAql', 'patientRegistryPersonTemplateId', 'scriptAiBaseUrl', 'scriptAiModel',
  'patientCockpitFormParentId', 'activeEhrbaseConnectionId', 'localUsername'];
const editable = new Set([...Object.keys(ranges), ...flags, ...strings, 'userAuthMode', 'sessionReuseDefault', 'ehrbaseConnections', 'hub', 'pluginHub', 'language']);

export function validSettingsUrl(value: string, catalogue = false) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (!catalogue && url.protocol === 'http:')) &&
      !url.username && !url.password && !url.hash && (catalogue || !url.search);
  } catch { return false; }
}

export function validateSettings(input: unknown, current: AppConfig): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return t('Ungültige Einstellungen.');
  const data = input as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (!editable.has(key)) return t('Dieses Feld ist nicht über die Systemeinstellungen änderbar.');
    if (strings.includes(key) && typeof value !== 'string') return t('Ungültiges Textfeld.');
    if (flags.includes(key) && typeof value !== 'boolean') return t('Ungültiger Schalter.');
    if (Object.hasOwn(ranges, key)) {
      const [min, max, label] = ranges[key as keyof typeof ranges];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
        return t('Der Wert für {label} muss zwischen {min} und {max} liegen.', { label: t(label), min, max });
    }
  }
  const patch = input as AppConfig;
  if (patch.userAuthMode !== undefined && !['local','platform'].includes(patch.userAuthMode)) return t('Ungültige Anmeldemethode.');
  if (patch.sessionReuseDefault !== undefined && !['reuse','always-new'].includes(patch.sessionReuseDefault)) return t('Ungültiger Sitzungsmodus.');
  if (patch.language !== undefined && !availableLanguages().some(({ code }) => code === patch.language)) return t('Diese Sprache gibt es hier nicht.');
  if (patch.scriptAiBaseUrl && !validSettingsUrl(patch.scriptAiBaseUrl)) return t('Ungültige KI-Basis-URL.');
  if (patch.pluginHub === null) return t('Ungültige Einstellungen.');
  for (const hub of [patch.hub, patch.pluginHub]) {
    if (hub == null) continue;
    const { sources, submissionRepository } = hub;
    if (Object.keys(hub).some(key => !['sources','submissionRepository'].includes(key)) ||
        typeof submissionRepository !== 'string' || (submissionRepository && !/^[\w-]+\/[\w-][\w.-]*$/.test(submissionRepository)))
      return t('Bitte das GitHub-Ziel als Organisation/Repository angeben.');
    if (!Array.isArray(sources) || sources.some(source => !source || Object.keys(source).some(key => !['name','url'].includes(key)) ||
        typeof source.name !== 'string' || !source.name.trim() || typeof source.url !== 'string' ||
        !(validSettingsUrl(source.url, true) || /^\/(?![\/\\])[^\\\s]+$/.test(source.url))) ||
        new Set(sources.map(source => source.url)).size !== sources.length)
      return t('Jede Hub-Quelle benötigt einen Namen und eine eindeutige HTTPS-Adresse oder einen lokalen Pfad.');
  }
  if (patch.ehrbaseConnections !== undefined || patch.activeEhrbaseConnectionId !== undefined || patch.userAuthMode !== undefined) {
    const managed = (id: string) => id === 'debug-ehrbase' || id === 'test-ehrbase';
    const connections = patch.ehrbaseConnections ?? current.ehrbaseConnections?.filter(c => !managed(c.id));
    if (patch.ehrbaseConnections === null || !Array.isArray(connections) || !connections.length || connections.length > 2)
      return t('Bitte ein oder zwei Systeme konfigurieren.');
    const ids = new Set<string>();
    for (const c of connections) {
      if (!c || typeof c.id !== 'string' || !c.id.trim() || c.id !== c.id.trim() || ids.has(c.id) ||
          managed(c.id) || typeof c.name !== 'string' || !c.name.trim() ||
          typeof c.url !== 'string' || !validSettingsUrl(c.url) || typeof c.authPlugin !== 'string' || !c.authPlugin)
        return t('Verbindungen benötigen eindeutige IDs, Namen, gültige URLs und eine Anmeldemethode.');
      const provider = findConnectionAuthProvider(c.authPlugin);
      if (!provider) return new ConnectionAuthUnavailableError(c.authPlugin, c.name).message;
      const fields = provider.fields || [];
      const urlFields = [...new Set([...fields.filter(f => f.type === 'url').map(f => f.key), 'fhirBaseUrl', 'fhirPatientProfile'])];
      ids.add(c.id);
      if (Object.entries(c).some(([key,value]) => key !== 'fhirPatientMapping' && value !== undefined && typeof value !== 'string'))
        return t('Ungültiger Verbindungswert.');
      const invalidUrl = fields.find(f => urlFields.includes(f.key) && (c as any)[f.key] && !validSettingsUrl((c as any)[f.key]));
      if (invalidUrl || ['fhirBaseUrl','fhirPatientProfile'].some(key => (c as any)[key] && !validSettingsUrl((c as any)[key])))
        return t('Bitte die Adresse „{label}“ prüfen.', { label: invalidUrl?.label || 'FHIR' });
      if (c.systemPurpose && !SYSTEM_PURPOSES.includes(c.systemPurpose)) return t('Ungültige Art des Systems.');
      if (c.fhirPatientMapping !== undefined && (!c.fhirPatientMapping || typeof c.fhirPatientMapping !== 'object' ||
          Array.isArray(c.fhirPatientMapping) || Object.values(c.fhirPatientMapping).some(value => typeof value !== 'string')))
        return t('Ungültige FHIR-Feldzuordnung.');
      const missing = fields.filter(f => f.required && !String((c as any)[f.key] ?? '').trim()).map(f => f.label);
      if (missing.length) return t('Für „{displayName}“ fehlt: {missing}.', { displayName: t(provider.displayName), missing: missing.join(', ') });
      const previous = current.ehrbaseConnections?.find(item => item.id === c.id);
      const targetChanged = !previous || c.url !== previous.url || urlFields.some(key => ((c as any)[key] || '') !== ((previous as any)[key] || ''));
      if (c.password === '***' && (!previous?.password || targetChanged))
        return t('Bei geändertem Verbindungsziel das Passwort neu eingeben.');
      const secret = fields.find(f => f.type === 'secret' && (c as any)[f.key] === '***' && (!(previous as any)?.[f.key] || targetChanged));
      if (secret) return t('Bei geändertem Verbindungsziel „{label}“ neu eingeben.', { label: secret.label });
    }
    const forced = current.ehrbaseConnections?.find(c => managed(c.id) && c.id === current.activeEhrbaseConnectionId);
    if (forced && patch.activeEhrbaseConnectionId !== undefined) return t('Das aktive System ist durch die Umgebung vorgegeben.');
    const active = forced ?? connections.find(c => c.id === (patch.activeEhrbaseConnectionId ?? current.activeEhrbaseConnectionId));
    if (!active) return t('Bitte ein aktives System auswählen.');
    if ((!forced || patch.userAuthMode !== undefined) && (patch.userAuthMode ?? current.userAuthMode) === 'platform'
        && typeof findConnectionAuthProvider(active.authPlugin)?.authenticateLogin !== 'function')
      return t('Die Anmeldung über die Plattform braucht eine aktive Verbindung, deren Anmeldeart das anbietet. Sie kommt aus einem Plugin.');
  }
}
