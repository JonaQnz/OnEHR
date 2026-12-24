import type { AppConfig } from './configService';

const ranges = {
  sessionLifetimeMinutes: [5, 10080, 'Sitzungsdauer in Minuten'],
  patientSyncIntervalSeconds: [10, 86400, 'Synchronisierungsintervall in Sekunden'],
  autosaveDebounceMsDefault: [500, 60000, 'Speicherverzögerung in Millisekunden'],
} as const;
const flags = ['requireAtomicCommitByDefault', 'autosaveEnabledByDefault', 'pushDraftsToProviderByDefault'];
const strings = ['patientRegistryAql', 'patientRegistryPersonTemplateId', 'scriptAiBaseUrl', 'scriptAiModel',
  'patientCockpitFormParentId', 'activeEhrbaseConnectionId', 'localUsername', 'mappingServiceApi'];
const editable = new Set([...Object.keys(ranges), ...flags, ...strings, 'userAuthMode', 'sessionReuseDefault', 'ehrbaseConnections', 'hub', 'pluginHub']);

export function validSettingsUrl(value: string, catalogue = false) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (!catalogue && url.protocol === 'http:')) &&
      !url.username && !url.password && !url.hash && (catalogue || !url.search);
  } catch { return false; }
}

export function validateSettings(input: unknown, current: AppConfig): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Ungültige Einstellungen.';
  const data = input as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (!editable.has(key)) return 'Dieses Feld ist nicht über die Systemeinstellungen änderbar.';
    if (strings.includes(key) && typeof value !== 'string') return 'Ungültiges Textfeld.';
    if (flags.includes(key) && typeof value !== 'boolean') return 'Ungültiger Schalter.';
    if (Object.hasOwn(ranges, key)) {
      const [min, max, label] = ranges[key as keyof typeof ranges];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
        return `Der Wert für ${label} muss zwischen ${min} und ${max} liegen.`;
    }
  }
  const patch = input as AppConfig;
  if (patch.userAuthMode !== undefined && !['local','hip'].includes(patch.userAuthMode)) return 'Ungültige Anmeldemethode.';
  if (patch.sessionReuseDefault !== undefined && !['reuse','always-new'].includes(patch.sessionReuseDefault)) return 'Ungültiger Sitzungsmodus.';
  if (patch.scriptAiBaseUrl && !validSettingsUrl(patch.scriptAiBaseUrl)) return 'Ungültige KI-Basis-URL.';
  if (patch.pluginHub === null) return 'Ungültige Einstellungen.';
  for (const hub of [patch.hub, patch.pluginHub]) {
    if (hub == null) continue;
    const { sources, submissionRepository } = hub;
    if (Object.keys(hub).some(key => !['sources','submissionRepository'].includes(key)) ||
        typeof submissionRepository !== 'string' || (submissionRepository && !/^[\w-]+\/[\w-][\w.-]*$/.test(submissionRepository)))
      return 'Bitte das GitHub-Ziel als Organisation/Repository angeben.';
    if (!Array.isArray(sources) || sources.some(source => !source || Object.keys(source).some(key => !['name','url'].includes(key)) ||
        typeof source.name !== 'string' || !source.name.trim() || typeof source.url !== 'string' ||
        !(validSettingsUrl(source.url, true) || /^\/(?![\/\\])[^\\\s]+$/.test(source.url))) ||
        new Set(sources.map(source => source.url)).size !== sources.length)
      return 'Jede Hub-Quelle benötigt einen Namen und eine eindeutige HTTPS-Adresse oder einen lokalen Pfad.';
  }
  if (patch.ehrbaseConnections !== undefined || patch.activeEhrbaseConnectionId !== undefined || patch.userAuthMode !== undefined) {
    const managed = (id: string) => id === 'debug-ehrbase' || id === 'test-ehrbase';
    const connections = patch.ehrbaseConnections ?? current.ehrbaseConnections?.filter(c => !managed(c.id));
    if (patch.ehrbaseConnections === null || !Array.isArray(connections) || !connections.length || connections.length > 2)
      return 'Bitte ein oder zwei Systeme konfigurieren.';
    const ids = new Set<string>();
    for (const c of connections) {
      if (!c || typeof c.id !== 'string' || !c.id.trim() || c.id !== c.id.trim() || ids.has(c.id) ||
          managed(c.id) || typeof c.name !== 'string' || !c.name.trim() ||
          typeof c.url !== 'string' || !validSettingsUrl(c.url) || !['none','basic','hip-keycloak'].includes(c.authPlugin))
        return 'Verbindungen benötigen eindeutige IDs, Namen, gültige URLs und eine Anmeldemethode.';
      ids.add(c.id);
      if (Object.entries(c).some(([key,value]) => key !== 'fhirPatientMapping' && value !== undefined && typeof value !== 'string'))
        return 'Ungültiger Verbindungswert.';
      if ([c.keycloakBaseUrl,c.fhirBaseUrl,c.fhirPatientProfile].some(url => url && !validSettingsUrl(url)))
        return 'Bitte HIP- und FHIR-Adressen prüfen.';
      if (c.fhirPatientMapping !== undefined && (!c.fhirPatientMapping || typeof c.fhirPatientMapping !== 'object' ||
          Array.isArray(c.fhirPatientMapping) || Object.values(c.fhirPatientMapping).some(value => typeof value !== 'string')))
        return 'Ungültige FHIR-Feldzuordnung.';
      if (c.authPlugin === 'hip-keycloak' && (!c.keycloakBaseUrl || !c.keycloakRealm?.trim() || !c.keycloakClientId?.trim()))
        return 'Für HIP werden Keycloak-URL, Realm und Client-ID benötigt.';
      const previous = current.ehrbaseConnections?.find(item => item.id === c.id);
      if (c.password === '***' && (!previous?.password || c.url !== previous.url || c.keycloakBaseUrl !== previous.keycloakBaseUrl))
        return 'Bei geändertem Verbindungsziel das Passwort neu eingeben.';
    }
    const forced = current.ehrbaseConnections?.find(c => managed(c.id) && c.id === current.activeEhrbaseConnectionId);
    if (forced && patch.activeEhrbaseConnectionId !== undefined) return 'Das aktive System ist durch die Umgebung vorgegeben.';
    const active = forced ?? connections.find(c => c.id === (patch.activeEhrbaseConnectionId ?? current.activeEhrbaseConnectionId));
    if (!active) return 'Bitte ein aktives System auswählen.';
    if ((!forced || patch.userAuthMode !== undefined) && (patch.userAuthMode ?? current.userAuthMode) === 'hip' && active.authPlugin !== 'hip-keycloak')
      return 'Die HIP-Anmeldung erfordert eine aktive HIP-Verbindung.';
  }
}
