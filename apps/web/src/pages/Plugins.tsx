import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Calculator, Database, FormInput, Network, Power, Puzzle, RefreshCw, Search, Tags, FileText, UserRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { decidePlugin, isMet, loadPluginFile, localPluginHub, newer, PERMISSIONS, pluginCatalogue, pluginHubConfig, requirementName, saveFile, submitPlugin,
  type HubPlugin, type LocalPlugin, type LocalPluginHub, type PluginPackage, type PluginResponse } from '../integration/plugins';
import { PluginSubmission } from '../components/PluginSubmission';
import PluginSettingsHost from '../components/PluginSettingsHost';
import PluginViews from '../components/PluginViews';
import './studio.css';
import './hub.css';

const API = `${API_BASE_URL}/plugins`;
const ICONS: Record<string, typeof Puzzle> = { Terminologie: Tags, Berechnung: Calculator, Formularfeld: FormInput, Integration: Network, Daten: Database, Dokumente: FileText, Patienten: UserRound };

/** One card: a plugin on this server, one offered in a hub, or both. */
interface Entry { id: string; name: string; description: string; version?: string; category: string; source: string; local?: PluginPackage; hub?: HubPlugin; submission?: LocalPlugin }
const STATUS = { pending: 'In Prüfung', approved: 'Freigegeben', rejected: 'Zurückgegeben' };

function entriesOf(packages: PluginPackage[], offers: HubPlugin[]): Entry[] {
  const best = new Map<string, HubPlugin>();
  for (const offer of offers) {
    const known = best.get(offer.packageName);
    if (!known || newer(offer.version, known.version)) best.set(offer.packageName, offer);
  }
  const local = packages.map((item): Entry => ({
    id: item.packageName, name: item.label || item.manifest?.name || item.packageName, description: item.description || item.manifest?.description || '',
    version: item.version || item.manifest?.version, category: item.category || 'Ohne Kategorie', source: ['Auf diesem Server', best.get(item.packageName)?.source].filter(Boolean).join(' · '), local: item, hub: best.get(item.packageName),
  }));
  const known = new Set(packages.map((item) => item.packageName));
  return [...local, ...[...best.values()].filter((offer) => !known.has(offer.packageName))
    .map(offered)];
}
const offered = (offer: HubPlugin): Entry => ({ id: offer.packageName, name: offer.name, description: offer.description, version: offer.version, category: offer.category, source: offer.source, hub: offer });

const update = ({ version, hub }: Entry) => hub && version && newer(hub.version, version) ? hub : undefined;

function state({ local, submission }: Entry): [string, string] {
  if (submission) return [{ pending: 'is-draft', approved: 'is-live', rejected: 'is-muted' }[submission.status], STATUS[submission.status]];
  if (!local) return ['is-info', 'Im Hub'];
  if (local.builtIn) return ['is-muted', 'Fest eingebaut'];
  if (local.enabled) return ['is-live', 'Aktiv'];
  return local.error ? ['is-danger', 'Fehler'] : ['is-muted', 'Aus'];
}

/** The file of a hub plugin: its source to read, and how it gets into onEHR. */
function HubFile({ offer, replaces, usable }: { offer: HubPlugin; replaces: boolean; usable: boolean }) {
  const [raw, setRaw] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    loadPluginFile(offer).then((text) => { if (active) setRaw(text); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Download fehlgeschlagen.'); });
    return () => { active = false; };
  }, [offer]);
  const files: { path: string; content: string }[] = useMemo(() => (raw && JSON.parse(raw).files) || [], [raw]);
  const file = `${offer.packageName}-${offer.version}.json`;
  return <>
    <h3>{replaces && usable ? `Version ${offer.version} im Hub` : 'Quelltext'}</h3>
    {error ? <div role="alert" className="studio-error">{error}</div> : !raw && <p>Datei wird geprüft …</p>}
    {files.length > 0 && <div>{files.map(({ path, content }) => <details key={path}><summary><code>{path}</code></summary><pre className="hub-code">{content}</pre></details>)}</div>}
    {raw && usable && <>
      <h3>Aufnehmen</h3>
      <p>onEHR lädt keinen Plugin-Code im laufenden Betrieb nach. {replaces ? 'Die neue Version' : 'Dieses Plugin'} kommt mit dem nächsten Image: Datei herunterladen, im Quellprojekt aufnehmen, prüfen und neu bauen.</p>
      <pre className="hub-code">{`node scripts/add-plugin.mjs ${file} --sha256 ${offer.sha256}${replaces ? ' --replace' : ''}`}</pre>
      <div><button className={replaces ? 'btn btn-secondary' : 'btn'} type="button" onClick={() => saveFile(raw, file)}>Plugin-Datei herunterladen</button></div>
    </>}
  </>;
}

export default function Plugins() {
  useDocumentTitle('Plugins');
  const [data, setData] = useState<PluginResponse>({ packages: [], contributions: [] });
  const [offers, setOffers] = useState<HubPlugin[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [settingsSaved, countSave] = useState(0);
  const [selected, setSelected] = useState('');
  const [query, search] = useState('');
  const [category, filter] = useState('');
  const [show, setShow] = useState('');
  const [hub, setHub] = useState<LocalPluginHub>({ items: [], canReview: false });
  const [queue, setQueue] = useState(false);
  const [reason, setReason] = useState('');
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
    const inbox = localPluginHub().catch(() => { warnings.push('Lokale Einreichungen sind nicht verfügbar.'); return { items: [], canReview: false }; });
    const external = pluginHubConfig().then(({ sources }) => Promise.all(sources.map((source) => pluginCatalogue(source)
      .catch(() => { warnings.push('Quelle nicht verfügbar oder ungültig · ' + source.name); return []; }))))
      .catch(() => { warnings.push('Hub-Konfiguration nicht verfügbar.'); return []; });
    void Promise.all([external, inbox, installed]).then(([groups, submissions]) => {
      if (!active) return;
      setHub(submissions);
      setOffers([...submissions.items.filter((item) => item.status === 'approved'), ...groups.flat()]); setIssues(warnings); setLoading(false);
    });
    return () => { active = false; };
  }, [revision]);

  const entries = entriesOf(data.packages, offers);
  // The id of a submission is a checksum, so it never collides with a package name.
  const submission = hub.items.find((item) => item.id === selected);
  const current: Entry | undefined = submission ? { ...offered(submission), submission } : entries.find((entry) => entry.id === selected);
  const open = (id: string) => { setSelected(id); setReason(''); setError(''); setMessage(''); };
  const visible = hub.items.filter((item) => hub.canReview || item.mine);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true); setError(''); setMessage('');
    try { await work(); setSelected(''); setQueue(true); setMessage(done); refresh((n) => n + 1); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }
  const submitFile = (file: File) => act(async () => {
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('Das ist keine vorbereitete Einreichung.'); }
    if (!data?.metadata || !data.plugin) throw new Error('Das ist keine vorbereitete Einreichung. Gebraucht wird die Datei aus „Einreichung herunterladen“.');
    await submitPlugin({ metadata: data.metadata, plugin: data.plugin });
  }, 'Plugin zur Prüfung eingereicht.');
  const decide = (item: LocalPlugin, status: 'approved' | 'rejected') => act(() => decidePlugin(item.id, status, reason),
    status === 'approved' ? `${item.name} ${item.version} steht jetzt im lokalen Hub. Eingeschaltet oder installiert wurde nichts.` : 'Einreichung zurückgegeben.');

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
    const review = entry.submission;
    const canSwitch = local && !local.builtIn;
    return <section className="studio-panel hub-detail">
      <small>{entry.source} · {entry.category}</small>
      <h2>{entry.name}</h2>
      <p>{entry.description}</p>
      <div>{entry.version && `v${entry.version}`}{local ? [local.author, local.license].filter(Boolean).map((part) => ` · ${part}`).join('') : ` · ${entry.hub!.author} · ${entry.hub!.license}`} <span className={`studio-status ${tone}`}>{label}</span></div>
      <code>{entry.id}</code>
      {local?.error && <div role="alert" className="studio-error">{local.error}</div>}
      {local?.enabled && local.manifest && <>
        {/* Drawn anew after saving: a status like "server does not answer" depends on the settings. */}
        <PluginViews key={settingsSaved} slot="plugin" pluginId={local.manifest.id}/>
        <PluginSettingsHost pluginId={local.manifest.id} title="Einstellungen" onSaved={() => countSave((count) => count + 1)}/>
      </>}
      {local?.features?.length ? <><h3>Was es kann</h3><ul>{local.features.map((line) => <li key={line}>{line}</li>)}</ul></> : null}
      {local?.setup?.length ? <><h3>Einrichtung</h3><ol>{local.setup.map((line) => <li key={line}>{line}</li>)}</ol></> : null}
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
          ? <button className="btn btn-secondary" type="button" disabled={busy || Boolean(local.requiredByConnection)} onClick={() => void turn(entry, false)}><Power size={15}/> Ausschalten</button>
          : <button className="btn" type="button" disabled={busy} onClick={() => void turn(entry, true)}><Power size={15}/> Rechte bestätigen und einschalten</button>}
        {local.enabled && local.openAt && <Link className="btn btn-secondary" to={local.openAt}>Einrichten und benutzen</Link>}
      </div>}
      {local?.requiredByConnection && <p>Die Systemverbindung „{local.requiredByConnection}“ meldet sich darüber an. Deshalb ist es immer an und lässt sich erst ausschalten, wenn die Verbindung umgestellt ist.</p>}
      {local?.fromEnvironment && <p>In der Serverumgebung fest eingetragen (FORM_BUILDER_PLUGINS). Nach einem Neustart ist es wieder an.</p>}
      {local?.builtIn && <p>Teil der Anwendung, immer verfügbar.</p>}
      {review?.reason && <p>Rückmeldung · {review.reason}</p>}
      {offer && <HubFile key={offer.sha256} offer={offer} replaces={data.packages.some((item) => item.packageName === offer.packageName)} usable={!review || review.status === 'approved'}/>}
      {review?.status === 'pending' && hub.canReview && <div className="hub-review">
        <p>Vor der Freigabe den ganzen Quelltext und die Abhängigkeiten lesen. Die automatische Prüfung erkennt keinen schädlichen Code.</p>
        <label>Rückmeldung<textarea rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Bei Rückgabe bitte den Grund nennen"/></label>
        <div className="studio-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => void decide(review, 'approved')}>Für lokalen Hub freigeben</button>
          <button className="btn btn-secondary" type="button" disabled={busy || !reason.trim()} onClick={() => void decide(review, 'rejected')}>Zurückgeben</button>
        </div>
      </div>}
      {canSwitch && <PluginSubmission key={entry.id} plugin={local} onSubmitted={() => { setSelected(''); setQueue(true); setError(''); setMessage('Plugin zur Prüfung eingereicht.'); refresh((n) => n + 1); }}/>}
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
    {!current && <div className="studio-actions">
      <button type="button" aria-pressed={!queue} className={queue ? 'btn btn-secondary' : 'btn'} onClick={() => { setQueue(false); setError(''); setMessage(''); }}>Katalog</button>
      <button type="button" aria-pressed={queue} className={queue ? 'btn' : 'btn btn-secondary'} onClick={() => { setQueue(true); setError(''); setMessage(''); }}>Einreichungen ({hub.items.filter((item) => item.status === 'pending').length})</button>
    </div>}
    {current ? details(current) : queue ? <section className="studio-panel hub-detail">
      <h2>{hub.canReview ? 'Einreichungen prüfen' : 'Meine Einreichungen'}</h2>
      <p>Alles bleibt auf diesem Server. Eine Freigabe zeigt das Plugin im Katalog. Sie installiert nichts und schaltet nichts ein.</p>
      {!loading && !visible.length && <p>Noch keine Einreichungen.</p>}
      {visible.map((item) => <div key={item.id} className="hub-request">
        <div><strong>{item.name} · v{item.version}</strong><p>{item.author} · {new Date(item.submittedAt).toLocaleDateString('de-DE')}</p></div>
        <span>{STATUS[item.status]}</span>
        <button className="btn btn-secondary" type="button" onClick={() => open(item.id)}>Ansehen</button>
      </div>)}
      <aside className="hub-help"><div><strong>Plugin einreichen</strong>
        <p>Ein Plugin auf diesem Server: in seinen Details „Für den Hub vorbereiten“ öffnen. Ein Plugin von einem anderen onEHR: dort die Einreichung herunterladen und hier auswählen.</p>
        <label>Vorbereitete Datei <input type="file" accept="application/json,.json" disabled={busy} onChange={(event) => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (file) void submitFile(file);
        }}/></label></div></aside>
    </section> : <>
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
