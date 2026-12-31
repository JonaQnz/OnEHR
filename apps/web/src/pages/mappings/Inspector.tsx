import { t } from 'core';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Copy, LayoutPanelTop, TrendingDown, TrendingUp, X } from 'lucide-react';
import {
  describeFhirPath, fhirElementOf, fhirPlaceOf, fhirResourceLabel,
  type ConnectionMapping, type MappingField, type MappingReason, type MappingTarget, type MappingTemplateDetail,
} from 'core';
import { readConditions, type NamedPlace } from './conditions';
import { DesignedForm } from './designedForm';
import type { FlowSelection } from './FieldFlow';
import { FLOW_FILTERS, mappingState, sectionOf, type FlowField } from './flowModel';
import { contentAt } from './jsonLines';
import type { TargetChange } from './mappingApi';
import { Fold, OutcomeIcon, PageLink } from './parts';
import { SampleView } from './SampleView';
import { TargetPlanner } from './TargetPlanner';
import { segmentTitle, typeTitle } from './titles';
import type { ValueTest } from './useMappingTest';
import { ValueEditor } from './ValueInput';

const HEADINGS = { arrives: t('Kommt in FHIR an'), lost: t('Geht verloren'), unclear: t('Nicht eindeutig'), untested: t('Nicht geprüft') } as const;
const REASONS: Record<MappingReason, string> = {
  'one-value': t('Das Template lässt hier nur einen einzigen Wert zu. Deshalb lässt sich nicht beweisen, welche Stelle in FHIR daraus entsteht. Möglich sind die folgenden.'),
  shared: t('Ein anderes Feld hat sich im Probelauf immer gleichzeitig geändert. Möglich sind die folgenden Stellen.'),
  unsupported: t('Für diesen Datentyp kann onEHR keinen Testwert bilden.'),
  'not-converted': t('Das Testdokument mit diesem Feld kam nicht in FHIR an.'),
  blocks: t('Achtung: Ist dieses Feld ausgefüllt, kommt das ganze Dokument nicht in FHIR an, auch alle anderen Felder nicht.'),
  refused: t('EHRbase nimmt ein Dokument mit dem Testwert für dieses Feld nicht an.'),
  'no-room': t('Der Probelauf hatte für dieses Feld keinen Platz mehr. Er schreibt nur eine begrenzte Zahl von Testdokumenten.'),
};

function explain({ outcome, result }: FlowField, detail: MappingTemplateDetail): string {
  if (result?.reason) return REASONS[result.reason];
  if (result?.onlyAlone) return t('Kommt nur an, solange andere Felder leer sind. In einem voll ausgefüllten Dokument steht an derselben Stelle der Wert eines anderen Feldes.');
  if (outcome === 'lost') return t('Das Feld war ausgefüllt, in der FHIR-Ressource taucht der Wert aber nirgends auf.');
  if (outcome === 'unclear') return t('Etwas in FHIR ändert sich mit diesem Feld, aber nicht eindeutig. Möglich sind die folgenden Stellen.');
  if (outcome === 'untested') {
    return mappingState(detail) === 'missing' ? t('„{name}“ setzt dieses Template nicht in FHIR um. Der Wert bleibt in openEHR.', { name: detail.system.name })
      : t('Ob und wo dieses Feld in FHIR ankommt, zeigt erst ein Probelauf.');
  }
  return t('Der Testwert dieses Feldes steht an dieser Stelle der FHIR-Ressource.');
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="side-copy" aria-label={label} title={label}
    onClick={() => void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined)}>
    {copied ? <Check size={13} /> : <Copy size={13} />}
  </button>;
}

/** One place in FHIR with all targets of a field that belong to it. */
function PlaceCard({ resourceType, place, targets, sample, labels }: { resourceType: string; place: string; targets: MappingTarget[]; sample?: unknown; labels: ReadonlyMap<string, FlowField> }) {
  const translations = targets.find((target) => target.translations?.some(({ values }) => values.length))?.translations;
  const missing = translations?.filter(({ values }) => values.length === 0).length ?? 0;
  const condition = targets.find(({ when }) => when)?.when;
  const values = sample ? contentAt(sample, targets.map(({ path }) => path)) : [];
  return <div className="side-place">
    <div className="side-place-head"><strong>{describeFhirPath(resourceType, place)}</strong><CopyButton text={`${resourceType}.${place}`} label={t('Pfad kopieren')} /></div>
    <code>{resourceType}.{place}</code>
    {values.length > 0 && <p className="side-value">{t('In FHIR steht:')} <q>{values.slice(0, 3).join(' · ')}</q></p>}
    {condition && <p>{t('Nur, solange „')}{labels.get(condition.flatPath)?.label ?? condition.flatPath}{t('“ auf')} {condition.options.map((option) => `„${labels.get(condition.flatPath)?.options?.find(({ code }) => code === option)?.text ?? option}“`).join(t(' oder '))} {t('steht.')}</p>}
    {translations && <>
      <table><thead><tr><th>{t('Auswahl')}</th><th>{t('wird in FHIR zu')}</th></tr></thead><tbody>
        {translations.map(({ code, text, values: becomes }) => <tr key={code} className={becomes.length ? undefined : 'is-missing'}><td>{text}</td><td>{becomes.length ? becomes.map((value) => <code key={value}>{value}</code>) : t('nichts')}</td></tr>)}
      </tbody></table>
      {missing > 0 && <p className="is-warn">{missing === 1 ? t('Eine Auswahl kommt') : t('{missing} Auswahlen kommen', { missing })} {t('nicht an.')}</p>}
    </>}
  </div>;
}

const typeOf = ({ rmType, options }: MappingField): string => (options?.length ? t('{typeTitle} mit {count} Werten', { typeTitle: typeTitle(rmType), count: options.length }) : typeTitle(rmType));

function FieldDetails({ field, fields, detail, resourceType, filled, test, saving, onPlan }: { field: FlowField } & InspectorProps) {
  const sample = detail.run?.sample?.resource;
  const labels = new Map(fields.map((candidate) => [candidate.flatPath, candidate]));
  const paths = field.result?.targets.map(({ path }) => path) ?? [];
  const blocking = field.result?.reason === 'blocks';
  const state = mappingState(detail);
  const designed = useContext(DesignedForm);
  const forms = field.forms.filter(({ id }) => id !== designed);
  return <>
    <p className={`side-outcome is-${field.outcome}${blocking ? ' is-blocking' : ''}`}><OutcomeIcon outcome={field.outcome} size={17} silent />{field.outcome === 'untested' && state === 'missing' ? t('Noch kein Mapping') : HEADINGS[field.outcome]}</p>
    <h2 tabIndex={-1}>{field.label}{field.variant && <small>{field.variant}</small>}</h2>
    <p className="side-origin">{sectionOf(field)} · {typeOf(field)}</p>
    {field.change && <p className={`side-change is-${field.change}`}>{field.change === 'new' ? <TrendingUp size={14} /> : <TrendingDown size={14} />}{field.change === 'new' ? t('Kam beim vorigen Probelauf noch nicht an.') : t('Kam beim vorigen Probelauf noch an.')}</p>}
    <p className={blocking ? 'side-alert' : undefined}>{explain(field, detail)}</p>
    {test && <ValueEditor field={field} test={test} lost={field.outcome === 'lost'} />}
    {detail.resourceType && field.places.map((place) => <PlaceCard key={place} resourceType={detail.resourceType!} place={place} sample={sample} labels={labels}
      targets={field.result?.targets.filter(({ path }) => fhirPlaceOf(path) === place) ?? []} />)}
    {resourceType && <TargetPlanner field={field} resourceType={resourceType} filled={filled} saving={saving} early={state === 'listed'} onPlan={onPlan} />}
    {forms.length > 0 && <section className="side-section"><h3><LayoutPanelTop size={14} /> {designed ? t('In anderen Formularen') : t('In Formularen')}</h3>
      <ul className="side-list">{forms.map((form) => <li key={form.id}><PageLink to={`/forms/${form.id}/builder`}>{form.name}</PageLink><small>{form.status === 'published' ? `v${form.version}` : t('Entwurf')}</small></li>)}</ul></section>}
    {sample !== undefined && paths.length > 0 && <section className="side-section"><h3>{t('So steht es in FHIR')}</h3><SampleView resource={sample} paths={paths} /></section>}
    <section className="side-section side-path"><h3>{t('openEHR-Pfad')}</h3><code>{field.flatPath}</code><CopyButton text={field.flatPath} label={t('openEHR-Pfad kopieren')} /></section>
  </>;
}

function PlaceDetails({ id, fields, detail, resourceType, named, onSelect }: { id: string } & InspectorProps) {
  const path = id.replace(/^\+/, '');
  const type = resourceType ?? '';
  const element = fhirElementOf(type, path);
  const sources = fields.filter(({ places }) => places.includes(path));
  const planned = fields.filter(({ plan }) => plan && plan.state !== 'done' && plan.targetPath === (id.startsWith('+') ? path : element?.path));
  const targets = [...new Set(sources.flatMap(({ result }) => result?.targets.map((target) => target.path) ?? []))].filter((target) => fhirPlaceOf(target) === path);
  const list = (members: FlowField[]) => <ul className="side-list">{members.map((field) => <li key={field.flatPath}>
    <button type="button" onClick={() => onSelect({ kind: 'field', id: field.flatPath })}><OutcomeIcon outcome={field.outcome} /><span>{field.label}{field.variant && ` (${field.variant})`}<small>{sectionOf(field)}</small></span></button>
  </li>)}</ul>;
  return <>
    <p className="side-outcome is-fhir">{t('Stelle in')} {type}</p>
    <h2 tabIndex={-1}>{describeFhirPath(type, path)}</h2>
    <p className="side-path"><code>{type}.{path}</code><CopyButton text={`${type}.${path}`} label={t('Pfad kopieren')} /></p>
    {element && <p>{element.required ? t('FHIR verlangt dieses Element.') : t('In FHIR freiwillig.')} {element.list ? t('Es kann mehrere Einträge aufnehmen.') : t('Es nimmt nur einen Eintrag auf.')}</p>}
    {named.some((place) => place.path === path) && <p>{t('Das Mapping nennt diese Stelle. Aus welchem Feld der Wert kommt, zeigt erst ein Probelauf.')}</p>}
    {sources.length > 0 && <section className="side-section"><h3>{sources.length === 1 ? t('Kommt aus diesem Feld') : t('Kommt aus diesen Feldern')}</h3>{list(sources)}
      {sources.length > 1 && element && !element.list && <p className="is-warn">{t('Mehrere Felder teilen sich eine Stelle. Es kommt nur einer der Werte an.')}</p>}</section>}
    {planned.length > 0 && <section className="side-section"><h3>{t('Geplant für')}</h3>{list(planned)}</section>}
    {detail.run?.sample && targets.length > 0 && <section className="side-section"><h3>{t('So steht es in FHIR')}</h3><SampleView resource={detail.run.sample.resource} paths={targets} /></section>}
  </>;
}

/** By what the connected system recognises the incoming data that a conversion is for. */
function Conditions({ mapping }: { mapping: ConnectionMapping }) {
  const { source, active, version } = mapping;
  const { recognised, others } = readConditions(mapping);
  return <div className="side-conditions">
    <h4>{t('Aus')} {source.protocol} {source.type} <small>{source.protocol === 'FHIR' ? fhirResourceLabel(source.type) : segmentTitle(source.type)}</small></h4>
    <p>{active ? t('Eingeschaltet') : t('Abgeschaltet')}{version && `, Version ${version}`}</p>
    {recognised.length > 0 && <dl>{recognised.map(({ label, values, system }) => <div key={label}>
      <dt>{label}{system && ` (${system})`}</dt><dd>{values.map((value) => <code key={value}>{value}</code>)}</dd></div>)}</dl>}
    {others.length > 0 && <p>{recognised.length ? t('Geprüft wird außerdem') : t('Geprüft wird')}: {others.join(', ')}</p>}
    {!recognised.length && !others.length && <p>{t('Keine besonderen Bedingungen.')}</p>}
  </div>;
}

const Legend = ({ icon, line, children }: { icon?: ReactNode; line?: string; children: ReactNode }) => <li>{icon ?? <span className={`legend-line is-${line}`} />}<span>{children}</span></li>;

function Overview({ detail, fields, proposing, onSelect }: InspectorProps) {
  const changed = fields.filter(({ change }) => change);
  const unexplained = detail.run?.unexplained ?? [];
  const listed = mappingState(detail) === 'listed';
  const Heading = listed ? 'h3' : 'h2';
  return <>
    {listed && <>
      <h2>{detail.mappings.length === 1 ? t('Das bestehende Mapping') : t('Die bestehenden Mappings')}</h2>
      <p>{t('Das sagt „')}{detail.system.name}{t('“ darüber:')}</p>
      {detail.mappings.map((mapping) => <Conditions key={mapping.id} mapping={mapping} />)}
    </>}
    <section className={listed ? 'side-section' : undefined}>
      <Heading>{t('So liest du das Bild')}</Heading>
      {/* Only what the picture shows. A line for "arrives" where nothing was tested would promise too much. */}
      <ul className="side-legend">
        {fields.some(FLOW_FILTERS.arrives) && <Legend line="arrives">{t('Der Wert kommt in FHIR an.')}</Legend>}
        {fields.some(FLOW_FILTERS.lost) && <Legend icon={<OutcomeIcon outcome="lost" silent />}>{t('Der Wert geht auf dem Weg verloren.')}</Legend>}
        {fields.some(FLOW_FILTERS.unclear) && <Legend line="unclear">{t('Etwas kommt an, aber nicht eindeutig.')}</Legend>}
        {fields.some(({ plan }) => plan && plan.state !== 'done') && <Legend line="planned">{t('Geplant: dorthin soll der Wert.')}</Legend>}
        {proposing && <Legend line="proposed">{t('Vorschlag von onEHR: dorthin könnte er passen.')}</Legend>}
        {fields.some(({ forms }) => forms.length) && <Legend icon={<LayoutPanelTop size={14} />}>{t('Das Feld steht in einem Formular.')}</Legend>}
      </ul>
      <p>{t('Klick auf ein Feld oder eine Stelle, um Einzelheiten zu sehen. Eine Linie vom Punkt rechts am Feld zu einem FHIR-Element plant ein Ziel.')}</p>
    </section>
    {changed.length > 0 && <section className="side-section"><h3>{t('Anders als beim Probelauf davor')}</h3><ul className="side-list">{changed.map((field) => <li key={field.flatPath}>
      <button type="button" onClick={() => onSelect({ kind: 'field', id: field.flatPath })}>{field.change === 'new' ? <TrendingUp size={14} className="is-ok" /> : <TrendingDown size={14} className="is-bad" />}<span>{field.label}<small>{field.change === 'new' ? t('kommt jetzt an') : t('kommt nicht mehr an')}</small></span></button>
    </li>)}</ul></section>}
    {unexplained.length > 0 && detail.resourceType && <Fold title={t('{value} das System selbst', { value: unexplained.length === 1 ? t('Eine Stelle füllt') : t('{count} Stellen füllt', { count: unexplained.length }) })}>
      <ul className="side-paths">{unexplained.map((path) => <li key={path}>{describeFhirPath(detail.resourceType!, path)}<code>{path}</code></li>)}</ul></Fold>}
    {!listed && detail.mappings.length > 0 && <Fold title={t('Woran eingehende Daten erkannt werden')}>{detail.mappings.map((mapping) => <Conditions key={mapping.id} mapping={mapping} />)}</Fold>}
    {detail.run?.sample && <Fold title={t('Ganze FHIR-Ressource')}><SampleView resource={detail.run.sample.resource} /></Fold>}
  </>;
}

export interface InspectorProps {
  detail: MappingTemplateDetail;
  /** What the template becomes in FHIR, or is meant to become. */
  resourceType: string | null;
  fields: FlowField[];
  /** Elements that some field already fills. */
  filled: ReadonlySet<string>;
  /** Places the mapping is known to use while nobody knows which field leads there. */
  named: readonly NamedPlace[];
  /** Whether the picture shows proposals. */
  proposing: boolean;
  selection: FlowSelection;
  /** Missing where nothing can be tested. */
  test?: ValueTest;
  saving: boolean;
  onSelect: (selection: FlowSelection) => void;
  onPlan: (change: TargetChange) => void;
}

/** Everything about what is selected in the flow; without a selection, how to read it. */
export function Inspector(props: InspectorProps) {
  const { selection, fields, resourceType, onSelect } = props;
  const side = useRef<HTMLElement>(null);
  const field = selection?.kind === 'field' ? fields.find(({ flatPath }) => flatPath === selection.id) : undefined;
  const open = Boolean(field ?? (selection?.kind === 'place' && selection.id));
  const id = selection?.id;
  // Narrow windows show the details as a drawer above the page. The keyboard has to follow it there.
  useEffect(() => {
    if (!open || !side.current || getComputedStyle(side.current).position !== 'fixed') return;
    const before = document.activeElement;
    side.current.querySelector<HTMLElement>('h2')?.focus();
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, [open, id]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onSelect(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open, onSelect]);
  return <aside ref={side} className={`studio-panel flow-side${open ? ' is-open' : ''}`} aria-label={t('Einzelheiten')}>
    {open && <button type="button" className="side-close" onClick={() => onSelect(null)} aria-label={t('Einzelheiten schließen')}><X size={16} /></button>}
    {field ? <FieldDetails key={field.flatPath} field={field} {...props} />
      : selection?.kind === 'place' ? <PlaceDetails id={selection.id} {...props} />
        : <Overview {...props} />}
    {!open && resourceType && <p className="side-foot"><a href={`https://hl7.org/fhir/R4/${resourceType.toLowerCase()}.html`} target="_blank" rel="noreferrer">{fhirResourceLabel(resourceType)} {t('in der FHIR-Dokumentation')} <ArrowRight size={12} /></a></p>}
  </aside>;
}
