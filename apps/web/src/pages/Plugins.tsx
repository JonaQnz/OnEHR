import { useEffect, useState } from 'react';
import { ArrowLeft, Boxes, Calculator, FormInput, Power, Puzzle, RefreshCw, Search, Tags } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { hubConfig } from '../integration/hub';
import { isMet, loadPluginFile, newer, PERMISSIONS, pluginCatalogue, requirementName, saveFile, type HubPlugin, type PluginPackage, type PluginResponse } from '../integration/plugins';
import { PluginSubmission } from '../components/PluginSubmission';
import './studio.css';
import './hub.css';

const API = `${API_BASE_URL}/plugins`;
const ICONS: Record<string, typeof Puzzle> = { Terminologie: Tags, Berechnung: Calculator, Formularfeld: FormInput, Beispiel: Boxes };

/** One card: a plugin on this server, one offered in a hub, or both. */
interface Entry { id: string; name: string; description: string; version?: string; category: string; source: string; local?: PluginPackage; hub?: HubPlugin }

function entriesOf(packages: PluginPackage[], offers: HubPlugin[]): Entry[] {
  const best = new Map<string, HubPlugin>();
  for (const offer of offers) {
    const known = best.get(offer.packageName);
    if (!known || newer(offer.version, known.version)) best.set(offer.packageName, offer);
  }
  const local = packages.map((item): Entry => ({
    id: item.packageName, name: item.label || item.manifest?.name || item.packageName, description: item.description || item.manifest?.description || '',
    version: item.version || item.manifest?.version, category: item.category || 'Ohne Kategorie', source: 'Auf diesem Server', local: item, hub: best.get(item.packageName),
  }));
  const known = new Set(packages.map((item) => item.packageName));
  return [...local, ...[...best.values()].filter((offer) => !known.has(offer.packageName))
    .map((offer): Entry => ({ id: offer.packageName, name: offer.name, description: offer.description, version: offer.version, category: offer.category, source: offer.source, hub: offer }))];
}

const update = ({ version, hub }: Entry) => hub && version && newer(hub.version, version) ? hub : undefined;

function state({ local }: Entry): [string, string] {
  if (!local) return ['is-info', 'Im Hub'];
  if (local.builtIn) return ['is-muted', 'Fest eingebaut'];
  if (local.enabled) return ['is-live', 'Aktiv'];
  return local.error ? ['is-danger', 'Fehler'] : ['is-muted', 'Aus'];
}

function Offer({ offer, replaces, onError }: { offer: HubPlugin; replaces: boolean; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const file = `${offer.packageName}-${offer.version}.json`;
  async function save() {
    setBusy(true); onError('');
    try { saveFile(await loadPluginFile(offer), file); }
    catch (reason) { onError(reason instanceof Error ? reason.message : 'Download fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  return <>
    <h3>{replaces ? `Version ${offer.version} im Hub` : 'Aufnehmen'}</h3>
    <p>onEHR lädt keinen Plugin-Code im laufenden Betrieb nach. {replaces ? 'Die neue Version' : 'Dieses Plugin'} kommt mit dem nächsten Image: Datei herunterladen, im Quellprojekt aufnehmen, prüfen und neu bauen.</p>
    <pre className="hub-code">{`node scripts/add-plugin.mjs ${file} --sha256 ${offer.sha256}${replaces ? ' --replace' : ''}`}</pre>
    <div><button className={replaces ? 'btn btn-secondary' : 'btn'} type="button" disabled={busy} onClick={() => void save()}>Plugin-Datei herunterladen</button></div>
  </>;
}

export default function Plugins() {
  useDocumentTitle('Plugins');
  const [data, setData] = useState<PluginResponse>({ packages: [], contributions: [] });
  const [offers, setOffers] = useState<HubPlugin[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [selected, setSelected] = useState('');
  const [query, search] = useState('');
  const [category, filter] = useState('');
  const [show, setShow] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const warnings: string[] = [];
    setLoading(true);
    const installed = fetch(API, { credentials: 'include' }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Plugins konnten nicht geladen werden.');
      if (active) setData(body);
    }).catch((reason: Error) => { if (active) setError(reason.message); });
    const hub = hubConfig().then(({ sources }) => Promise.all(sources.map((source) => pluginCatalogue(source)
      .catch(() => { warnings.push('Quelle nicht verfügbar oder ungültig · ' + source.name); return []; }))))
      .catch(() => { warnings.push('Hub-Konfiguration nicht verfügbar.'); return []; });
    void Promise.all([hub, installed]).then(([groups]) => {
      if (!active) return;
      setOffers(groups.flat()); setIssues(warnings); setLoading(false);
    });
    return () => { active = false; };
  }, [revision]);

  const entries = entriesOf(data.packages, offers);
  const current = entries.find((entry) => entry.id === selected);
  const open = (id: string) => { setSelected(id); setError(''); setMessage(''); };

  async function turn(entry: Entry, on: boolean) {
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch(`${API}/${on ? 'load' : 'unload'}`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ packageName: entry.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Das hat nicht geklappt.');
      setData({ packages: body.packages, contributions: body.contributions });
      setMessage(`${entry.name} wurde ${on ? 'eingeschaltet' : 'ausgeschaltet'}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }

  const words = query.trim().toLowerCase();
  const matches = entries.filter((entry) => (!category || entry.category === category)
    && (!show || (show === 'on' ? entry.local?.enabled : show === 'local' ? entry.local : !entry.local || update(entry)))
    && [entry.name, entry.description, entry.id, entry.category, entry.hub?.author].join(' ').toLowerCase().includes(words));

  function details(entry: Entry) {
    const { local } = entry;
    const about = local ?? entry.hub!;
    const permissions = about.permissions ?? local?.manifest?.permissions;
    const [tone, label] = state(entry);
    const offer = local ? update(entry) : entry.hub;
    const canSwitch = local && !local.builtIn;
    return <section className="studio-panel hub-detail">
      <small>{entry.source} · {entry.category}</small>
      <h2>{entry.name}</h2>
      <p>{entry.description}</p>
      <div>{entry.version && `v${entry.version}`}{!local && ` · ${entry.hub!.author} · ${entry.hub!.license}`} <span className={`studio-status ${tone}`}>{label}</span></div>
      <code>{entry.id}</code>
      {local?.error && <div role="alert" className="studio-error">{local.error}</div>}
      <h3>Rechte</h3>
      {!permissions ? <p>Das Plugin macht keine Angaben zu seinen Rechten.</p>
        : permissions.length ? <ul>{permissions.map((entry) => <li key={entry}>{PERMISSIONS[entry] || entry}</li>)}</ul> : <p>Keine besonderen Rechte.</p>}
      {!local?.builtIn && <p>Das sind Angaben des Plugins. Technisch läuft es als Teil des Servers und kann auf alles zugreifen, worauf der Server zugreift.</p>}
      <h3>Abhängigkeiten</h3>
      {!about.requires?.length && !about.services?.length ? <p>Keine.</p> : <div className="bundle-rows">
        {about.requires?.map((need) => {
          const met = isMet(need, data.contributions);
          const helper = met === false && entries.find((item) => item.id === need.plugin);
          return <div key={need.type + need.capability} className="bundle-row" style={{ flexWrap: 'wrap' }}>
            <div className="bundle-row-main" style={{ flexBasis: '16rem' }}><div className="bundle-row-name">{requirementName(need)}</div>
              {helper && <div className="bundle-row-message"><button type="button" className="hub-link" onClick={() => open(helper.id)}>{helper.name} ansehen</button></div>}</div>
            <span className={`studio-status ${met ? 'is-live' : met === false ? 'is-draft' : 'is-muted'}`}>{met ? 'Vorhanden' : met === false ? 'Fehlt' : 'Nicht geprüft'}</span>
          </div>;
        })}
        {about.services?.map((service) => <div key={service} className="bundle-row"><div className="bundle-row-main"><div className="bundle-row-name">{service}</div>
          <div className="bundle-row-message">Eigener Dienst. Ob er erreichbar ist, wird hier nicht geprüft.</div></div></div>)}
      </div>}
      {canSwitch && <div className="studio-actions">
        {local.enabled
          ? <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void turn(entry, false)}><Power size={15}/> Ausschalten</button>
          : <button className="btn" type="button" disabled={busy} onClick={() => void turn(entry, true)}><Power size={15}/> Rechte bestätigen und einschalten</button>}
        {local.enabled && local.openAt && <Link className="btn btn-secondary" to={local.openAt}>Einrichten und benutzen</Link>}
      </div>}
      {local?.fromEnvironment && <p>In der Serverumgebung fest eingetragen (FORM_BUILDER_PLUGINS). Nach einem Neustart ist es wieder an.</p>}
      {local?.builtIn && <p>Teil der Anwendung, immer verfügbar.</p>}
      {offer && <Offer offer={offer} replaces={Boolean(local)} onError={setError}/>}
      {canSwitch && <PluginSubmission key={entry.id} plugin={local}/>}
    </section>;
  }

  const enabled = data.packages.filter((item) => item.enabled).length;
  return <div className="studio-page hub">
    <header className="studio-head">
      <div><h1>Plugins</h1><p>Erweiterungen für onEHR. {enabled} von {data.packages.filter((item) => !item.builtIn).length} auf diesem Server aktiv.</p></div>
      {current ? <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => open('')}><ArrowLeft size={16}/> Zurück</button>
        : <button className="btn btn-secondary" type="button" disabled={loading} onClick={() => { setError(''); refresh((n) => n + 1); }}><RefreshCw size={15}/> Aktualisieren</button>}
    </header>
    {issues.map((issue) => <div key={issue} role="alert">{issue}</div>)}
    {message && <div role="status" className="studio-panel studio-panel-body">{message}</div>}
    {error && <div role="alert" className="studio-error">{error}</div>}
    {current ? details(current) : <>
      <div className="hub-filters">
        <label><Search size={17}/><input aria-label="Plugins suchen" placeholder="Name oder Beschreibung suchen" value={query} onChange={(event) => search(event.target.value)}/></label>
        <select aria-label="Kategorie" value={category} onChange={(event) => filter(event.target.value)}><option value="">Alle Kategorien</option>
          {[...new Set(entries.map((entry) => entry.category))].sort().map((name) => <option key={name}>{name}</option>)}</select>
        <select aria-label="Auswahl" value={show} onChange={(event) => setShow(event.target.value)}>
          <option value="">Alle</option><option value="on">Aktiv</option><option value="local">Auf diesem Server</option><option value="hub">Neu im Hub</option></select>
      </div>
      <div className="hub-grid">{matches.map((entry) => {
        const Icon = ICONS[entry.category] || Puzzle;
        const [tone, label] = state(entry);
        const missing = entry.local?.enabled && entry.local.requires?.some((need) => isMet(need, data.contributions) === false);
        return <article className="studio-panel hub-card" key={entry.id}>
          <div className="hub-art"><Icon size={26}/><span>{entry.category}</span><small>{entry.version && `v${entry.version}`}</small></div>
          <h2>{entry.name}</h2><small>{entry.source}{!entry.local && ` · ${entry.hub!.author}`}</small><p>{entry.description}</p>
          {update(entry) && <p>Version {entry.hub!.version} im Hub</p>}
          {missing && <p>Abhängigkeit fehlt, siehe Details.</p>}
          <footer><span className={`studio-status ${tone}`}>{label}</span><span className="studio-actions">
            {entry.local?.enabled && <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void turn(entry, false)}>Ausschalten</button>}
            {entry.local && !entry.local.enabled && !entry.local.builtIn ? <button className="btn" type="button" onClick={() => open(entry.id)}>Einschalten …</button>
              : <button className="btn btn-secondary" type="button" onClick={() => open(entry.id)}>Details</button>}
          </span></footer>
        </article>;
      })}</div>
      {loading && <div role="status">Plugins werden geladen …</div>}
      {!loading && !matches.length && <div className="studio-empty">Keine passenden Plugins gefunden.</div>}
    </>}
  </div>;
}
