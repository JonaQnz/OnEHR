import { t } from 'core';
import { useEffect, useRef, useState } from 'react';
import { Activity, Brain, Cable, FileStack, Languages, Plug, Save, Shield, Store, Tags, Users } from 'lucide-react';
import { FollowUpSteps } from '../components/FollowUpSteps';
import PluginSettingsHost from '../components/PluginSettingsHost';
import { useDraftGuard } from '../hooks/useDraftGuard';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { languageHasChanged, offeredLanguages, reloadPage } from '../integration/language';
import { fileHubConfig, type HubConfig } from '../integration/hub';
import FormIndex from './settings/FormIndex';
import { Connections, HubSettings, TerminologySearch, injected, type AuthMethod, type Connection } from './settings/SettingsTools';
import './settings/settings.css';

const sections = {
  overview: [t('Übersicht'), Activity], language: [t('Sprache'), Languages], connections: [t('Verbindungen'), Cable], patients: [t('Patienten'), Users],
  forms: [t('Formulare'), FileStack], terminology: [t('Terminologien'), Tags], hub: [t('Formular-Hub'), Store],
  security: [t('Sicherheit'), Shield], ai: [t('KI & Scripting'), Brain], plugins: ['Plugins', Plug], pluginHub: [t('Plugin-Hub'), Store],
} as const;
type Section = keyof typeof sections;
type Settings = {
  ehrbaseConnections: Connection[]; activeEhrbaseConnectionId: string; userAuthMode: string; connectionAuthMethods?: AuthMethod[];
  sessionLifetimeMinutes: number; sessionCookieSecure?: boolean; patientRegistryPersonTemplateId: string;
  patientRegistryAql: string; patientCockpitFormParentId: string; patientSyncIntervalSeconds: number;
  autosaveDebounceMsDefault: number; autosaveEnabledByDefault: boolean; pushDraftsToProviderByDefault: boolean;
  sessionReuseDefault: string; requireAtomicCommitByDefault: boolean; scriptAiBaseUrl: string;
  scriptAiApiKey: string; scriptAiModel: string; hub: HubConfig | null; pluginHub: HubConfig; language: string;
};
type Summary = { id: string; parent_id?: string; name: string; kind: string; version: string };
type Result = { state: 'ok' | 'warning' | 'error' | 'pending'; message: string };
const probes = { ehrbase: 'EHRbase', template: t('Template für ausgefüllte Formulare'), fhir: t('FHIR-Patientenanlage'), terminology: t('HAPI-Terminologie'), ai: t('KI-Modell'), mapping: t('FHIR-Mappings') };
type Service = keyof typeof probes;
const api = API_BASE_URL + '/config';

export default function Config() {
  useDocumentTitle(t('Einstellungen'));
  const [section, select] = useState<Section>('overview');
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Settings>();
  const [cockpits, setCockpits] = useState<Summary[]>([]);
  const [formError, setFormError] = useState(false);
  const [defaults, setDefaults] = useState<HubConfig>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [checks, setChecks] = useState<Partial<Record<Service, Result>>>({});
  const form = useRef<HTMLFormElement>(null);
  const generation = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { credentials: 'include' as const, signal: controller.signal };
    fetch(api, options).then(async response => {
      if (!response.ok) throw Error();
      const config = await response.json();
      if (!Array.isArray(config.ehrbaseConnections)) throw Error();
      if (!controller.signal.aborted) { setSaved(config); setDraft(config); }
    }).catch(() => { if (!controller.signal.aborted) setError(t('Einstellungen konnten nicht geladen werden.')); });
    fetch(API_BASE_URL + '/forms?status=published&summary=true', options).then(async response => {
      if (!response.ok) throw Error();
      const data: Summary[] = await response.json();
      if (!controller.signal.aborted) setCockpits(data.filter(row => row.kind === 'composition'));
    }).catch(() => { if (!controller.signal.aborted) setFormError(true); });
    fileHubConfig().then(data => { if (!controller.signal.aborted) setDefaults(data); }).catch(() => undefined);
    return () => controller.abort();
  }, []);

  const changed = draft && saved ? (Object.keys(draft) as (keyof Settings)[]).filter(key =>
    JSON.stringify(draft[key]) !== JSON.stringify(saved[key])) : [];
  const dirty = changed.length > 0;
  function resetChecks() { generation.current++; setChecks({}); }
  async function check(service: Service) {
    const current = generation.current;
    const report = (result: Result) => {
      if (current === generation.current) setChecks(previous => ({ ...previous, [service]: result }));
    };
    report({ state: 'pending', message: t('Prüfung läuft …') });
    try {
      const response = await fetch(api + '/check/' + service, { method: 'POST', credentials: 'include', signal: AbortSignal.timeout(22000) });
      if (!response.ok) throw Error();
      report(await response.json());
    } catch { report({ state: 'error', message: t('Prüfung nicht verfügbar') }); }
  }
  async function save() {
    if (!draft || !dirty || busy) return;
    const invalid = form.current?.querySelector<HTMLInputElement>('input:invalid, select:invalid, textarea:invalid');
    if (invalid) {
      select(invalid.closest<HTMLElement>('[data-section]')!.dataset.section as Section);
      requestAnimationFrame(() => invalid.reportValidity());
      throw Error(t('Bitte die markierte Eingabe prüfen.'));
    }
    const patch = Object.fromEntries(changed.map(key => [key, draft[key]]));
    if (patch.ehrbaseConnections) patch.ehrbaseConnections = draft.ehrbaseConnections.filter(c => !injected(c));
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch(api, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      const result = await response.json();
      if (!response.ok || !result.config) throw Error(result.error || t('Einstellungen konnten nicht gespeichert werden.'));
      setSaved(result.config); setDraft(result.config); resetChecks(); setMessage(t('Systemeinstellungen gespeichert.'));
      if (patch.ehrbaseConnections || patch.activeEhrbaseConnectionId) void check('template');
      if (result.config.language !== saved?.language && await languageHasChanged()) reloadPage();
    } finally { setBusy(false); }
  }
  useDraftGuard(dirty, busy, save);
  if (!draft || !saved) return <p role={error ? 'alert' : 'status'}>{error || t('Einstellungen werden geladen …')}</p>;
  const config = draft;
  const change = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setDraft(old => old && { ...old, [key]: value }); setError(''); setMessage('');
  };
  const number = (key: 'sessionLifetimeMinutes' | 'patientSyncIntervalSeconds' | 'autosaveDebounceMsDefault', label: string, min: number, max: number) =>
    <label>{label}<input type="number" className="form-input" required min={min} max={max} value={Number.isFinite(config[key]) ? config[key] : ''}
      onChange={event => change(key, event.target.value === '' ? NaN : Number(event.target.value))}/></label>;
  const flag = (key: 'autosaveEnabledByDefault' | 'pushDraftsToProviderByDefault' | 'requireAtomicCommitByDefault', label: string) =>
    <label className="cfg-check"><input type="checkbox" checked={config[key] ?? true} onChange={e => change(key, e.target.checked)}/>{label}</label>;
  const active = saved.ehrbaseConnections.find(c => c.id === saved.activeEhrbaseConnectionId);
  const probe = (key: Service) => <div key={key} className="cfg-probe">
    <div><strong>{probes[key]}</strong><span role="status" data-state={checks[key]?.state}>{checks[key]?.message || t('Noch nicht geprüft')}</span>
      {key === 'template' && checks[key]?.state === 'error' && <a href={api + '/form-instance-template'} download>{t('Template herunterladen (OPT)')}</a>}</div>
    <button type="button" className="btn btn-secondary" disabled={checks[key]?.state === 'pending'} onClick={() => void check(key)}>{t('Prüfen')}</button>
  </div>;
  const listsMappings = saved.connectionAuthMethods?.find(m => m.id === active?.authPlugin)?.fields.some(field => field.key === 'mappingBaseUrl');
  const hub = saved.hub ?? defaults;
  return <div className="cfg">
    <header className="cfg-line"><div><h1>{t('Einstellungen')}</h1><p>{t('Systemverwaltung ·')} {active?.name || t('Kein aktives System')}</p></div>
      <div className="cfg-actions">
        {dirty && <button className="btn btn-secondary" disabled={busy} onClick={() => { setDraft(saved); setMessage(''); setError(''); }}>{t('Verwerfen')}</button>}
        <button form="system-settings" type="submit" className="btn btn-primary" disabled={busy || !dirty}><Save size={16}/>{busy ? t('Speichert …') : t('System speichern')}</button>
      </div>
    </header>
    <div className="cfg-layout">
      <nav aria-label={t('Einstellungsbereiche')}>{(Object.keys(sections) as Section[]).map(key => {
        const [label, Icon] = sections[key];
        return <button key={key} type="button" aria-current={section === key ? 'page' : undefined} onClick={() => select(key)}><Icon size={17}/>{label}</button>;
      })}</nav>
      <div className="cfg-content">
        {error ? <p className="cfg-note" role="alert">{error}</p> : (dirty || message) && <p className="cfg-note" role="status">{dirty ? t('Ungespeicherte Systemeinstellungen') : message}</p>}
        <div className="card cfg-card">
          <h2>{sections[section][0]}</h2>
          {section === 'overview' && <>
            <p>{t('Die Prüfungen verwenden den gespeicherten Stand und übertragen keine Formulardaten.')}</p>
            {(Object.keys(probes) as Service[]).filter(key => key !== 'mapping' || listsMappings).map(probe)}
            <div className="cfg-probe"><div><strong>{t('Anmeldung')}</strong><span>{saved.userAuthMode === 'platform' ? t('Anmeldung über die Plattform') : saved.userAuthMode === 'local' ? t('Lokale Konten') : t('Entwicklungsmodus')}</span></div></div>
            <div className="cfg-probe"><div><strong>{t('Formular-Hub')}</strong><span>{hub ? t('Lokal · {count} {value}', { count: hub.sources.length, value: hub.sources.length === 1 ? t('externe Quelle') : t('externe Quellen') }) : t('Dateivorgaben nicht verfügbar')}</span></div></div>
          </>}
          <form id="system-settings" hidden={!['language','connections','patients','forms','security','ai','hub','pluginHub'].includes(section)} noValidate ref={form} onSubmit={event => {
            event.preventDefault(); void save().catch(reason => setError(reason instanceof TypeError ? t('Server nicht erreichbar.') : reason.message));
          }}>
            <fieldset disabled={busy} className="cfg-fields">
              <div data-section="language" hidden={section !== 'language'}>
                <label>{t('Sprache der Oberfläche')}<select className="form-input" value={config.language} onChange={e => change('language', e.target.value)}>
                  {offeredLanguages().map(({ code, name }) => <option key={code} value={code} lang={code}>{name}</option>)}
                </select></label>
                <p>{t('Gilt für alle, die links unten oder bei der Anmeldung keine andere Sprache gewählt haben, auch für E-Mails und Patientenlinks.')}</p>
                <p>{t('Eigene Texte und weitere Sprachen: eine Datei je Sprache im Datenverzeichnis, z. B.')} <code>locales/fr.json</code>. {t('Sie enthält zu jedem deutschen Text die Übersetzung und wirkt, sobald die Seite neu geladen wird.')}</p>
              </div>
              <div data-section="connections" hidden={section !== 'connections'}>
                <Connections connections={config.ehrbaseConnections} saved={saved.ehrbaseConnections} activeId={config.activeEhrbaseConnectionId} methods={saved.connectionAuthMethods} update={fn => {
                  setDraft(old => {
                    if (!old) return old;
                    const [ehrbaseConnections, activeEhrbaseConnectionId] = fn(old.ehrbaseConnections, old.activeEhrbaseConnectionId);
                    return { ...old, ehrbaseConnections, activeEhrbaseConnectionId };
                  });
                  setMessage(''); setError('');
                }}/>
                {probe('template')}
                <p>{t('Damit findet onEHR ausgefüllte Formulare in EHRbase wieder. Fehlt das Template im aktiven System, legt onEHR es an. Ein vorhandenes bleibt unverändert.')}</p>
                {section === 'connections' && <FormIndex/>}
                <p>{t('onEHR merkt sich, welche ausgefüllten Formulare in EHRbase liegen, und gleicht das beim Öffnen einer Patientenakte ab. „Neu aufbauen“ liest alle Formulare neu, zum Beispiel nach einem Wechsel des Systems. In EHRbase ändert sich dabei nichts.')}</p>
              </div>
              <div data-section="patients" hidden={section !== 'patients'}>
                <label>{t('Patienten-Cockpit')}<select className="form-input" value={config.patientCockpitFormParentId || ''} onChange={e => change('patientCockpitFormParentId', e.target.value)}>
                  <option value="">{t('Automatisch nach „Klinisches Cockpit“ suchen')}</option>
                  {config.patientCockpitFormParentId && !cockpits.some(row => (row.parent_id || row.id) === config.patientCockpitFormParentId) &&
                    <option value={config.patientCockpitFormParentId}>{t('Bisherige Auswahl ·')} {config.patientCockpitFormParentId}</option>}
                  {cockpits.map(row => <option key={row.id} value={row.parent_id || row.id}>{row.name} · {row.version}</option>)}
                </select></label>
                {formError && <p role="alert">{t('Veröffentlichte Formulare konnten nicht geladen werden.')}</p>}
                <h3>{t('KIS-Synchronisierung')}</h3>
                {number('patientSyncIntervalSeconds', t('Mindestabstand beim Öffnen der Patientenliste (Sekunden)'), 10, 86400)}
                <label>{t('Person-Template-ID')}<input className="form-input" value={config.patientRegistryPersonTemplateId || ''} onChange={e => change('patientRegistryPersonTemplateId', e.target.value)}/></label>
                <label>{t('Patienten-AQL')}<textarea rows={7} className="form-input" value={config.patientRegistryAql || ''} onChange={e => change('patientRegistryAql', e.target.value)}/></label>
                <p>{t('Die Abfrage benötigt den Alias')} <code>ehrId</code>{t('. Der Parameter')} <code>:personTemplateId</code> {t('verwendet das gewählte Template.')}</p>
              </div>
              <div data-section="forms" hidden={section !== 'forms'}>
                <p>{t('Diese Vorgaben gelten, wenn das jeweilige Formular keine eigene Einstellung hat.')}</p>
                <label>{t('Bearbeitung fortsetzen')}<select className="form-input" value={config.sessionReuseDefault || 'reuse'} onChange={e => change('sessionReuseDefault', e.target.value)}>
                  <option value="reuse">{t('Offene Sitzung fortsetzen')}</option><option value="always-new">{t('Immer neu starten')}</option>
                </select></label>
                {flag('autosaveEnabledByDefault', t('Entwürfe automatisch speichern'))}
                {number('autosaveDebounceMsDefault', t('Verzögerung nach der letzten Eingabe (ms)'), 500, 60000)}
                {flag('pushDraftsToProviderByDefault', t('Entwürfe auch an Plugins senden'))}
                <p>{t('Gilt nur für Plugins, die Entwürfe annehmen. EHRbase erhält ein Dokument erst beim endgültigen Speichern.')}</p>
                {flag('requireAtomicCommitByDefault', t('Alle Änderungen gemeinsam als eine openEHR Contribution speichern'))}
                <p>{t('Wenn deaktiviert, sind bei fehlender Unterstützung auch aufeinanderfolgende Einzelübermittlungen möglich. Dabei können einzelne Einträge fehlschlagen.')}</p>
              </div>
              <div data-section="security" hidden={section !== 'security'}>
                <label>{t('Anmeldemethode')}<select className="form-input" value={config.userAuthMode} onChange={e => change('userAuthMode', e.target.value)}>
                  <option value="local">{t('Lokale Benutzerkonten')}</option>
                  {(saved.userAuthMode === 'platform' || saved.connectionAuthMethods?.some(m => m.login)) && <option value="platform">{t('Anmeldung über die Plattform')}</option>}
                  {saved.userAuthMode === 'disabled-development-only' && <option disabled value={saved.userAuthMode}>{t('Entwicklungsmodus')}</option>}
                </select></label>
                {number('sessionLifetimeMinutes', t('Abmelden ohne Aktivität nach (Minuten)'), 5, 10080)}
                <p>{t('5 Minuten bis 7 Tage. Wer arbeitet, bleibt angemeldet, längstens aber 12 Stunden oder so lange wie hier eingestellt. Danach fragt onEHR erneut nach dem Passwort; die Eingaben bleiben dabei erhalten.')}</p>
                <div className="cfg-note">{t('Sitzungs-Cookie nur über HTTPS:')} {config.sessionCookieSecure === undefined ? t('automatisch, sobald onEHR über HTTPS geöffnet wird') : config.sessionCookieSecure ? t('immer') : t('ausgeschaltet')} {t('· über die Umgebung verwaltet')}</div>
              </div>
              <div data-section="hub" hidden={section !== 'hub'}>
                <HubSettings value={config.hub} defaults={defaults} change={value => change('hub', value)}/>
              </div>
              <div data-section="pluginHub" hidden={section !== 'pluginHub'}>
                {section === 'pluginHub' && <HubSettings plugins value={config.pluginHub} change={value => value && change('pluginHub', value)}/>}
              </div>
              <div data-section="ai" hidden={section !== 'ai'}>
                <label>{t('KI-Basis-URL')}<input type="url" className="form-input" value={config.scriptAiBaseUrl || ''} onChange={e => change('scriptAiBaseUrl', e.target.value)}/></label>
                <label>{t('Modell')}<input className="form-input" value={config.scriptAiModel || ''} onChange={e => change('scriptAiModel', e.target.value)}/></label>
                <p>{t('API-Schlüssel')} {config.scriptAiApiKey ? t('hinterlegt') : t('nicht hinterlegt')} {t('· über die Umgebung verwaltet')}</p>
                <p>{t('Die Modellprüfung in der Übersicht ruft die Modellliste ab und erzeugt keinen Text.')}</p>
              </div>
            </fieldset>
          </form>
          <div hidden={section !== 'terminology' && section !== 'plugins'}>
            <PluginSettingsHost section={section === 'terminology' ? 'terminology' : 'plugins'} onSaved={resetChecks}/>
          </div>
          {section === 'terminology' && <><TerminologySearch/><a href="/terminology">{t('Terminologien verwalten')}</a></>}
          {section === 'forms' && <FollowUpSteps open/>}
        </div>
      </div>
    </div>
  </div>;
}
