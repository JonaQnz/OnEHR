import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Power } from 'lucide-react';
import { Link } from 'react-router-dom';
import { checkService, installPlan, isMet, loadPluginFile, PERMISSIONS, pluginSource, requirementName, saveFile, serviceOf,
  type Entry, type PluginFile, type PluginResponse, type ServiceState } from '../integration/plugins';
import { PluginSubmission } from './PluginSubmission';

const SERVICE_STATE: Record<ServiceState, [string, string]> = { ready: ['is-live', 'Erreichbar'], down: ['is-danger', 'Nicht erreichbar'], unchecked: ['is-muted', 'Nicht geprüft'] };

function useText(key: string, load: () => Promise<string>) {
  const [state, setState] = useState<{ key: string; raw: string; error: string }>({ key: '', raw: '', error: '' });
  useEffect(() => {
    if (!key) return;
    let active = true;
    load().then((raw) => { if (active) setState({ key, raw, error: '' }); })
      .catch((reason: unknown) => { if (active) setState({ key, raw: '', error: reason instanceof Error ? reason.message : 'Laden fehlgeschlagen.' }); });
    return () => { active = false; };
    // The key stands for what load() reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state : { raw: '', error: '' };
}

const filesOf = (raw: string): PluginFile[] => (raw && JSON.parse(raw).files) || [];

function Pictures({ files, name }: { files: PluginFile[]; name: string }) {
  const pictures = files.filter((file) => file.encoding === 'base64');
  if (!pictures.length) return null;
  return <><h3>Vorschau</h3><div className="hub-pictures">{pictures.map(({ path, content }, index) =>
    <img key={path} alt={`${name}, Bild ${index + 1}`} src={`data:image/png;base64,${content}`}/>)}</div></>;
}

const Source = ({ files }: { files: PluginFile[] }) => <div>{files.filter((file) => !file.encoding).map(({ path, content }) =>
  <details key={path}><summary><code>{path}</code></summary><pre className="hub-code">{content}</pre></details>)}</div>;

/** A service outside onEHR. It is asked only if the plugin that talks to it is on. */
function Services({ services, ask }: { services: NonNullable<Entry['local']>['services']; ask: boolean }) {
  const [states, setStates] = useState<Record<string, ServiceState>>({});
  useEffect(() => {
    let active = true;
    setStates({});
    if (ask) for (const { name, check } of (services || []).map(serviceOf)) {
      if (check) void checkService(check).then((state) => { if (active) setStates((current) => ({ ...current, [name]: state })); });
    }
    return () => { active = false; };
  }, [services, ask]);
  return <>{(services || []).map(serviceOf).map(({ name, text }) => {
    const [tone, label] = SERVICE_STATE[states[name] || 'unchecked'];
    return <div key={name} className="bundle-row" style={{ flexWrap: 'wrap' }}>
      <div className="bundle-row-main" style={{ flexBasis: '16rem' }}><div className="bundle-row-name">{name}</div>
        <div className="bundle-row-message">{text || 'Eigener Dienst außerhalb von onEHR.'}</div></div>
      <span className="studio-status is-info">Dienst</span><span className={`studio-status ${tone}`}>{label}</span>
    </div>;
  })}</>;
}

/** What switching on will do, before any plugin code runs. The counterpart of BundleImportDialog. */
export function PluginSwitchDialog({ entry, entries, data, busy, error, onConfirm, onClose }: {
  entry: Entry; entries: Entry[]; data: PluginResponse; busy: boolean; error: string; onConfirm: (plugins: Entry[]) => void; onClose: () => void;
}) {
  const { order, missing } = installPlan(entry, entries, data);
  const plugins = order.filter((item) => item.local);
  const absent = [...missing.map(requirementName), ...order.filter((item) => !item.local).map((item) => `${item.name} (im Hub, noch nicht auf diesem Server)`)];
  const services = plugins.flatMap((item) => (item.local!.services || []).map(serviceOf));
  return <div role="presentation" className="bundle-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div role="dialog" aria-modal="true" aria-labelledby="plugin-switch-title" className="bundle-dialog">
      <div className="studio-panel-head"><h2 id="plugin-switch-title">{plugins.length > 1 ? 'Plugins einschalten' : 'Plugin einschalten'}</h2>
        <small>{entry.name}{entry.version && <> <span className="bundle-version">{entry.version}</span></>}</small></div>
      <div className="bundle-dialog-body">
        <section aria-label="Plugins"><h4 className="bundle-group-title">Plugins ({plugins.length})</h4><div className="bundle-rows">{plugins.map((item) => {
          const rights = item.local!.permissions;
          return <div key={item.id} className="bundle-row"><div className="bundle-row-main"><div className="bundle-row-name">{item.name}</div>
            <div className="bundle-row-message">{item !== entry && 'Abhängigkeit. '}{!rights ? 'Macht keine Angaben zu seinen Rechten.' : rights.length ? 'Rechte: ' + rights.map((right) => PERMISSIONS[right] || right).join(', ') : 'Keine besonderen Rechte.'}</div></div>
            <span className="studio-status is-live">wird eingeschaltet</span></div>;
        })}</div></section>
        {services.length > 0 && <section aria-label="Dienste"><h4 className="bundle-group-title">Dienste</h4><div className="bundle-rows">{services.map(({ name, text }) =>
          <div key={name} className="bundle-row"><div className="bundle-row-main"><div className="bundle-row-name">{name}</div>{text && <div className="bundle-row-message">{text}</div>}</div>
            <span className="studio-status is-muted">nicht enthalten</span></div>)}</div></section>}
        {absent.length > 0 && <div role="alert" className="studio-error">Fehlt hier: {absent.join(', ')}. Einschalten geht trotzdem, das Plugin arbeitet aber erst mit der Abhängigkeit.</div>}
        <div className="studio-muted" style={{ fontSize: '.78rem' }}>Plugins laufen als Teil des Servers. Technisch können sie auf alles zugreifen, worauf der Server zugreift.</div>
      </div>
      <div className="bundle-dialog-foot">{error && <span role="alert" className="studio-error">{error}</span>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn" disabled={busy} onClick={() => onConfirm(plugins)}>{busy ? 'Wird eingeschaltet …' : 'Rechte bestätigen und einschalten'}</button></div>
    </div>
  </div>;
}

/** How a hub plugin, and what it needs from there, gets into onEHR. */
function TakeOver({ entry, offer, entries, data, raw }: { entry: Entry; offer: NonNullable<Entry['hub']>; entries: Entry[]; data: PluginResponse; raw: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { order, missing } = installPlan({ ...entry, local: undefined, hub: offer }, entries, data);
  const others = order.filter((item) => item !== order[order.length - 1] && !item.local).map((item) => item.hub!);
  const off = order.filter((item) => item !== order[order.length - 1] && item.local);
  const files = [...others, offer];
  const nameOf = (item: typeof offer) => `${item.packageName}-${item.version}.json`;
  const replaces = (item: typeof offer) => data.packages.some((known) => known.packageName === item.packageName);
  async function save() {
    setBusy(true); setError('');
    try {
      const contents = await Promise.all(files.map((item) => item === offer ? raw : loadPluginFile(item)));
      contents.forEach((content, index) => saveFile(content, nameOf(files[index])));
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Download fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  return <>
    <h3>Aufnehmen</h3>
    <p>onEHR lädt keinen Plugin-Code im laufenden Betrieb nach. {replaces(offer) ? 'Die neue Version' : 'Dieses Plugin'} kommt mit dem nächsten Image: herunterladen, im Quellprojekt aufnehmen, prüfen und neu bauen.</p>
    {others.length > 0 && <p>Mit dabei, weil es gebraucht wird: {others.map((item) => item.name).join(', ')}.</p>}
    {off.length > 0 && <p>Auf diesem Server vorhanden und beim Einschalten mit dabei: {off.map((item) => item.name).join(', ')}.</p>}
    {missing.length > 0 && <p role="alert">Weder hier noch im Hub: {missing.map(requirementName).join(', ')}.</p>}
    <pre className="hub-code">{files.map((item) => `node scripts/add-plugin.mjs ${nameOf(item)} --sha256 ${item.sha256}${replaces(item) ? ' --replace' : ''}`).join('\n')}</pre>
    {error && <div role="alert" className="studio-error">{error}</div>}
    <div><button className={replaces(offer) ? 'btn btn-secondary' : 'btn'} type="button" disabled={busy} onClick={() => void save()}>{files.length > 1 ? `${files.length} Plugin-Dateien herunterladen` : 'Plugin-Datei herunterladen'}</button></div>
  </>;
}

export function PluginDetails({ entry, status, offer, entries, data, busy, children, onOpen, onCheck, onSwitchOff, onSubmitted }: {
  entry: Entry; status: [string, string]; offer?: Entry['hub']; entries: Entry[]; data: PluginResponse; busy: boolean; children?: React.ReactNode;
  onOpen: (id: string) => void; onCheck: () => void; onSwitchOff: () => void; onSubmitted: () => void;
}) {
  const { local, submission: review } = entry;
  const about = local ?? entry.hub!;
  const permissions = about.permissions ?? local?.manifest?.permissions;
  const canSwitch = local && !local.builtIn;
  const own = useText(canSwitch ? 'local:' + entry.id : '', async () => JSON.stringify(await pluginSource(entry.id)));
  const published = useText(offer ? 'hub:' + offer.sha256 + (review?.id || '') : '', () => loadPluginFile(offer!));
  const ownFiles = useMemo(() => filesOf(own.raw), [own.raw]);
  const hubFiles = useMemo(() => filesOf(published.raw), [published.raw]);
  const users = local?.enabled ? entries.filter((item) => item.local?.enabled && item.local.requires?.some((need) => need.plugin === entry.id)) : [];
  const author = about.author, license = about.license;
  const language = !local && entry.hub!.language;
  return <section className="studio-panel hub-detail">
    <small>{[entry.source, entry.category, language].filter(Boolean).join(' · ')}</small>
    <h2>{entry.name}</h2>
    <p>{entry.description}</p>
    <div>{[author, entry.version && `v${entry.version}`, license].filter(Boolean).join(' · ')} <span className={`studio-status ${status[0]}`}>{status[1]}</span></div>
    <code>{entry.id}</code>
    {local?.error && <div role="alert" className="studio-error">{local.error}</div>}
    {review?.reason && <p>Rückmeldung · {review.reason}</p>}
    {about.steps && about.steps.length > 0 && <aside className="hub-starter" aria-label="Erste Schritte"><div><strong>So geht es los</strong>
      <ol>{about.steps.map((step) => <li key={step}>{step}</li>)}</ol></div></aside>}
    <Pictures name={entry.name} files={local ? ownFiles : hubFiles}/>
    <h3>Abhängigkeiten</h3>
    {!about.requires?.length && !about.services?.length ? <p>Keine. Das Plugin bringt alles mit, was es braucht.</p> : <div className="bundle-rows">
      {about.requires?.map((need) => {
        const met = isMet(need, data);
        const helper = entries.find((item) => item.id === need.plugin);
        const text = met ? '' : !helper ? 'Weder auf diesem Server noch im Hub.' : !local ? (helper.local ? 'Auf diesem Server vorhanden, noch aus.' : 'Im Hub, wird mit aufgenommen.')
          : helper.local ? (local.enabled ? 'Auf diesem Server vorhanden, noch aus.' : 'Wird beim Einschalten mit eingeschaltet.') : 'Im Hub, aber noch nicht auf diesem Server.';
        return <div key={need.type + need.capability} className="bundle-row" style={{ flexWrap: 'wrap' }}>
          <div className="bundle-row-main" style={{ flexBasis: '16rem' }}><div className="bundle-row-name">{helper?.name || requirementName(need)}</div>
            <div className="bundle-row-message">{helper && requirementName(need) + '. '}{text}{helper && <> <button type="button" className="hub-link" onClick={() => onOpen(helper.id)}>Ansehen</button></>}</div></div>
          <span className="studio-status is-info">erforderlich</span>
          <span className={`studio-status ${met ? 'is-live' : met === false ? 'is-draft' : 'is-muted'}`}>{met ? 'Vorhanden' : helper?.local && !helper.local.enabled ? 'Ausgeschaltet' : met === false ? 'Fehlt' : 'Nicht geprüft'}</span>
        </div>;
      })}
      <Services services={about.services} ask={Boolean(local?.enabled)}/>
    </div>}
    {users.length > 0 && <p>Wird gebraucht von: {users.map((item) => item.name).join(', ')}.</p>}
    {about.provides && about.provides.length > 0 && <><h3>Paketinhalt</h3><div className="bundle-rows">{about.provides.map((item) =>
      <div key={item} className="bundle-row"><div className="bundle-row-main">{item}</div><span className="studio-status is-live">enthalten</span></div>)}</div></>}
    <h3>Rechte</h3>
    {!permissions ? <p>Das Plugin macht keine Angaben zu seinen Rechten.</p>
      : permissions.length ? <ul>{permissions.map((right) => <li key={right}>{PERMISSIONS[right] || right}</li>)}</ul> : <p>Keine besonderen Rechte.</p>}
    {!local?.builtIn && <p>Das sind Angaben des Plugins. Technisch läuft es als Teil des Servers und kann auf alles zugreifen, worauf der Server zugreift.</p>}
    {ownFiles.length > 0 && <details><summary>Quelltext auf diesem Server</summary><Source files={ownFiles}/></details>}
    {canSwitch && <div className="studio-actions">
      {local.enabled
        ? <button className="btn btn-secondary" type="button" disabled={busy} onClick={onSwitchOff}><Power size={15}/> Ausschalten</button>
        : <button className="btn" type="button" disabled={busy} onClick={onCheck}>Einschalten prüfen <ArrowRight size={16}/></button>}
      {local.enabled && local.openAt && <Link className="btn btn-secondary" to={local.openAt}>Einrichten und benutzen</Link>}
    </div>}
    {local?.fromEnvironment && <p>In der Serverumgebung fest eingetragen (FORM_BUILDER_PLUGINS). Nach einem Neustart ist es wieder an.</p>}
    {local?.builtIn && <p>Teil der Anwendung, immer verfügbar.</p>}
    {offer && <>
      <h3>{local ? `Version ${offer.version} im Hub` : 'Quelltext'}</h3>
      {published.error ? <div role="alert" className="studio-error">{published.error}</div> : !published.raw && <p>Datei wird geprüft …</p>}
      <Source files={hubFiles}/>
      {published.raw && (!review || review.status === 'approved') && <TakeOver entry={entry} offer={offer} entries={entries} data={data} raw={published.raw}/>}
    </>}
    {children}
    {canSwitch && <PluginSubmission key={entry.id} plugin={local} entries={entries} onSubmitted={onSubmitted}/>}
  </section>;
}
