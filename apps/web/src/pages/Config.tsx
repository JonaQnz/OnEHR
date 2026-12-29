import { useEffect, useRef, useState } from 'react';
import { Activity, Brain, Cable, FileStack, Plug, Save, Shield, Store, Tags, Users } from 'lucide-react';
import { FollowUpSteps } from '../components/FollowUpSteps';
import PluginSettingsHost from '../components/PluginSettingsHost';
import { useDraftGuard } from '../hooks/useDraftGuard';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { fileHubConfig, type HubConfig } from '../integration/hub';
import { Connections, HubSettings, TerminologySearch, injected, type AuthMethod, type Connection } from './settings/SettingsTools';
import './settings/settings.css';

const sections = {
  overview: ['Übersicht', Activity], connections: ['Verbindungen', Cable], patients: ['Patienten', Users],
  forms: ['Formulare', FileStack], terminology: ['Terminologien', Tags], hub: ['Formular-Hub', Store],
  security: ['Sicherheit', Shield], ai: ['KI & Scripting', Brain], plugins: ['Plugins', Plug], pluginHub: ['Plugin-Hub', Store],
} as const;
type Section = keyof typeof sections;
type Settings = {
  ehrbaseConnections: Connection[]; activeEhrbaseConnectionId: string; userAuthMode: string; connectionAuthMethods?: AuthMethod[];
  sessionLifetimeMinutes: number; sessionCookieSecure?: boolean; patientRegistryPersonTemplateId: string;
  patientRegistryAql: string; patientCockpitFormParentId: string; patientSyncIntervalSeconds: number;
  autosaveDebounceMsDefault: number; autosaveEnabledByDefault: boolean; pushDraftsToProviderByDefault: boolean;
  sessionReuseDefault: string; requireAtomicCommitByDefault: boolean; scriptAiBaseUrl: string;
  scriptAiApiKey: string; scriptAiModel: string; hub: HubConfig | null; pluginHub: HubConfig;
};
type Summary = { id: string; parent_id?: string; name: string; kind: string; version: string };
type Result = { state: 'ok' | 'warning' | 'error' | 'pending'; message: string };
const probes = { ehrbase: 'EHRbase', fhir: 'FHIR-Patientenanlage', terminology: 'HAPI-Terminologie', ai: 'KI-Modell', mapping: 'FHIR-Mappings' };
type Service = keyof typeof probes;
const api = API_BASE_URL + '/config';

export default function Config() {
  useDocumentTitle('Einstellungen');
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
    }).catch(() => { if (!controller.signal.aborted) setError('Einstellungen konnten nicht geladen werden.'); });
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
    report({ state: 'pending', message: 'Prüfung läuft …' });
    try {
      const response = await fetch(api + '/check/' + service, { method: 'POST', credentials: 'include', signal: AbortSignal.timeout(22000) });
      if (!response.ok) throw Error();
      report(await response.json());
    } catch { report({ state: 'error', message: 'Prüfung nicht verfügbar' }); }
  }
  async function save() {
    if (!draft || !dirty || busy) return;
    const invalid = form.current?.querySelector<HTMLInputElement>('input:invalid, select:invalid, textarea:invalid');
    if (invalid) {
      select(invalid.closest<HTMLElement>('[data-section]')!.dataset.section as Section);
      requestAnimationFrame(() => invalid.reportValidity());
      throw Error('Bitte die markierte Eingabe prüfen.');
    }
    const patch = Object.fromEntries(changed.map(key => [key, draft[key]]));
    if (patch.ehrbaseConnections) patch.ehrbaseConnections = draft.ehrbaseConnections.filter(c => !injected(c));
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch(api, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      const result = await response.json();
      if (!response.ok || !result.config) throw Error(result.error || 'Einstellungen konnten nicht gespeichert werden.');
      setSaved(result.config); setDraft(result.config); resetChecks(); setMessage('Systemeinstellungen gespeichert.');
    } finally { setBusy(false); }
  }
  useDraftGuard(dirty, busy, save);
  if (!draft || !saved) return <p role={error ? 'alert' : 'status'}>{error || 'Einstellungen werden geladen …'}</p>;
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
    <div><strong>{probes[key]}</strong><span role="status" data-state={checks[key]?.state}>{checks[key]?.message || 'Noch nicht geprüft'}</span></div>
    <button type="button" className="btn btn-secondary" disabled={checks[key]?.state === 'pending'} onClick={() => void check(key)}>Prüfen</button>
  </div>;
  const listsMappings = saved.connectionAuthMethods?.find(m => m.id === active?.authPlugin)?.fields.some(field => field.key === 'mappingBaseUrl');
  const hub = saved.hub ?? defaults;
  return <div className="cfg">
    <header className="cfg-line"><div><h1>Einstellungen</h1><p>Systemverwaltung · {active?.name || 'Kein aktives System'}</p></div>
      <div className="cfg-actions">
        {dirty && <button className="btn btn-secondary" disabled={busy} onClick={() => { setDraft(saved); setMessage(''); setError(''); }}>Verwerfen</button>}
        <button form="system-settings" type="submit" className="btn btn-primary" disabled={busy || !dirty}><Save size={16}/>{busy ? 'Speichert …' : 'System speichern'}</button>
      </div>
    </header>
    <div className="cfg-layout">
      <nav aria-label="Einstellungsbereiche">{(Object.keys(sections) as Section[]).map(key => {
        const [label, Icon] = sections[key];
        return <button key={key} type="button" aria-current={section === key ? 'page' : undefined} onClick={() => select(key)}><Icon size={17}/>{label}</button>;
      })}</nav>
      <div className="cfg-content">
        {error ? <p className="cfg-note" role="alert">{error}</p> : (dirty || message) && <p className="cfg-note" role="status">{dirty ? 'Ungespeicherte Systemeinstellungen' : message}</p>}
        <div className="card cfg-card">
          <h2>{sections[section][0]}</h2>
          {section === 'overview' && <>
            <p>Die Prüfungen verwenden den gespeicherten Stand und übertragen keine Formulardaten.</p>
            {(Object.keys(probes) as Service[]).filter(key => key !== 'mapping' || listsMappings).map(probe)}
            <div className="cfg-probe"><div><strong>Anmeldung</strong><span>{saved.userAuthMode === 'platform' ? 'Anmeldung über die Plattform' : saved.userAuthMode === 'local' ? 'Lokale Konten' : 'Entwicklungsmodus'}</span></div></div>
            <div className="cfg-probe"><div><strong>Formular-Hub</strong><span>{hub ? `Lokal · ${hub.sources.length} ${hub.sources.length === 1 ? 'externe Quelle' : 'externe Quellen'}` : 'Dateivorgaben nicht verfügbar'}</span></div></div>
          </>}
          <form id="system-settings" hidden={!['connections','patients','forms','security','ai','hub','pluginHub'].includes(section)} noValidate ref={form} onSubmit={event => {
            event.preventDefault(); void save().catch(reason => setError(reason instanceof TypeError ? 'Server nicht erreichbar.' : reason.message));
          }}>
            <fieldset disabled={busy} className="cfg-fields">
              <div data-section="connections" hidden={section !== 'connections'}>
                <Connections connections={config.ehrbaseConnections} saved={saved.ehrbaseConnections} activeId={config.activeEhrbaseConnectionId} methods={saved.connectionAuthMethods} update={fn => {
                  setDraft(old => {
                    if (!old) return old;
                    const [ehrbaseConnections, activeEhrbaseConnectionId] = fn(old.ehrbaseConnections, old.activeEhrbaseConnectionId);
                    return { ...old, ehrbaseConnections, activeEhrbaseConnectionId };
                  });
                  setMessage(''); setError('');
                }}/>
              </div>
              <div data-section="patients" hidden={section !== 'patients'}>
                <label>Patienten-Cockpit<select className="form-input" value={config.patientCockpitFormParentId || ''} onChange={e => change('patientCockpitFormParentId', e.target.value)}>
                  <option value="">Automatisch nach „Klinisches Cockpit“ suchen</option>
                  {config.patientCockpitFormParentId && !cockpits.some(row => (row.parent_id || row.id) === config.patientCockpitFormParentId) &&
                    <option value={config.patientCockpitFormParentId}>Bisherige Auswahl · {config.patientCockpitFormParentId}</option>}
                  {cockpits.map(row => <option key={row.id} value={row.parent_id || row.id}>{row.name} · {row.version}</option>)}
                </select></label>
                {formError && <p role="alert">Veröffentlichte Formulare konnten nicht geladen werden.</p>}
                <h3>KIS-Synchronisierung</h3>
                {number('patientSyncIntervalSeconds', 'Mindestabstand beim Öffnen der Patientenliste (Sekunden)', 10, 86400)}
                <label>Person-Template-ID<input className="form-input" value={config.patientRegistryPersonTemplateId || ''} onChange={e => change('patientRegistryPersonTemplateId', e.target.value)}/></label>
                <label>Patienten-AQL<textarea rows={7} className="form-input" value={config.patientRegistryAql || ''} onChange={e => change('patientRegistryAql', e.target.value)}/></label>
                <p>Die Abfrage benötigt den Alias <code>ehrId</code>. Der Parameter <code>:personTemplateId</code> verwendet das gewählte Template.</p>
              </div>
              <div data-section="forms" hidden={section !== 'forms'}>
                <p>Diese Vorgaben gelten, wenn das jeweilige Formular keine eigene Einstellung hat.</p>
                <label>Bearbeitung fortsetzen<select className="form-input" value={config.sessionReuseDefault || 'reuse'} onChange={e => change('sessionReuseDefault', e.target.value)}>
                  <option value="reuse">Offene Sitzung fortsetzen</option><option value="always-new">Immer neu starten</option>
                </select></label>
                {flag('autosaveEnabledByDefault', 'Entwürfe automatisch speichern')}
                {number('autosaveDebounceMsDefault', 'Verzögerung nach der letzten Eingabe (ms)', 500, 60000)}
                {flag('pushDraftsToProviderByDefault', 'Entwürfe auch an den Datenanbieter senden')}
                <p>Wenn deaktiviert, bleiben Entwürfe bis zur finalen Übermittlung lokal.</p>
                {flag('requireAtomicCommitByDefault', 'Alle Änderungen gemeinsam als eine openEHR Contribution speichern')}
                <p>Wenn deaktiviert, sind bei fehlender Unterstützung auch aufeinanderfolgende Einzelübermittlungen möglich. Dabei können einzelne Einträge fehlschlagen.</p>
              </div>
              <div data-section="security" hidden={section !== 'security'}>
                <label>Anmeldemethode<select className="form-input" value={config.userAuthMode} onChange={e => change('userAuthMode', e.target.value)}>
                  <option value="local">Lokale Benutzerkonten</option>
                  {(saved.userAuthMode === 'platform' || saved.connectionAuthMethods?.some(m => m.login)) && <option value="platform">Anmeldung über die Plattform</option>}
                  {saved.userAuthMode === 'disabled-development-only' && <option disabled value={saved.userAuthMode}>Entwicklungsmodus</option>}
                </select></label>
                {number('sessionLifetimeMinutes', 'Abmelden ohne Aktivität nach (Minuten)', 5, 10080)}
                <p>5 Minuten bis 7 Tage. Wer arbeitet, bleibt angemeldet, längstens aber 12 Stunden oder so lange wie hier eingestellt. Danach fragt onEHR erneut nach dem Passwort; die Eingaben bleiben dabei erhalten.</p>
                <div className="cfg-note">Sitzungs-Cookie nur über HTTPS: {config.sessionCookieSecure === undefined ? 'automatisch, sobald onEHR über HTTPS geöffnet wird' : config.sessionCookieSecure ? 'immer' : 'ausgeschaltet'} · über die Umgebung verwaltet</div>
              </div>
              <div data-section="hub" hidden={section !== 'hub'}>
                <HubSettings value={config.hub} defaults={defaults} change={value => change('hub', value)}/>
              </div>
              <div data-section="pluginHub" hidden={section !== 'pluginHub'}>
                {section === 'pluginHub' && <HubSettings plugins value={config.pluginHub} change={value => value && change('pluginHub', value)}/>}
              </div>
              <div data-section="ai" hidden={section !== 'ai'}>
                <label>KI-Basis-URL<input type="url" className="form-input" value={config.scriptAiBaseUrl || ''} onChange={e => change('scriptAiBaseUrl', e.target.value)}/></label>
                <label>Modell<input className="form-input" value={config.scriptAiModel || ''} onChange={e => change('scriptAiModel', e.target.value)}/></label>
                <p>API-Schlüssel {config.scriptAiApiKey ? 'hinterlegt' : 'nicht hinterlegt'} · über die Umgebung verwaltet</p>
                <p>Die Modellprüfung in der Übersicht ruft die Modellliste ab und erzeugt keinen Text.</p>
              </div>
            </fieldset>
          </form>
          <div hidden={section !== 'terminology' && section !== 'plugins'}>
            <PluginSettingsHost section={section === 'terminology' ? 'terminology' : 'plugins'} onSaved={resetChecks}/>
          </div>
          {section === 'terminology' && <><TerminologySearch/><a href="/terminology">Terminologien verwalten</a></>}
          {section === 'forms' && <FollowUpSteps open/>}
        </div>
      </div>
    </div>
  </div>;
}
