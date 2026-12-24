import { useEffect, useState } from 'react';
import { ArrowLeft, Calculator, Database, FileText, FormInput, Network, Puzzle, RefreshCw, Search, Tags, UserRound } from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { decidePlugin, installPlugin, isMet, localPluginHub, newer, pluginCatalogue, pluginHubConfig, removePlugin, submitPlugin, updateOf as update,
  type Entry, type HubPlugin, type LocalPlugin, type LocalPluginHub, type PluginPackage, type PluginResponse, type Step } from '../integration/plugins';
import { PluginDetails, PluginSwitchDialog } from '../components/PluginDetails';
import './studio.css';
import './hub.css';

const API = `${API_BASE_URL}/plugins`;
const ICONS: Record<string, typeof Puzzle> = { Terminologie: Tags, Berechnung: Calculator, Formularfeld: FormInput, Integration: Network, Daten: Database, Dokumente: FileText, Patienten: UserRound };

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

function state({ local, submission }: Entry): [string, string] {
  if (submission) return [{ pending: 'is-draft', approved: 'is-live', rejected: 'is-muted' }[submission.status], STATUS[submission.status]];
  if (!local) return ['is-info', 'Im Hub'];
  if (local.builtIn) return ['is-muted', 'Fest eingebaut'];
  if (local.enabled) return ['is-live', 'Aktiv'];
  return local.error ? ['is-danger', 'Fehler'] : ['is-muted', 'Aus'];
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
  const [hub, setHub] = useState<LocalPluginHub>({ items: [], canReview: false });
  const [queue, setQueue] = useState(false);
  const [checking, setChecking] = useState<'on' | 'update' | ''>('');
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
  const open = (id: string) => { setSelected(id); setChecking(''); setReason(''); setError(''); setMessage(''); };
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
    const response = await fetch(`${API}/${on ? 'load' : 'unload'}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ packageName: entry.id }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`${entry.name}: ${body.error || 'Das hat nicht geklappt.'}`);
    setData({ packages: body.packages, contributions: body.contributions });
  }
  /** One after the other, what is needed first. Stops at the first that fails; those before it stay. */
  async function run(steps: Step[]) {
    setBusy(true); setMessage(''); setError('');
    const done: string[] = [];
    const report = () => setMessage(done.map((text) => text + '.').join(' '));
    try {
      for (const { entry, install, turnOn } of steps) {
        if (install) {
          try { const { packages, contributions } = await installPlugin(install.id!); setData({ packages, contributions }); }
          catch (cause) { throw new Error(`${entry.name}: ${cause instanceof Error ? cause.message : 'Das hat nicht geklappt.'}`); }
          done.push(`${entry.name} ${install.version} wurde installiert`);
        }
        if (turnOn) { await turn(entry, true); done[install ? done.length - 1 : done.length] = `${entry.name} wurde ${install ? 'installiert und ' : ''}eingeschaltet`; }
      }
      setChecking('');
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Das hat nicht geklappt.'); }
    finally { report(); setBusy(false); }
  }
  async function turnOff(entry: Entry) {
    setBusy(true); setMessage(''); setError('');
    try { await turn(entry, false); setMessage(`${entry.name} wurde ausgeschaltet.`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }

  async function remove(entry: Entry) {
    setBusy(true); setMessage(''); setError('');
    try {
      const { packages, contributions } = await removePlugin(entry.id);
      setData({ packages, contributions }); setSelected(''); setQueue(false); setMessage(`${entry.name} wurde entfernt.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }
  /** A plugin from another hub goes through the review here before it can be installed. */
  const adopt = ({ author, license, language }: HubPlugin, raw: string) => act(() => submitPlugin({ metadata: { author, license, language }, plugin: JSON.parse(raw) }), 'Plugin zur Prüfung übernommen.');

  const words = query.trim().toLowerCase();
  const matches = entries.filter((entry) => (!category || entry.category === category)
    && (!show || (show === 'on' ? entry.local?.enabled : show === 'local' ? entry.local : !entry.local || update(entry)))
    && [entry.name, entry.description, entry.id, entry.category, entry.hub?.author].join(' ').toLowerCase().includes(words));

  const details = (entry: Entry) => {
    const review = entry.submission;
    return <PluginDetails key={entry.id} entry={entry} status={state(entry)} offer={entry.local ? update(entry) : entry.hub} entries={entries} data={data} busy={busy}
      onOpen={open} onCheck={(newVersion) => { setMessage(''); setError(''); setChecking(newVersion ? 'update' : 'on'); }} onSwitchOff={() => void turnOff(entry)}
      onRemove={() => void remove(entry)} onAdopt={(offer, raw) => void adopt(offer, raw)}
      onSubmitted={() => { setSelected(''); setQueue(true); setError(''); setMessage('Plugin zur Prüfung eingereicht.'); refresh((n) => n + 1); }}>
      {review?.status === 'pending' && hub.canReview && <div className="hub-review">
        <p>Nach der Freigabe lässt sich das Plugin hier installieren und läuft dann als Teil des Servers. Vorher den ganzen Quelltext und die Abhängigkeiten lesen. Die automatische Prüfung erkennt keinen schädlichen Code.</p>
        <label>Rückmeldung<textarea rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Bei Rückgabe bitte den Grund nennen"/></label>
        <div className="studio-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => void decide(review, 'approved')}>Für lokalen Hub freigeben</button>
          <button className="btn btn-secondary" type="button" disabled={busy || !reason.trim()} onClick={() => void decide(review, 'rejected')}>Zurückgeben</button>
        </div>
      </div>}
    </PluginDetails>;
  };

  const enabled = data.packages.filter((item) => item.enabled).length;
  return <div className="studio-page hub">
    <header className="studio-head">
      <div><h1>Plugins</h1><p>Erweiterungen für onEHR. {enabled} von {data.packages.filter((item) => !item.builtIn).length} auf diesem Server aktiv.</p></div>
      {current ? <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => open('')}><ArrowLeft size={16}/> Zurück</button>
        : <button className="btn btn-secondary" type="button" disabled={loading} onClick={() => { setError(''); refresh((n) => n + 1); }}><RefreshCw size={15}/> Aktualisieren</button>}
    </header>
    {issues.map((issue) => <div key={issue} role="alert">{issue}</div>)}
    {message && <div role="status" className="studio-panel studio-panel-body">{message}</div>}
    {error && !checking && <div role="alert" className="studio-error">{error}</div>}
    {!current && <div className="studio-actions">
      <button type="button" aria-pressed={!queue} className={queue ? 'btn btn-secondary' : 'btn'} onClick={() => { setQueue(false); setError(''); setMessage(''); }}>Katalog</button>
      <button type="button" aria-pressed={queue} className={queue ? 'btn' : 'btn btn-secondary'} onClick={() => { setQueue(true); setError(''); setMessage(''); }}>Einreichungen ({hub.items.filter((item) => item.status === 'pending').length})</button>
    </div>}
    {current ? details(current) : queue ? <section className="studio-panel hub-detail">
      <h2>{hub.canReview ? 'Einreichungen prüfen' : 'Meine Einreichungen'}</h2>
      <p>Alles bleibt auf diesem Server. Erst ein freigegebenes Plugin lässt sich installieren. Die Freigabe selbst installiert nichts und schaltet nichts ein.</p>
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
        const missing = entry.local?.enabled && entry.local.requires?.some((need) => isMet(need, data) === false);
        return <article className="studio-panel hub-card" key={entry.id}>
          <div className="hub-art"><Icon size={26}/><span>{entry.category}</span><small>{entry.version && `v${entry.version}`}</small></div>
          <h2>{entry.name}</h2><small>{entry.source}{!entry.local && ` · ${entry.hub!.author}`}</small><p>{entry.description}</p>
          {update(entry) && <p>Version {entry.hub!.version} im Hub</p>}
          {missing && <p>Abhängigkeit fehlt, siehe Details.</p>}
          <footer><span className={`studio-status ${tone}`}>{label}</span><span className="studio-actions">
            {entry.local?.enabled && !entry.local.requiredByConnection && <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void turnOff(entry)}>Ausschalten</button>}
            {entry.local && !entry.local.enabled && !entry.local.builtIn ? <button className="btn" type="button" onClick={() => open(entry.id)}>Einschalten …</button>
              : <button className="btn btn-secondary" type="button" onClick={() => open(entry.id)}>Details</button>}
          </span></footer>
        </article>;
      })}</div>
      {loading && <div role="status">Plugins werden geladen …</div>}
      {!loading && !matches.length && <div className="studio-empty">Keine passenden Plugins gefunden.</div>}
    </>}
    {checking && current && <PluginSwitchDialog entry={current} update={checking === 'update'} entries={entries} data={data} busy={busy} error={error} onConfirm={(steps) => void run(steps)}
      onClose={() => { setChecking(''); setError(''); }}/>}
  </div>;
}
