import { t } from 'core';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight, CircleAlert, CircleCheck, LayoutPanelTop, LoaderCircle, MessageSquareCode, Play, RefreshCw, Search, Square, Unlink, Waypoints, X } from 'lucide-react';
import type { ConnectionMapping, MappingOverview, MappingRun } from 'core';
import { useAuth } from '../../components/authState';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { bandPath, buildMap, connected, layoutMap, type Box, type MapFilter, type MapSource, type MapTemplate } from './mapModel';
import { cancelProbe, followProbe, loadMappingOverview, messageOf, startProbe } from './mappingApi';
import { OutcomeMeter, SystemBadge } from './parts';
import { TEST_NOTICE } from './probeSteps';
import { formNames, resourceIcon, segmentTitle, templateTitle, versionOf } from './titles';
import '../studio.css';
import './mappings.css';

const FILTERS: Array<[MapFilter, string]> = [
  ['all', t('Alle')], ['forms', t('In Formularen')], ['losses', t('Formularfelder gehen verloren')], ['unchecked', t('Noch nicht geprüft')], ['no-target', t('Kein Ziel in FHIR')],
];
/** After this many failures in a row it is the system that does not work, not a single template. */
const GIVE_UP_AFTER = 3;
const at = ({ y, height }: Box): CSSProperties => ({ '--y': `${y}px`, '--h': `${height}px` }) as CSSProperties;

function SourceNode({ source, box, className, onEnter, onPick }: { source: MapSource; box: Box; className: string; onEnter: () => void; onPick: () => void }) {
  const complete = source.arrives && source.arrives.count === source.arrives.of;
  return <li className={`map-node map-source is-${source.kind} ${className}`} style={at(box)} onMouseEnter={onEnter}>
    <button type="button" onClick={onPick} onFocus={onEnter} title={t('Nur zeigen, was mit „{title}“ zusammenhängt', { title: source.title })}>
      <span className="map-icon">{source.kind === 'form' ? <LayoutPanelTop size={15} /> : <MessageSquareCode size={15} />}</span>
      <span className="map-text">
        <strong>{source.title}</strong>
        {source.kind === 'message' ? <small>HL7v2 · {source.detail}</small>
          : source.arrives ? <small className={complete ? 'is-ok' : 'is-warn'}>{complete ? <CircleCheck size={12} /> : <CircleAlert size={12} />}{source.draft && t('Entwurf · ')}{t('{count} von {total} kommen an', { count: source.arrives.count, total: source.arrives.of })}</small>
            : <small>{source.draft && t('Entwurf · ')}{source.hasTarget ? t('noch nicht geprüft') : t('kein Ziel in FHIR')}</small>}
      </span>
    </button>
  </li>;
}

function TemplateState({ template, running }: { template: MapTemplate; running: boolean }) {
  if (running) return <span className="map-state"><LoaderCircle size={14} className="is-spinning" /> {t('wird geprüft')}</span>;
  if (!template.resourceType) return <span className="map-state" title={template.mappedVersion && t('{mappedVersion} hat ein Mapping', { mappedVersion: template.mappedVersion })}>{template.planned ? t('{planned} Ziele geplant', { planned: template.planned })
    : template.mappedVersion ? t('nur {versionOf} ist umgesetzt', { versionOf: versionOf(template.mappedVersion) }) : t('noch kein Mapping')}</span>;
  if (!template.run) return <span className="map-state">{template.mapping?.target.type.startsWith('persistent') ? t('Stammdaten, nicht prüfbar') : t('noch nicht geprüft')}</span>;
  const { arrives, unclear, lost, untested } = template.run.counts;
  return <span className="map-state is-tested">
    <OutcomeMeter counts={template.run.counts} />
    <small>{template.run.outdated && <em>{t('veraltet ·')} </em>}{t('{count} von {total} Feldern', { count: arrives, total: arrives + unclear + lost + untested })}</small>
  </span>;
}

function OtherMappings({ mappings }: { mappings: ConnectionMapping[] }) {
  const byProtocol = [...new Set(mappings.map(({ source }) => source.protocol))].sort((a, b) => b.localeCompare(a));
  return <details className="studio-panel map-others">
    <summary><ChevronRight size={15} /> {t('Umsetzungen an openEHR vorbei')} <span>{mappings.length}</span></summary>
    {byProtocol.map((protocol) => <div key={protocol}>
      <h3>{protocol} → FHIR</h3>
      <ul>{mappings.filter(({ source }) => source.protocol === protocol).map((mapping) => <li key={mapping.id} className={`studio-chip${mapping.active ? '' : ' is-off'}`}>
        {mapping.source.type}{protocol === 'HL7v2' && <small>{segmentTitle(mapping.source.type)}</small>}
        {mapping.target.type !== mapping.source.type && <><ArrowRight size={12} /> {mapping.target.type}</>}{!mapping.active && <small>{t('abgeschaltet')}</small>}
      </li>)}</ul>
    </div>)}
  </details>;
}

/** Everything that flows from forms and messages through openEHR templates into FHIR, on one page. */
export default function MappingMap() {
  useDocumentTitle(t('FHIR-Mappings'));
  const { permissions } = useAuth();
  const { ask, dialog } = useConfirmation();
  const [overview, setOverview] = useState<MappingOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MapFilter>('all');
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [batch, setBatch] = useState<{ done: number; of: number; run: MappingRun } | null>(null);
  const [failures, setFailures] = useState<{ runs: MappingRun[]; gaveUp: boolean } | null>(null);
  const stopBatch = useRef<AbortController | null>(null);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try { setOverview(await loadMappingOverview(refresh)); setError(''); } catch (reason) { setError(messageOf(reason)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); return () => stopBatch.current?.abort(); }, [load]);

  const model = useMemo(() => (overview ? buildMap(overview, { query, filter }) : null), [overview, query, filter]);
  const layout = useMemo(() => (model ? layoutMap(model) : null), [model]);
  const focus = hovered ?? pinned;
  const active = useMemo(() => (layout && focus ? connected(focus, layout.bands) : null), [layout, focus]);
  const stateOf = (id: string): string => (active ? (active.has(id) ? 'is-on' : 'is-off') : '');
  const pin = (id: string) => setPinned((current) => (current === id ? null : id));
  const pinnedTitle = pinned && model && (model.sources.find(({ id }) => id === pinned)?.title ?? model.groups.find(({ resourceType }) => resourceType === pinned)?.title);

  const unchecked = useMemo(() => (overview ? buildMap(overview, { filter: 'unchecked' }).groups.flatMap(({ templates }) => templates) : []), [overview]);
  const checkAll = async () => {
    if (!overview || !await ask(t('{count} Templates nacheinander auf „{name}“ prüfen. {TEST_NOTICE} Die Seite muss dabei offen bleiben.', { count: unchecked.length, name: overview.system.name, TEST_NOTICE }), t('Alle prüfen'))) return;
    const control = new AbortController();
    stopBatch.current = control;
    const failed: MappingRun[] = [];
    let inARow = 0;
    setFailures(null);
    try {
      for (const [index, { templateId }] of unchecked.entries()) {
        if (control.signal.aborted || inARow === GIVE_UP_AFTER) break;
        const show = (run: MappingRun) => setBatch({ done: index, of: unchecked.length, run });
        const run = await startProbe(templateId);
        show(run);
        const ended = await followProbe(run, show, control.signal);
        inARow = ended.status === 'failed' ? inARow + 1 : 0;
        if (ended.status === 'failed' || (ended.finishedAt && ended.remaining)) failed.push(ended);
        setOverview(await loadMappingOverview());
      }
    } catch (reason) { setError(messageOf(reason)); } finally {
      setBatch(null); stopBatch.current = null;
      if (failed.length) setFailures({ runs: failed, gaveUp: inARow === GIVE_UP_AFTER });
    }
  };
  const stopChecking = async () => {
    stopBatch.current?.abort();
    if (batch) await cancelProbe(batch.run.id).catch((reason: unknown) => setError(messageOf(reason)));
  };

  const { system } = overview ?? {};
  const mayConfigure = permissions.includes('system.configure');
  const toSettings = mayConfigure && <Link className="btn btn-secondary" to="/config">{t('Zu den Einstellungen')}</Link>;
  // Without the list nobody knows what becomes of anything. That is not the same as "it goes nowhere".
  const unknown = overview?.mappings.length === 0 ? system?.problem : undefined;
  return <div className="studio-page mapping-page">
    <div className="studio-head">
      <div><h1>{t('FHIR-Mappings')}</h1><p>{t('Was Formulare speichern, und wo es in FHIR landet.')}</p></div>
      <div className="studio-actions">
        {system && <SystemBadge system={system} />}
        <button className="btn btn-secondary" onClick={() => void load(true)} disabled={loading}><RefreshCw size={15} className={loading ? 'is-spinning' : undefined} /> {t('Aktualisieren')}</button>
      </div>
    </div>

    {error && <div className="studio-error" role="alert">{error}</div>}
    {system?.problem && !unknown && <div className="mapping-hint is-warn" role="status"><CircleAlert size={17} /><p>{system.problem.message}</p></div>}
    {overview?.templatesProblem && <div className="mapping-hint is-warn" role="status"><CircleAlert size={17} /><p>{overview.templatesProblem.message}</p></div>}

    {failures && !batch && <div className="mapping-hint is-warn" role="status">
      <CircleAlert size={17} />
      <div className="mapping-failures">
        <strong>{failures.runs.length === 1 ? t('Ein Probelauf hat') : t('{count} Probeläufe haben', { count: failures.runs.length })} {t('nicht geklappt.')}</strong>{failures.gaveUp && t(' Nach drei Fehlschlägen hintereinander wurde angehalten.')}
        <ul>{failures.runs.map((run) => <li key={run.id}><Link to={`/mappings/${encodeURIComponent(run.templateId)}`}>{templateTitle(run.templateId)}</Link>
          {run.remaining > 0 && t(' Auf dem System liegen noch Testdokumente ({remaining}).', { remaining: run.remaining })} {run.message}</li>)}</ul>
      </div>
      <button type="button" className="mapping-close" onClick={() => setFailures(null)} aria-label={t('Meldung schließen')}><X size={15} /></button>
    </div>}

    {batch ? <div className="mapping-hint is-running" role="status">
      <LoaderCircle size={17} className="is-spinning" />
      <p><strong>{templateTitle(batch.run.templateId)}</strong> {t('wird geprüft, {count} von {total}.', { count: batch.done + 1, total: batch.of })}<span className="mapping-progress"><span style={{ width: `${(batch.done / batch.of) * 100}%` }} /></span></p>
      <button className="btn btn-secondary" onClick={() => void stopChecking()}><Square size={13} /> {t('Anhalten')}</button>
    </div> : unchecked.length > 0 && <div className="mapping-hint">
      <Waypoints size={17} />
      <p><strong>{unchecked.length} {unchecked.length === 1 ? t('Template ist') : t('Templates sind')} {t('noch nicht geprüft.')}</strong> {t('Erst ein Probelauf zeigt, welches Feld wo in FHIR ankommt.')}{system?.purpose !== 'test'
        && <> {t('Er läuft nur auf Testsystemen. Ob „')}{system?.name}{t('“ eines ist, steht unter')} {mayConfigure ? <Link to="/config">{t('Einstellungen')}</Link> : t('Einstellungen')}{t(', Verbindungen.')}</>}</p>
      {system?.purpose === 'test' && <button className="btn" onClick={() => void checkAll()}><Play size={14} /> {t('Alle prüfen')}</button>}
    </div>}

    {unknown ? <section className="studio-panel studio-empty map-unknown" role="status">
      <Unlink size={34} />
      <h2>{t('Was „')}{system?.name}{t('“ in FHIR umwandelt, ist nicht bekannt')}</h2>
      <p>{unknown.message}</p>
      {toSettings}
    </section> : <section className="studio-panel map-panel" aria-label={t('Landkarte der Mappings')}>
      <div className="studio-panel-head map-toolbar">
        <div className="mapping-filters" role="group" aria-label={t('Anzeigen')}>{FILTERS.map(([key, title]) => (key === 'all' || model?.counts[key] || filter === key) && <button
          key={key} type="button" aria-pressed={filter === key} onClick={() => { setFilter(key); setPinned(null); }}>{title}<span>{model?.counts[key] ?? 0}</span></button>)}</div>
        <label className="studio-search"><Search size={14} /><input type="search" aria-label={t('Mappings durchsuchen')} placeholder={t('Blutdruck, Condition, OBX, 8480-6 …')} value={query} onChange={(event) => { setQuery(event.target.value); setPinned(null); }} /></label>
      </div>
      {!model || !layout ? <div className="studio-empty">{loading ? t('Lädt …') : t('Keine Daten.')}</div>
        : model.groups.length === 0 ? <div className="studio-empty"><Waypoints size={34} /><div>{query ? t('Nichts passt zu „{query}“.', { query }) : t('Hier gibt es gerade nichts.')}</div></div>
          : <div className="map-canvas" onMouseLeave={() => setHovered(null)}>
            <div className="map-lanes">
              <h2>{t('Quelle')}</h2><span /><h2>{t('openEHR-Template')}</h2><span /><h2>FHIR</h2>
            </div>
            {pinnedTitle && <button type="button" className="map-pinned" onClick={() => setPinned(null)}>{t('Nur „')}{pinnedTitle}{t('“')} <X size={13} /></button>}
            <div className={`map-flow${active ? ' is-focused' : ''}`} style={{ '--height': `${layout.height}px` } as CSSProperties}>
              <ul className="map-lane" aria-label={t('Formulare und Nachrichten')}>{model.sources.map((source) => <SourceNode key={source.id} source={source} box={layout.sources.get(source.id)!}
                className={stateOf(source.id)} onEnter={() => setHovered(source.id)} onPick={() => pin(source.id)} />)}</ul>
              <svg className="map-bands" viewBox={`0 0 100 ${layout.height}`} preserveAspectRatio="none" aria-hidden="true">
                {layout.bands.filter(({ kind }) => kind !== 'fhir').map((band) => <path key={band.id} d={bandPath(band)} className={`is-${band.kind} ${stateOf(band.id)}`} />)}
              </svg>
              <div className="map-lane map-templates">{model.groups.map((group) => <section key={group.resourceType ?? '-'} aria-label={group.title}>
                <h3 className="map-group-title">{group.title}{group.resourceType && <code>{group.resourceType}</code>}</h3>
                <ul>{group.templates.map((template) => <li key={template.templateId} className={`map-node ${stateOf(template.templateId)}`} style={at(layout.templates.get(template.templateId)!)} onMouseEnter={() => setHovered(template.templateId)}>
                  <Link to={`/mappings/${encodeURIComponent(template.templateId)}`} className="map-template" onFocus={() => setHovered(template.templateId)} onBlur={() => setHovered(null)}>
                    <span className="map-text"><strong>{template.title}</strong>{template.foundBy ? <small className="is-found">{template.foundBy}</small> : <code>{template.templateId}</code>}
                      {template.forms.length > 0 && <small className="map-inline"><LayoutPanelTop size={12} />{formNames(template.forms).join(', ')}</small>}</span>
                    <TemplateState template={template} running={batch?.run.templateId === template.templateId} />
                    <ChevronRight size={15} className="map-open" />
                  </Link>
                </li>)}</ul>
              </section>)}</div>
              <svg className="map-bands" viewBox={`0 0 100 ${layout.height}`} preserveAspectRatio="none" aria-hidden="true">
                <defs><linearGradient id="map-to-fhir"><stop offset="0" stopColor="#6155d9" /><stop offset="1" stopColor="#2b74d8" /></linearGradient></defs>
                {layout.bands.filter(({ kind }) => kind === 'fhir').map((band) => {
                  const tested = model.groups.some(({ templates }) => templates.some(({ templateId, run }) => templateId === band.from && run));
                  return <path key={band.id} d={bandPath(band)} className={`${tested ? 'is-fhir' : 'is-unchecked'} ${batch?.run.templateId === band.from ? 'is-running' : ''} ${stateOf(band.id)}`} />;
                })}
              </svg>
              <ul className="map-lane" aria-label={t('FHIR-Ressourcen')}>{model.groups.map(({ resourceType, title, templates }) => {
                const Icon = resourceType === null ? Unlink : resourceIcon(resourceType);
                return <li key={resourceType ?? '-'} className={`map-node map-resource${resourceType === null ? ' is-missing' : ''} ${resourceType ? stateOf(resourceType) : active ? 'is-off' : ''}`} style={at(layout.resources.get(resourceType)!)} onMouseEnter={() => setHovered(resourceType)}>
                  <button type="button" disabled={resourceType === null} onClick={() => resourceType && pin(resourceType)} onFocus={() => setHovered(resourceType)}>
                    <span className="map-icon"><Icon size={17} /></span>
                    <span className="map-text"><strong>{title}</strong>{resourceType ? <code>{resourceType}</code> : <small>{templates.length === 1 ? t('Dieses Template bleibt') : t('Diese Templates bleiben')} {t('in openEHR')}</small>}</span>
                  </button>
                </li>;
              })}</ul>
            </div>
          </div>}
    </section>}

    {model && model.others.length > 0 && <OtherMappings mappings={model.others} />}
    {dialog}
  </div>;
}
