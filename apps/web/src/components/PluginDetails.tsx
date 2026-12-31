import { t } from 'core';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Power } from 'lucide-react';
import { Link } from 'react-router-dom';
import { checkService, installPlan, isMet, loadPluginFile, PERMISSIONS, pluginSource, requirementName, saveFile, serviceOf, stepsFor,
  type Entry, type HubPlugin, type PluginFile, type PluginResponse, type ServiceState, type Step } from '../integration/plugins';
import PluginSettingsHost from './PluginSettingsHost';
import { PluginSubmission } from './PluginSubmission';
import PluginViews from './PluginViews';

const SERVICE_STATE: Record<ServiceState, [string, string]> = { ready: ['is-live', t('Erreichbar')], down: ['is-danger', t('Nicht erreichbar')], unchecked: ['is-muted', t('Nicht geprüft')] };

function useText(key: string, load: () => Promise<string>) {
  const [state, setState] = useState<{ key: string; raw: string; error: string }>({ key: '', raw: '', error: '' });
  useEffect(() => {
    if (!key) return;
    let active = true;
    load().then((raw) => { if (active) setState({ key, raw, error: '' }); })
      .catch((reason: unknown) => { if (active) setState({ key, raw: '', error: reason instanceof Error ? reason.message : t('Laden fehlgeschlagen.') }); });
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
  return <><h3>{t('Vorschau')}</h3><div className="hub-pictures">{pictures.map(({ path, content }, index) =>
    <img key={path} alt={t('{name}, Bild {index}', { name, index: index + 1 })} src={`data:image/png;base64,${content}`}/>)}</div></>;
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
        <div className="bundle-row-message">{text || t('Eigener Dienst außerhalb von onEHR.')}</div></div>
      <span className="studio-status is-info">{t('Dienst')}</span><span className={`studio-status ${tone}`}>{label}</span>
    </div>;
  })}</>;
}

/** What the click will do, before any plugin code runs. The counterpart of BundleImportDialog. */
export function PluginSwitchDialog({ entry, update, entries, data, busy, error, onConfirm, onClose }: {
  entry: Entry; update: boolean; entries: Entry[]; data: PluginResponse; busy: boolean; error: string; onConfirm: (steps: Step[]) => void; onClose: () => void;
}) {
  const { steps, missing, elsewhere } = stepsFor(entry, entries, data, update);
  const absent = [...missing.map(requirementName), ...elsewhere.map((item) => t('{name} (in einem anderen Hub, noch nicht auf diesem Server)', { name: item.name }))];
  const facts = ({ entry: item, install }: Step) => install ?? item.local!;
  const services = steps.flatMap((step) => (facts(step).services || []).map(serviceOf));
  const verb = update ? t('aktualisieren') : steps.some((step) => step.install) ? t('installieren') : t('einschalten');
  const effect = ({ install, turnOn }: Step) => !install ? t('wird eingeschaltet') : turnOn ? t('wird installiert und eingeschaltet') : t('wird aktualisiert');
  return <div role="presentation" className="bundle-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div role="dialog" aria-modal="true" aria-labelledby="plugin-switch-title" className="bundle-dialog">
      <div className="studio-panel-head"><h2 id="plugin-switch-title">{steps.length > 1 ? 'Plugins' : t('Plugin')} {verb}</h2>
        <small>{entry.name} <span className="bundle-version">{update && `${entry.version} → `}{facts(steps[steps.length - 1]).version}</span></small></div>
      <div className="bundle-dialog-body">
        <section aria-label="Plugins"><h4 className="bundle-group-title">{t('Plugins (')}{steps.length})</h4><div className="bundle-rows">{steps.map((step) => {
          const rights = facts(step).permissions;
          return <div key={step.entry.id} className="bundle-row" style={{ flexWrap: 'wrap' }}><div className="bundle-row-main" style={{ flexBasis: '14rem' }}><div className="bundle-row-name">{step.entry.name}</div>
            <div className="bundle-row-message">{step.entry !== entry && t('Abhängigkeit. ')}{!rights ? t('Macht keine Angaben zu seinen Rechten.') : rights.length ? t('Rechte: ') + rights.map((right) => PERMISSIONS[right] || right).join(', ') : t('Keine besonderen Rechte.')}</div></div>
            <span className="studio-status is-live">{effect(step)}</span></div>;
        })}</div></section>
        {services.length > 0 && <section aria-label={t('Dienste')}><h4 className="bundle-group-title">{t('Dienste')}</h4><div className="bundle-rows">{services.map(({ name, text }) =>
          <div key={name} className="bundle-row"><div className="bundle-row-main"><div className="bundle-row-name">{name}</div>{text && <div className="bundle-row-message">{text}</div>}</div>
            <span className="studio-status is-muted">{t('nicht enthalten')}</span></div>)}</div></section>}
        {absent.length > 0 && <div role="alert" className="studio-error">{t('Fehlt hier:')} {absent.join(', ')}{t('. Es geht trotzdem, das Plugin arbeitet aber erst mit der Abhängigkeit.')}</div>}
        <div className="studio-muted" style={{ fontSize: '.78rem' }}>{t('Plugins laufen als Teil des Servers. Technisch können sie auf alles zugreifen, worauf der Server zugreift, auch auf Patientendaten.')}</div>
      </div>
      <div className="bundle-dialog-foot">{error && <span role="alert" className="studio-error">{error}</span>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{t('Abbrechen')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => onConfirm(steps)}>{busy ? t('Bitte warten …') : t('Rechte bestätigen und {verb}', { verb })}</button></div>
    </div>
  </div>;
}

/** Whether the plugin has a part that has to be built into the web app. */
const hasFrontend = (files: PluginFile[]) => {
  try { return Boolean(JSON.parse(files.find((file) => file.path === 'package.json')!.content).exports?.['./frontend']); } catch { return false; }
};

/** The ways from a hub into onEHR: a click for the local hub, the review for others, the next image for the rest. */
function Obtain({ entry, offer, busy, raw, files, onCheck, onAdopt, children }: {
  entry: Entry; offer: HubPlugin; busy: boolean; raw: string; files: PluginFile[]; onCheck: () => void; onAdopt: (offer: HubPlugin, raw: string) => void; children: React.ReactNode;
}) {
  if (hasFrontend(files)) return <><p>{t('Dieses Plugin bringt eigene Oberfläche mit. Es kommt deshalb nur mit dem nächsten Image.')}</p>{children}</>;
  return <>
    {offer.id
      ? <div className="studio-actions"><button className="btn" type="button" disabled={busy} onClick={onCheck}>{entry.local ? t('Update prüfen') : t('Installieren prüfen')} <ArrowRight size={16}/></button></div>
      : <><p>{t('Dieses Plugin kommt aus einem anderen Hub. Vor dem Installieren wird es hier geprüft und freigegeben.')}</p>
        <div className="studio-actions"><button className="btn" type="button" disabled={busy} onClick={() => onAdopt(offer, raw)}>{t('Zur Prüfung übernehmen')}</button></div></>}
    <details><summary>{t('Stattdessen mit dem nächsten Image ausliefern')}</summary>{children}</details>
  </>;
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
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Download fehlgeschlagen.')); }
    finally { setBusy(false); }
  }
  return <>
    <p>{t('Herunterladen, im Quellprojekt aufnehmen, prüfen und neu bauen.')}</p>
    {others.length > 0 && <p>{t('Mit dabei, weil es gebraucht wird:')} {others.map((item) => item.name).join(', ')}.</p>}
    {off.length > 0 && <p>{t('Auf diesem Server vorhanden und beim Einschalten mit dabei:')} {off.map((item) => item.name).join(', ')}.</p>}
    {missing.length > 0 && <p role="alert">{t('Weder hier noch im Hub:')} {missing.map(requirementName).join(', ')}.</p>}
    <pre className="hub-code">{files.map((item) => `node scripts/add-plugin.mjs ${nameOf(item)} --sha256 ${item.sha256}${replaces(item) ? ' --replace' : ''}`).join('\n')}</pre>
    {error && <div role="alert" className="studio-error">{error}</div>}
    <div><button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void save()}>{files.length > 1 ? t('{count} Plugin-Dateien herunterladen', { count: files.length }) : t('Plugin-Datei herunterladen')}</button></div>
  </>;
}

export function PluginDetails({ entry, status, offer, entries, data, busy, children, onOpen, onCheck, onSwitchOff, onRemove, onAdopt, onSubmitted }: {
  entry: Entry; status: [string, string]; offer?: Entry['hub']; entries: Entry[]; data: PluginResponse; busy: boolean; children?: React.ReactNode;
  onOpen: (id: string) => void; onCheck: (update: boolean) => void; onSwitchOff: () => void; onRemove: () => void;
  onAdopt: (offer: HubPlugin, raw: string) => void; onSubmitted: () => void;
}) {
  const { local, submission: review } = entry;
  const [settingsSaved, countSave] = useState(0);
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
    <small>{[entry.source, t(entry.category), language].filter(Boolean).join(' · ')}</small>
    <h2>{entry.name}</h2>
    <p>{entry.description}</p>
    <div>{[author, entry.version && `v${entry.version}`, license].filter(Boolean).join(' · ')} <span className={`studio-status ${status[0]}`}>{status[1]}</span></div>
    <code>{entry.id}</code>
    {local?.error && <div role="alert" className="studio-error">{local.error}</div>}
    {review?.reason && <p>{t('Rückmeldung ·')} {review.reason}</p>}
    {local?.enabled && local.manifest && <>
      {/* Drawn anew after saving: a status like "server does not answer" depends on the settings. */}
      <PluginViews key={settingsSaved} slot="plugin" pluginId={local.manifest.id}/>
      <PluginSettingsHost pluginId={local.manifest.id} title={t('Einstellungen')} onSaved={() => countSave((count) => count + 1)}/>
    </>}
    {about.steps && about.steps.length > 0 && <aside className="hub-starter" aria-label={t('Erste Schritte')}><div><strong>{t('So geht es los')}</strong>
      <ol>{about.steps.map((step) => <li key={step}>{step}</li>)}</ol></div></aside>}
    <Pictures name={entry.name} files={local ? ownFiles : hubFiles}/>
    <h3>{t('Abhängigkeiten')}</h3>
    {!about.requires?.length && !about.services?.length ? <p>{t('Keine. Das Plugin bringt alles mit, was es braucht.')}</p> : <div className="bundle-rows">
      {about.requires?.map((need) => {
        const met = isMet(need, data);
        const helper = entries.find((item) => item.id === need.plugin);
        const text = met ? '' : !helper ? t('Weder auf diesem Server noch im Hub.') : !local ? (helper.local ? t('Auf diesem Server vorhanden, wird mit eingeschaltet.') : helper.hub?.id ? t('Im Hub, wird mit installiert.') : t('In einem anderen Hub.'))
          : helper.local ? (local.enabled ? t('Auf diesem Server vorhanden, noch aus.') : t('Wird beim Einschalten mit eingeschaltet.')) : helper.hub?.id && !local.enabled ? t('Im Hub, wird beim Einschalten mit installiert.') : t('Im Hub, aber noch nicht auf diesem Server.');
        return <div key={need.type + need.capability} className="bundle-row" style={{ flexWrap: 'wrap' }}>
          <div className="bundle-row-main" style={{ flexBasis: '16rem' }}><div className="bundle-row-name">{helper?.name || requirementName(need)}</div>
            <div className="bundle-row-message">{helper && requirementName(need) + '. '}{text}{helper && <> <button type="button" className="hub-link" onClick={() => onOpen(helper.id)}>{t('Ansehen')}</button></>}</div></div>
          <span className="studio-status is-info">{t('erforderlich')}</span>
          <span className={`studio-status ${met ? 'is-live' : met === false ? 'is-draft' : 'is-muted'}`}>{met ? t('Vorhanden') : helper?.local && !helper.local.enabled ? t('Ausgeschaltet') : met === false ? t('Fehlt') : t('Nicht geprüft')}</span>
        </div>;
      })}
      <Services services={about.services} ask={Boolean(local?.enabled)}/>
    </div>}
    {users.length > 0 && <p>{t('Wird gebraucht von:')} {users.map((item) => item.name).join(', ')}.</p>}
    {about.provides && about.provides.length > 0 && <><h3>{t('Paketinhalt')}</h3><div className="bundle-rows">{about.provides.map((item) =>
      <div key={item} className="bundle-row"><div className="bundle-row-main">{item}</div><span className="studio-status is-live">{t('enthalten')}</span></div>)}</div></>}
    <h3>{t('Rechte')}</h3>
    {!permissions ? <p>{t('Das Plugin macht keine Angaben zu seinen Rechten.')}</p>
      : permissions.length ? <ul>{permissions.map((right) => <li key={right}>{PERMISSIONS[right] || right}</li>)}</ul> : <p>{t('Keine besonderen Rechte.')}</p>}
    {!local?.builtIn && <p>{t('Das sind Angaben des Plugins. Technisch läuft es als Teil des Servers und kann auf alles zugreifen, worauf der Server zugreift.')}</p>}
    {ownFiles.length > 0 && <details><summary>{t('Quelltext auf diesem Server')}</summary><Source files={ownFiles}/></details>}
    {canSwitch && <div className="studio-actions">
      {local.enabled
        ? <button className="btn btn-secondary" type="button" disabled={busy || Boolean(local.requiredByConnection)} onClick={onSwitchOff}><Power size={15}/> {t('Ausschalten')}</button>
        : <button className="btn" type="button" disabled={busy} onClick={() => onCheck(false)}>{t('Einschalten prüfen')} <ArrowRight size={16}/></button>}
      {local.fromHub && !local.enabled && <button className="btn btn-secondary" type="button" disabled={busy} onClick={onRemove}>{t('Entfernen')}</button>}
      {local.enabled && local.openAt && <Link className="btn btn-secondary" to={local.openAt}>{t('Einrichten und benutzen')}</Link>}
    </div>}
    {local?.requiredByConnection && <p>{t('Die Systemverbindung „')}{local.requiredByConnection}{t('“ meldet sich darüber an. Deshalb ist es immer an und lässt sich erst ausschalten, wenn die Verbindung umgestellt ist.')}</p>}
    {local?.fromEnvironment && <p>{t('In der Serverumgebung fest eingetragen (FORM_BUILDER_PLUGINS). Nach einem Neustart ist es wieder an.')}</p>}
    {local?.builtIn && <p>{t('Teil der Anwendung, immer verfügbar.')}</p>}
    {offer && <>
      <h3>{local ? t('Version {version} im Hub', { version: offer.version }) : t('Quelltext')}</h3>
      {published.error ? <div role="alert" className="studio-error">{published.error}</div> : !published.raw && <p>{t('Datei wird geprüft …')}</p>}
      <Source files={hubFiles}/>
      {published.raw && !review && <><h3>{local ? t('Aktualisieren') : t('Installieren')}</h3>
        <Obtain entry={entry} offer={offer} busy={busy} raw={published.raw} files={hubFiles} onCheck={() => onCheck(Boolean(local))} onAdopt={onAdopt}>
          <TakeOver entry={entry} offer={offer} entries={entries} data={data} raw={published.raw}/></Obtain></>}
      {review?.status === 'approved' && <div className="studio-actions"><button className="btn btn-secondary" type="button" onClick={() => onOpen(review.packageName)}>{t('Im Katalog öffnen')}</button></div>}
    </>}
    {children}
    {canSwitch && <PluginSubmission key={entry.id} plugin={local} entries={entries} onSubmitted={onSubmitted}/>}
  </section>;
}
