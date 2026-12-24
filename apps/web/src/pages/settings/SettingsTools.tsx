import { useState } from 'react';
import { Search, Plus, Trash2 } from 'lucide-react';
import { API_BASE_URL } from '../../integration/apiBaseUrl';
import { catalogue, type HubConfig, type HubSource } from '../../integration/hub';
import { pluginCatalogue } from '../../integration/plugins';
import HipFhirPatientSettings, { type HipConnectionDraft } from '../../components/HipFhirPatientSettings';

export interface Connection extends HipConnectionDraft {
  name: string; url: string; authPlugin: 'none' | 'basic' | 'hip-keycloak';
  username?: string; password?: string; keycloakBaseUrl?: string; keycloakRealm?: string;
  keycloakClientId?: string; keycloakGrantType?: string; subjectNamespace?: string; defaultEhrId?: string;
}
export const injected = (c: Connection) => ['debug-ehrbase', 'test-ehrbase'].includes(c.id);
export function Connections({ connections, activeId, update }: {
  connections: Connection[]; activeId: string; update: (fn: (rows: Connection[], active: string) => [Connection[], string]) => void;
}) {
  const count = connections.filter(c => !injected(c)).length;
  const forced = connections.some(c => injected(c) && c.id === activeId);
  return <>
    <p>Bis zu zwei eigene Systeme. Das aktive System gilt für openEHR, AQL und die HIP-Anmeldung.</p>
    {forced && <p className="cfg-note">Die Umgebung gibt das aktive System vor. Zum Wechseln zuerst das Test- oder Debug-Profil deaktivieren.</p>}
    {connections.map(c => {
      const set = (key: string, value: unknown) => update((rows, active) =>
        [rows.map(row => row.id === c.id ? { ...row, [key]: value } : row), active]);
      const field = (key: keyof Connection, label: string, type = 'text', required = false) =>
        <label>{label}<input className="form-input" type={type} required={required} autoComplete={type === 'password' ? 'new-password' : 'off'}
          value={String(c[key] ?? '')} onChange={event => set(key, event.target.value)} /></label>;
      return <section className="cfg-box" key={c.id}>
        <div className="cfg-line">
          <label><input type="radio" name="active" disabled={forced || injected(c)} checked={c.id === activeId}
            onChange={() => update(rows => [rows, c.id])}/> {c.name || 'Neues System'} {c.id === activeId && '· Aktiv'}</label>
          {injected(c) ? <span>Durch Umgebung verwaltet</span> : <button type="button" className="btn btn-secondary" disabled={count <= 1}
            onClick={() => update((rows, active) => {
              const next = rows.filter(row => row.id !== c.id);
              return [next, active === c.id ? next.find(row => !injected(row))!.id : active];
            })}><Trash2 size={15}/> Entfernen</button>}
        </div>
        {!injected(c) && <div className="cfg-grid">
          {field('name', 'Name', 'text', true)}
          <label>Authentifizierung<select className="form-input" value={c.authPlugin} onChange={e => set('authPlugin', e.target.value)}>
            <option value="none">Keine</option><option value="basic">HTTP Basic</option><option value="hip-keycloak">HIP / Keycloak</option>
          </select></label>
          {field('url', 'EHRbase REST-URL', 'url', true)}
          {field('subjectNamespace', 'Patienten-Namensraum')}
          {field('defaultEhrId', 'Standard-EHR-ID für Vorschauen')}
          {c.authPlugin === 'hip-keycloak' && <>
            {field('keycloakBaseUrl', 'Keycloak-Basis-URL', 'url', true)}
            {field('keycloakRealm', 'Realm', 'text', true)}
            {field('keycloakClientId', 'Client-ID', 'text', true)}
            {field('keycloakGrantType', 'Grant-Typ (Standard password)')}
          </>}
          {c.authPlugin !== 'none' && <>{field('username', 'Dienstkonto')}{field('password', 'Passwort', 'password')}</>}
          {c.authPlugin === 'hip-keycloak' && <HipFhirPatientSettings connection={c} onChange={set}/>}
        </div>}
      </section>;
    })}
    <button className="btn btn-secondary" type="button" disabled={count >= 2} onClick={() => update((rows, active) => {
      const id = 'ehrbase-' + Date.now();
      return [[...rows, { id, name: 'Neues System', url: '', authPlugin: 'none', subjectNamespace: 'default' }], active || id];
    })}><Plus size={16}/> System hinzufügen</button>
  </>;
}

export function HubSettings({ value, defaults, change, plugins = false }: {
  value?: HubConfig | null; defaults?: HubConfig; change: (next: HubConfig | null) => void; plugins?: boolean;
}) {
  const effective = value ?? defaults;
  const [results, setResults] = useState<Record<string, string>>({});
  const check = async (source: HubSource) => {
    const report = (message: string) => setResults(previous => ({ ...previous, [source.url]: message }));
    report('Prüfung läuft …');
    try {
      const count = (await (plugins ? pluginCatalogue(source) : catalogue(source))).length;
      report(`${count} ${plugins ? (count === 1 ? 'Plugin' : 'Plugins') : count === 1 ? 'Paket' : 'Pakete'} im Katalog`);
    }
    catch { report('Katalog nicht erreichbar oder ungültig.'); }
  };
  return <>
    {plugins ? <p>Der lokale Plugin-Hub funktioniert ohne weitere Angaben. Externe Kataloge und ein eigenes Repository für Plugins sind optional.</p>
      : <p>Mitgelieferte Beispiele und lokale Einreichungen bleiben verfügbar. Externe Kataloge werden im Browser geladen.</p>}
    {!plugins && <div className="cfg-line"><strong>{value ? 'Eigene Konfiguration' : defaults ? 'Vorgaben aus hub.json' : 'Dateivorgaben nicht verfügbar'}</strong>
      {value ? <button className="btn btn-secondary" type="button" onClick={() => change(null)}>Dateivorgaben verwenden</button>
        : <button type="button" className="btn btn-secondary" onClick={() => change(defaults ?? { sources: [], submissionRepository: '' })}>Eigene Konfiguration</button>}</div>}
    {effective && <>
      {effective.sources.map((source, i) => <div key={i} className="cfg-box">
        <div className="cfg-grid">{(['name', 'url'] as const).map(key => <label key={key}>{key === 'name' ? 'Name' : 'Katalog-URL'}
          <input required className="form-input" disabled={!value} value={source[key]} onChange={e => change({ ...effective,
            sources: effective.sources.map((row, j) => i === j ? { ...row, [key]: e.target.value } : row) })}/></label>)}</div>
        <div className="cfg-line"><button type="button" className="btn btn-secondary" disabled={!source.url} onClick={() => void check(source)}>Katalog prüfen</button>
          <span role="status">{results[source.url]}</span>
          {value && <button className="btn btn-secondary" type="button" onClick={() => change({ ...value, sources: value.sources.filter((_, j) => j !== i) })}>Entfernen</button>}</div>
      </div>)}
      {value && <button type="button" className="btn btn-secondary" onClick={() => change({ ...value, sources: [...value.sources, { name: '', url: '' }] })}>Quelle hinzufügen</button>}
      <label>GitHub-Ziel für Einreichungen<input className="form-input" disabled={!value} placeholder="Organisation/Repository"
        value={effective.submissionRepository || ''} onChange={e => change({ ...effective, submissionRepository: e.target.value })}/></label>
      <p>Leer lassen für lokale Einreichungen. Durch Speichern wird nichts auf GitHub veröffentlicht.</p>
    </>}
  </>;
}

export function TerminologySearch() {
  const [binding, setBinding] = useState('http://hl7.org/fhir/ValueSet/administrative-gender');
  const [term, setTerm] = useState('female');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function search() {
    setBusy(true);
    try {
      const params = new URLSearchParams({ provider: 'hapi-terminology', bindingId: binding.trim(), query: term.trim(), limit: '10' });
      const res = await fetch(API_BASE_URL + '/terminology/search?' + params, { credentials: 'include' });
      if (!res.ok) throw new Error();
      const concepts: { display?: string; code: string }[] = await res.json();
      setMessage(concepts.map(concept => [concept.display, concept.code].filter(Boolean).join(' · ')).join(', ') || 'Keine Treffer.');
    } catch { setMessage('Suche fehlgeschlagen. Berechtigung, ValueSet und Server prüfen.'); }
    finally { setBusy(false); }
  }
  return <section className="cfg-box">
    <h3>Testsuche</h3><p>Die Suche verwendet die gespeicherte HAPI-Verbindung. Bitte keine Patientendaten eingeben.</p>
    <label>ValueSet-URL<input className="form-input" value={binding} onChange={e => { setBinding(e.target.value); setMessage(''); }} disabled={busy}/></label>
    <label>Suchbegriff<input className="form-input" value={term} disabled={busy} onChange={e => { setTerm(e.target.value); setMessage(''); }}/></label>
    <button className="btn btn-secondary" type="button" disabled={busy || !term.trim() || !binding.trim()} onClick={() => void search()}><Search size={16}/> {busy ? 'Suche läuft …' : 'Suche testen'}</button>
    <div role="status">{message}</div>
  </section>;
}
