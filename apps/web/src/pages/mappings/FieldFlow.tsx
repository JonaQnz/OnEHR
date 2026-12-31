import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, LayoutPanelTop, Plus, X } from 'lucide-react';
import { describeFhirPath, fhirElements, plainFhirPath, suggestFhirTargets, type FhirElement, t } from 'core';
import type { NamedPlace } from './conditions';
import { emptyElements, layoutFlow, linkPath, type FlowField, type FlowGroupRow, type FlowLayout, type FlowLink, type FlowPlace, type FlowRestRow, type FlowView, type Openness } from './flowModel';
import { OutcomeIcon } from './parts';
import { readableContent } from './testValue';
import { formNames } from './titles';
import type { ValueTest } from './useMappingTest';
import { contentAt } from './jsonLines';
import { InlineValue } from './ValueInput';

/** What the page looks at: a field of the template or a place in the resource. */
export type FlowSelection = { kind: 'field' | 'place'; id: string } | null;

const at = ({ y, height }: { y: number; height: number }): CSSProperties => ({ '--y': `${y}px`, '--h': `${height}px` }) as CSSProperties;

interface Related { rows: Set<string>; places: Set<string>; links: Set<string> }
type Focus = { kind: 'row' | 'place' | 'link'; id: string } | null;

function relatedTo(focus: Focus, { links }: FlowLayout): Related | null {
  if (!focus) return null;
  const found = links.filter((link) => (focus.kind === 'link' ? link.id === focus.id : focus.kind === 'row' ? link.row === focus.id : link.place === focus.id));
  // Which fields lead to a place that only the list names is not known. So none of them may step back.
  if (focus.kind === 'place' && !found.length) return null;
  return {
    rows: new Set([...found.map(({ row }) => row), ...(focus.kind === 'row' ? [focus.id] : [])]),
    places: new Set([...found.map(({ place }) => place), ...(focus.kind === 'place' ? [focus.id] : [])]),
    links: new Set(found.map(({ id }) => id)),
  };
}

const CHANGES = { new: [t('neu'), t('Kam beim Probelauf davor nicht an')], gone: [t('weg'), t('Kam beim Probelauf davor noch an')] } as const;

function FieldRow({ field, test, resourceType, className, planned, onSelect, onEnter, onGrab }: {
  field: FlowField; test?: ValueTest; resourceType: string | null; className: string; planned: boolean; onSelect: () => void; onEnter: () => void; onGrab?: (event: ReactPointerEvent) => void;
}) {
  // On small screens there are no lines, so the row names its target itself.
  const targets = field.places.length ? field.places : field.plan ? [field.plan.targetPath] : [];
  const used = formNames(field.forms);
  return <>
    <button type="button" className={className} onClick={onSelect} onMouseEnter={onEnter} onFocus={onEnter} data-field={field.flatPath}>
      <OutcomeIcon outcome={field.outcome} />
      <span className="flow-label" title={field.label}>{field.label}</span>
      {field.variant && <span className="flow-variant">{field.variant}</span>}
      {field.change && <span className={`flow-change is-${field.change}`} title={CHANGES[field.change][1]}>{CHANGES[field.change][0]}</span>}
      {used.length > 0 && <span className="flow-used" title={`In: ${used.join(', ')}`}><LayoutPanelTop size={13} />{used.length > 1 && used.length}</span>}
      {targets.length > 0 && <span className="flow-inline"><ArrowRight size={12} />{targets.map((path) => [describeFhirPath(resourceType ?? '', path), ...contentAt(test?.resource, [path]).slice(0, 1).map(readableContent)].join(' = ')).join(', ')}{!field.places.length && t(' (geplant)')}</span>}
    </button>
    {test && <InlineValue field={field} test={test} />}
    {onGrab && <span className="flow-port is-out" onPointerDown={onGrab} title={t('Auf ein FHIR-Element ziehen, um ein Ziel zu planen')} aria-hidden="true" />}
    {field.outcome === 'lost' && !planned && <span className={`flow-stub${field.result?.reason === 'blocks' ? ' is-blocking' : ''}`} aria-hidden="true"><X size={11} /></span>}
  </>;
}

function GroupRow({ row, onToggle, onEnter }: { row: FlowGroupRow; onToggle: () => void; onEnter: () => void }) {
  const fields = `${row.total === 1 ? t('1 Feld') : t('{count} Felder', { count: row.total })}`;
  return <button type="button" className={`flow-group${row.nested ? ' is-nested' : ''}`} title={row.key} aria-expanded={row.openness !== 'closed'} onClick={onToggle} onMouseEnter={onEnter}>
    {row.openness === 'closed' ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
    <span>{row.above && <em>{row.above}</em>}{row.title}</span>
    <small title={row.tested ? t('{arrives} von {total} kommen in FHIR an', { arrives: row.arrives, total: row.total }) : undefined}>{row.tested ? t('{arrives} von {total}', { arrives: row.arrives, total: row.total }) : fields}</small>
  </button>;
}

const restText = ({ count, lost }: FlowRestRow): string => (count === lost ? t('{count} weitere gehen verloren', { count }) : t('{count} weitere Felder', { count }));

function PlaceNode({ place, className, onSelect, onEnter }: { place: FlowPlace; className: string; onSelect: () => void; onEnter: () => void }) {
  return <div className={`flow-node flow-place ${className}`} style={at(place)} onMouseEnter={onEnter}>
    <span className="flow-port is-in" aria-hidden="true" />
    <button type="button" onClick={onSelect} onFocus={onEnter}>
      <strong title={place.label}>{place.label}</strong>
      {place.values && <q key={place.values.join()} className={place.fresh ? 'is-fresh' : undefined} title={place.values.join('\n')}>{place.values.map(readableContent).join(' · ')}</q>}
      <span>{place.state !== 'real' && <em>{place.state === 'planned' ? t('geplant') : t('Vorschlag')}</em>}{place.system && <b>{place.system}</b>}<code title={place.path}>{plainFhirPath(place.path)}</code></span>
    </button>
  </div>;
}

/** All elements of the resource while a line is being drawn, the ones that fit the field first. */
function Palette({ field, resourceType, filled, over }: { field: FlowField; resourceType: string; filled: ReadonlySet<string>; over?: string }) {
  const fitting = suggestFhirTargets(field, resourceType, 4).map(({ element }) => element);
  const rest = fhirElements(resourceType).filter((element) => !fitting.includes(element));
  const item = (element: FhirElement, fits: boolean) => <li key={element.path} data-target={element.path} className={`${fits ? 'is-fitting' : ''} ${over === element.path ? 'is-over' : ''}`}>
    <strong>{element.label}</strong>{filled.has(element.path) && <em>{t('schon belegt')}</em>}<code>{element.path}</code>
  </li>;
  return <div className="flow-palette"><div>
    <p>{t('Wohin soll „')}{field.label}{t('“?')}</p>
    <ul>{fitting.map((element) => item(element, true))}{rest.map((element) => item(element, false))}</ul>
  </div></div>;
}

interface Drag { field: FlowField; from: number; x: number; y: number; over?: string }

export interface FieldFlowProps {
  fields: FlowField[];
  resourceType: string | null;
  /** Places the mapping is known to use while nobody knows which field leads there. */
  named: readonly NamedPlace[];
  view: FlowView;
  selection: FlowSelection;
  onSelect: (selection: FlowSelection) => void;
  onOpen: (group: string, openness: Openness) => void;
  /** Missing where targets cannot be planned. */
  onPlan?: (flatPath: string, targetPath: string) => void;
  /** Marks what is about to be found out again. */
  running?: boolean;
  /** Shows the test value of every field and lets it be changed. */
  test?: ValueTest;
}

/** The fields of a template on the left, the FHIR resource on the right, and a line for every value that gets there. */
export function FieldFlow({ fields, resourceType, named, view, selection, onSelect, onOpen, onPlan, running = false, test }: FieldFlowProps) {
  const layout = useMemo(() => layoutFlow(fields, resourceType, view), [fields, resourceType, view]);
  const empty = useMemo(() => (resourceType ? emptyElements(fields, resourceType) : []), [fields, resourceType]);
  const others = useMemo(() => empty.filter(({ path }) => !named.some(({ element }) => element.path === path)), [empty, named]);
  const [hovered, setHovered] = useState<Focus>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const lines = useRef<SVGSVGElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  const selected: Focus = selection && { kind: selection.kind === 'field' ? 'row' : 'place', id: selection.id };
  const related = useMemo(() => relatedTo(hovered ?? selected, layout), [hovered, selected?.kind, selected?.id, layout]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = (set: 'rows' | 'places' | 'links', id: string): string => (!related || drag ? '' : related[set].has(id) ? 'is-on' : 'is-off');
  const select = (kind: 'field' | 'place', id: string) => onSelect(selection?.kind === kind && selection.id === id ? null : { kind, id });
  const planned = useMemo(() => new Set(layout.links.filter(({ kind }) => kind === 'planned' || kind === 'proposed').map(({ row }) => row)), [layout]);
  const filled = useMemo(() => new Set(resourceType ? fhirElements(resourceType).filter((element) => !empty.includes(element)).map(({ path }) => path) : []), [empty, resourceType]);
  const chosen = selection?.kind === 'field' ? fields.find(({ flatPath }) => flatPath === selection.id) : undefined;

  const grab = (event: ReactPointerEvent, field: FlowField, from: number) => {
    if (!onPlan || event.button !== 0) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    let over: string | undefined;
    let moved = false;
    const move = ({ clientX, clientY }: PointerEvent) => {
      moved ||= Math.hypot(clientX - start.x, clientY - start.y) > 4;
      const box = lines.current?.getBoundingClientRect();
      if (!moved || !box) return;
      const target = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-target]');
      const goal = target?.getBoundingClientRect();
      over = target?.dataset.target;
      setDrag({ field, from, over, x: goal ? 100 : Math.max(0, Math.min(100, ((clientX - box.left) / box.width) * 100)), y: (goal ? goal.top + goal.height / 2 : clientY) - box.top });
    };
    const stop = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', drop); window.removeEventListener('pointercancel', stop); window.removeEventListener('keydown', escape);
      stopDrag.current = null;
      setDrag(null);
      setHovered(null);
    };
    const drop = () => {
      stop();
      if (!moved) onSelect({ kind: 'field', id: field.flatPath });
      else if (over) { onPlan(field.flatPath, over); onSelect({ kind: 'field', id: field.flatPath }); }
    };
    const escape = ({ key }: KeyboardEvent) => { if (key === 'Escape') stop(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', drop); window.addEventListener('pointercancel', stop); window.addEventListener('keydown', escape);
    stopDrag.current = stop;
  };

  const line = (link: FlowLink) => {
    const path = linkPath(link.from, link.to);
    return <g key={link.id} className={`flow-link is-${link.kind} ${state('links', link.id)}`} onMouseEnter={() => setHovered({ kind: 'link', id: link.id })}>
      <path className="flow-hit" d={path} /><path d={path} />{link.kind === 'arrives' && <path className="flow-pulse" d={path} />}
    </g>;
  };

  const last = layout.places[layout.places.length - 1];

  return <div className={`flow-canvas${drag ? ' is-dragging' : ''}${running ? ' is-running' : ''}${test ? ' has-values' : ''}${test?.problem ? ' is-stale' : ''}`} onMouseLeave={() => setHovered(null)}>
    <div className="flow" style={{ '--height': `${layout.height}px` } as CSSProperties}>
      <div className="flow-lane flow-fields">
        {layout.rows.map((row) => <div key={row.key} className={`flow-node ${state('rows', row.key)}`} style={at(row)}>
          {row.kind === 'group' ? <GroupRow row={row} onEnter={() => setHovered(row.openness === 'closed' && row.arrives ? { kind: 'row', id: row.key } : null)} onToggle={() => onOpen(row.key, row.openness === 'closed' ? 'short' : 'closed')} />
            : row.kind === 'rest' ? <button type="button" className="flow-rest" onClick={() => onOpen(row.group, 'full')} onMouseEnter={() => setHovered(null)}><Plus size={13} />{restText(row)}</button>
              : <FieldRow field={row.field} test={test} resourceType={resourceType} planned={planned.has(row.key)} className={`flow-field is-${row.field.outcome}${selection?.kind === 'field' && selection.id === row.key ? ' is-selected' : ''}`}
                onSelect={() => select('field', row.key)} onEnter={() => setHovered({ kind: 'row', id: row.key })}
                onGrab={onPlan && resourceType ? (event) => grab(event, row.field, row.y + row.height / 2) : undefined} />}
        </div>)}
      </div>
      <svg ref={lines} className="flow-lines" viewBox={`0 0 100 ${Math.max(1, layout.height)}`} preserveAspectRatio="none" aria-hidden="true">
        {layout.links.map(line)}
        {drag && <g className="flow-link is-drawing"><path d={linkPath(drag.from, drag.y, drag.x)} /></g>}
      </svg>
      <div className="flow-lane flow-places">
        {layout.places.map((place) => <PlaceNode key={place.id} place={place} onSelect={() => select('place', place.id)} onEnter={() => setHovered({ kind: 'place', id: place.id })}
          className={`is-${place.state} ${selection?.kind === 'place' && selection.id === place.id ? 'is-selected' : ''} ${state('places', place.id)}`} />)}
        {resourceType && <div className="flow-below" style={{ marginTop: last ? last.y + last.height + 22 : 0 }}>
          {named.length > 0 && <section className="flow-named"><h3>{t('Diese Stellen nennt das Mapping')}</h3>
            <ul>{named.map(({ path, label }) => <li key={path}>
              <button type="button" className={selection?.kind === 'place' && selection.id === path ? 'is-selected' : undefined} onClick={() => select('place', path)}><strong>{label}</strong><code>{plainFhirPath(path)}</code></button>
            </li>)}</ul></section>}
          {others.length > 0 && <details className="flow-empty" open={!last && !named.length}>
            <summary><ChevronRight size={14} />{named.length ? t('Was {resourceType} sonst aufnehmen kann', { resourceType }) : last ? t('{count} Elemente bleiben leer', { count: others.length }) : t('Was {resourceType} aufnehmen kann', { resourceType })}</summary>
            <ul>{others.map((element) => <li key={element.path}>
              <button type="button" disabled={!onPlan || !chosen} onClick={() => chosen && onPlan?.(chosen.flatPath, element.path)} title={chosen ? t('Als Ziel für „{label}“ planen', { label: chosen.label }) : describeFhirPath(resourceType, element.path)}>
                <strong>{element.label}</strong>{element.required && <em>{t('Pflicht in FHIR')}</em>}<code>{element.path}</code>
              </button>
            </li>)}</ul>
          </details>}
        </div>}
        {drag && resourceType && <Palette field={drag.field} resourceType={resourceType} filled={filled} over={drag.over} />}
      </div>
    </div>
  </div>;
}
