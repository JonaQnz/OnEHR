import { t } from 'core';
import { useState } from 'react';
import { Search, Plus, Trash2 } from 'lucide-react';
import { API_BASE_URL } from '../../integration/apiBaseUrl';
import { catalogue, type HubConfig, type HubSource } from '../../integration/hub';
import { pluginCatalogue } from '../../integration/plugins';
import FhirPatientSettings, { type FhirConnectionDraft } from '../../components/FhirPatientSettings';

export interface Connection extends FhirConnectionDraft {
  name: string; url: string; authPlugin: string;
  username?: string; password?: string; subjectNamespace?: string; defaultEhrId?: string;
  /** Fields of plugin sign-in methods, e.g. keycloakRealm. */
  [field: string]: unknown;
}
/** A way to sign in to EHRbase: built in (none, basic) or from a switched-on plugin. */
export interface AuthMethod {
  id: string; label: string; login: boolean; fhirPatient: boolean;
  fields: { key: string; label: string; required?: boolean; type?: 'text' | 'url' | 'secret'; placeholder?: string; description?: string }[];
}
const BUILT_IN: AuthMethod[] = [
  { id: 'none', label: t('Keine'), login: false, fhirPatient: false, fields: [] },
  { id: 'basic', label: 'HTTP Basic', login: false, fhirPatient: false, fields: [] },
];
export const injected = (c: Connection) => ['debug-ehrbase', 'test-ehrbase'].includes(c.id);
export function Connections({ connections, saved = [], activeId, update, methods = BUILT_IN }: {
  connections: Connection[]; saved?: Connection[]; activeId: string; update: (fn: (rows: Connection[], active: string) => [Connection[], string]) => void; methods?: AuthMethod[];
}) {
  const count = connections.filter(c => !injected(c)).length;
  const forced = connections.some(c => injected(c) && c.id === activeId);
  return <>
    <p>{t('Bis zu zwei eigene Systeme. Das aktive System gilt für openEHR, AQL und, falls die Anmeldeart sie bietet, die Anmeldung an onEHR. Weitere Anmeldearten kommen über Plugins.')}</p>
    {forced && <p className="cfg-note">{t('Die Umgebung gibt das aktive System vor. Zum Wechseln zuerst das Test- oder Debug-Profil deaktivieren.')}</p>}
    {connections.map(c => {
      const set = (key: string, value: unknown) => update((rows, active) =>
        [rows.map(row => row.id === c.id ? { ...row, [key]: value } : row), active]);
      const field = (key: string, label: string, type = 'text', required = false, placeholder?: string, description?: string) =>
        <label key={key}>{label}<input className="form-input" type={type} required={required} placeholder={placeholder} autoComplete={type === 'password' ? 'new-password' : 'off'}
          value={String(c[key] ?? '')} onChange={event => set(key, event.target.value)} />{description && <small className="studio-muted">{description}</small>}</label>;
      const method = methods.find(m => m.id === c.authPlugin);
      const before = saved.find(row => row.id === c.id);
      // The server forgets the mark with the address it was given for, so it is chosen again afterwards.
      const moved = Boolean(before) && (before!.url !== c.url || (before!.fhirBaseUrl || '') !== (c.fhirBaseUrl || ''));
      return <section className="cfg-box" key={c.id}>
        <div className="cfg-line">
          <label><input type="radio" name="active" disabled={forced || injected(c)} checked={c.id === activeId}
            onChange={() => update(rows => [rows, c.id])}/> {c.name || t('Neues System')} {c.id === activeId && t('· Aktiv')}</label>
          {injected(c) ? <span>{t('Durch Umgebung verwaltet')}</span> : <button type="button" className="btn btn-secondary" disabled={count <= 1}
            onClick={() => update((rows, active) => {
              const next = rows.filter(row => row.id !== c.id);
              return [next, active === c.id ? next.find(row => !injected(row))!.id : active];
            })}><Trash2 size={15}/> {t('Entfernen')}</button>}
        </div>
        {!injected(c) && <div className="cfg-grid">
          {field('name', 'Name', 'text', true)}
          <label>{t('Authentifizierung')}<select className="form-input" value={c.authPlugin} onChange={e => set('authPlugin', e.target.value)}>
            {methods.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            {!method && <option disabled value={c.authPlugin}>{c.authPlugin} {t('(Plugin aus)')}</option>}
          </select></label>
          {!method && <p className="cfg-note" role="alert">{t('Diese Verbindung meldet sich mit „{authPlugin}“ an. Die Anmeldeart kommt aus einem Plugin, das fehlt oder gerade aus ist. Unter „Plugins“ installieren oder einschalten.', { authPlugin: c.authPlugin })}</p>}
          {field('url', t('EHRbase REST-URL'), 'url', true)}
          <label>{t('Art des Systems')}<select className="form-input" disabled={moved} value={moved ? '' : String(c.systemPurpose ?? '')} onChange={e => set('systemPurpose', e.target.value)}>
            <option value="">{t('Nicht angegeben')}</option><option value="test">{t('Testsystem')}</option><option value="production">{t('Echtbetrieb')}</option>
          </select><small className="studio-muted">{moved ? t('Mit der neuen Adresse zuerst speichern, danach wieder wählbar.') : t('Nur in ein Testsystem schreibt onEHR Testdokumente für den Probelauf der FHIR-Mappings.')}</small></label>
          {field('subjectNamespace', t('Patienten-Namensraum'))}
          {field('defaultEhrId', t('Standard-EHR-ID für Vorschauen'))}
          {method?.fields.filter(f => !['fhirBaseUrl', 'fhirPatientProfile'].includes(f.key) || !method.fhirPatient)
            .map(f => field(f.key, f.label, f.type === 'secret' ? 'password' : f.type || 'text', Boolean(f.required), f.placeholder, f.description))}
          {c.authPlugin !== 'none' && <>{field('username', t('Dienstkonto'))}{field('password', t('Passwort'), 'password')}</>}
          {method?.fhirPatient && <FhirPatientSettings connection={c} onChange={set}/>}
        </div>}
      </section>;
    })}
    <button className="btn btn-secondary" type="button" disabled={count >= 2} onClick={() => update((rows, active) => {
      const id = 'ehrbase-' + Date.now();
      return [[...rows, { id, name: t('Neues System'), url: '', authPlugin: 'none', subjectNamespace: 'default' }], active || id];
    })}><Plus size={16}/> {t('System hinzufügen')}</button>
  </>;
}

export function HubSettings({ value, defaults, change, plugins = false }: {
  value?: HubConfig | null; defaults?: HubConfig; change: (next: HubConfig | null) => void; plugins?: boolean;
}) {
  const effective = value ?? defaults;
  const [results, setResults] = useState<Record<string, string>>({});
  const check = async (source: HubSource) => {
    const report = (message: string) => setResults(previous => ({ ...previous, [source.url]: message }));
    report(t('Prüfung läuft …'));
    try {
      const count = (await (plugins ? pluginCatalogue(source) : catalogue(source))).length;
      report(plugins ? (count === 1 ? t('1 Plugin im Katalog') : t('{count} Plugins im Katalog', { count })) : count === 1 ? t('1 Paket im Katalog') : t('{count} Pakete im Katalog', { count }));
    }
    catch { report(t('Katalog nicht erreichbar oder ungültig.')); }
  };
  return <>
    {plugins ? <p>{t('Der lokale Plugin-Hub funktioniert ohne weitere Angaben. Externe Kataloge und ein eigenes Repository für Plugins sind optional.')}</p>
      : <p>{t('Mitgelieferte Beispiele und lokale Einreichungen bleiben verfügbar. Externe Kataloge werden im Browser geladen.')}</p>}
    {!plugins && <div className="cfg-line"><strong>{value ? t('Eigene Konfiguration') : defaults ? t('Vorgaben aus hub.json') : t('Dateivorgaben nicht verfügbar')}</strong>
      {value ? <button className="btn btn-secondary" type="button" onClick={() => change(null)}>{t('Dateivorgaben verwenden')}</button>
        : <button type="button" className="btn btn-secondary" onClick={() => change(defaults ?? { sources: [], submissionRepository: '' })}>{t('Eigene Konfiguration')}</button>}</div>}
    {effective && <>
      {effective.sources.map((source, i) => <div key={i} className="cfg-box">
        <div className="cfg-grid">{(['name', 'url'] as const).map(key => <label key={key}>{key === 'name' ? 'Name' : t('Katalog-URL')}
          <input required className="form-input" disabled={!value} value={source[key]} onChange={e => change({ ...effective,
            sources: effective.sources.map((row, j) => i === j ? { ...row, [key]: e.target.value } : row) })}/></label>)}</div>
        <div className="cfg-line"><button type="button" className="btn btn-secondary" disabled={!source.url} onClick={() => void check(source)}>{t('Katalog prüfen')}</button>
          <span role="status">{results[source.url]}</span>
          {value && <button className="btn btn-secondary" type="button" onClick={() => change({ ...value, sources: value.sources.filter((_, j) => j !== i) })}>{t('Entfernen')}</button>}</div>
      </div>)}
      {value && <button type="button" className="btn btn-secondary" onClick={() => change({ ...value, sources: [...value.sources, { name: '', url: '' }] })}>{t('Quelle hinzufügen')}</button>}
      <label>{t('GitHub-Ziel für Einreichungen')}<input className="form-input" disabled={!value} placeholder={t('Organisation/Repository')}
        value={effective.submissionRepository || ''} onChange={e => change({ ...effective, submissionRepository: e.target.value })}/></label>
      <p>{t('Leer lassen für lokale Einreichungen. Durch Speichern wird nichts auf GitHub veröffentlicht.')}</p>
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
      setMessage(concepts.map(concept => [concept.display, concept.code].filter(Boolean).join(' · ')).join(', ') || t('Keine Treffer.'));
    } catch { setMessage(t('Suche fehlgeschlagen. Berechtigung, ValueSet und Server prüfen.')); }
    finally { setBusy(false); }
  }
  return <section className="cfg-box">
    <h3>{t('Testsuche')}</h3><p>{t('Die Suche verwendet die gespeicherte HAPI-Verbindung. Bitte keine Patientendaten eingeben.')}</p>
    <label>{t('ValueSet-URL')}<input className="form-input" value={binding} onChange={e => { setBinding(e.target.value); setMessage(''); }} disabled={busy}/></label>
    <label>{t('Suchbegriff')}<input className="form-input" value={term} disabled={busy} onChange={e => { setTerm(e.target.value); setMessage(''); }}/></label>
    <button className="btn btn-secondary" type="button" disabled={busy || !term.trim() || !binding.trim()} onClick={() => void search()}><Search size={16}/> {busy ? t('Suche läuft …') : t('Suche testen')}</button>
    <div role="status">{message}</div>
  </section>;
}
