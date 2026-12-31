import { useEffect, useState } from 'react';
import { ArrowRight, Check, ChevronRight, Search, Target, Trash2 } from 'lucide-react';
import { describeFhirPath, fhirElements, suggestFhirTargets, type FhirElement, t } from 'core';
import type { FlowField } from './flowModel';
import type { TargetChange } from './mappingApi';
import { Fold } from './parts';

const PLAN_STATES = {
  open: ['is-draft', t('noch nicht umgesetzt')], done: ['is-live', t('umgesetzt')], differs: ['is-danger', t('kommt woanders an')],
} as const;

function ElementButton({ element, because, filled, onPick }: { element: FhirElement; because?: string[]; filled: boolean; onPick: () => void }) {
  return <button type="button" className="target-option" onClick={onPick}>
    <span><strong>{element.label}</strong><code>{element.path}</code></span>
    {filled && !element.list ? <small className="is-warn">{t('schon belegt')}</small> : because?.length ? <small>{t('passt zu „')}{because.join(', ')}{t('“')}</small> : null}
    <ArrowRight size={14} />
  </button>;
}

/** Searchable list of every element, for when no proposal fits. */
function AnyElement({ resourceType, filled, onPick }: { resourceType: string; filled: ReadonlySet<string>; onPick: (path: string) => void }) {
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = fhirElements(resourceType).filter(({ label, path, words: own }) => words.every((word) => `${label} ${path} ${own.join(' ')}`.toLowerCase().includes(word)));
  return <details className="target-any">
    <summary><ChevronRight size={14} />{t('Anderes Element aussuchen')}</summary>
    <label className="studio-search"><Search size={14} /><input type="search" aria-label={t('Elemente von {resourceType} durchsuchen', { resourceType })} placeholder={t('Schweregrad, note, Datum …')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <div>{found.map((element) => <ElementButton key={element.path} element={element} filled={filled.has(element.path)} onPick={() => onPick(element.path)} />)}
      {found.length === 0 && <p>{t('Nichts passt zu „')}{query}{t('“.')}</p>}</div>
  </details>;
}

export interface TargetPlannerProps {
  field: FlowField;
  resourceType: string;
  /** Elements that other fields already fill. */
  filled: ReadonlySet<string>;
  saving: boolean;
  /** Nobody knows yet what the mapping does with the field, so planning can wait. */
  early: boolean;
  onPlan: (change: TargetChange) => void;
}

/** Where a field should go: proposals with their reason, the whole list, and a note for whoever builds it. */
export function TargetPlanner({ field, resourceType, filled, saving, early, onPlan }: TargetPlannerProps) {
  const { flatPath, plan } = field;
  const [note, setNote] = useState(plan?.note ?? '');
  useEffect(() => setNote(plan?.note ?? ''), [flatPath, plan?.note]);
  const pick = (targetPath: string) => onPlan({ flatPath, targetPath, note: plan?.note });

  if (plan) {
    const [className, text] = PLAN_STATES[plan.state];
    const changed = note.trim() !== (plan.note ?? '');
    return <section className="side-section">
      <h3><Target size={14} /> {t('Geplantes Ziel')}</h3>
      <div className="target-planned">
        <span><strong>{describeFhirPath(plan.resourceType, plan.targetPath)}</strong><code>{plan.targetPath}</code></span>
        <span className={`studio-status ${className}`}>{text}</span>
      </div>
      <label className="target-note">{t('Hinweis fürs Mapping-Team')}
        <textarea rows={2} maxLength={1000} placeholder={t('Zum Beispiel: nur übernehmen, wenn gesichert')} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="side-actions">
        <button type="button" className="btn btn-secondary" disabled={saving || !changed} onClick={() => onPlan({ flatPath, targetPath: plan.targetPath, note: note.trim() })}><Check size={14} /> {t('Hinweis speichern')}</button>
        <button type="button" className="btn btn-danger" disabled={saving} onClick={() => onPlan({ flatPath, targetPath: null })}><Trash2 size={14} /> {t('Planung entfernen')}</button>
      </div>
    </section>;
  }

  const proposals = suggestFhirTargets(field, resourceType, 3);
  const choice = <>
    {proposals.map(({ element, because }) => <ElementButton key={element.path} element={element} because={because} filled={filled.has(element.path)} onPick={() => pick(element.path)} />)}
    {proposals.length === 0 && <p>{t('Aus Name und Datentyp ergibt sich kein naheliegendes Ziel.')}</p>}
    <AnyElement resourceType={resourceType} filled={filled} onPick={pick} />
  </>;
  if (early || field.outcome === 'arrives') return <Fold title={early ? t('Schon jetzt ein Ziel planen') : t('Soll woanders hin?')}>{choice}</Fold>;
  return <section className="side-section">
    <h3><Target size={14} /> {t('Wohin sollte es?')}</h3>
    {choice}
  </section>;
}
