import { useMemo, useState } from 'react';
import { Search, Sparkles, Target, TrendingUp } from 'lucide-react';
import { currentLocale, countMappingOutcomes, fhirElementOf, fhirMappingOf, type MappingForm, type MappingOutcome, type MappingTemplateDetail, t } from 'core';
import { namedPlaces } from './conditions';
import { FieldFlow, type FlowSelection } from './FieldFlow';
import { FLOW_FILTERS, layoutFlow, mappingState, ofForm, opennessOf, proposeTargets, visibleFields, type FlowField, type FlowFilter, type Openness } from './flowModel';
import { Inspector } from './Inspector';
import type { TargetChange } from './mappingApi';
import { OutcomeIcon, OutcomeMeter } from './parts';
import { TestBar } from './TestBar';
import type { ValueTest } from './useMappingTest';

const OUTCOMES: Array<[MappingOutcome, string]> = [['arrives', t('kommen an')], ['unclear', t('unklar')], ['lost', t('gehen verloren')], ['untested', t('nicht geprüft')]];
const dateText = (iso: string): string => new Date(iso).toLocaleString(currentLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export interface TemplateFlowProps {
  detail: MappingTemplateDetail;
  resourceType: string;
  fields: FlowField[];
  /** Forms whose fields can be looked at alone. */
  forms: ReadonlyArray<Pick<MappingForm, 'id' | 'name' | 'status'>>;
  formId?: string;
  onForm: (formId?: string) => void;
  selection: FlowSelection;
  onSelect: (selection: FlowSelection) => void;
  saving: boolean;
  running: boolean;
  /** Missing where nothing can be tested. */
  test?: ValueTest;
  onPlan: (changes: TargetChange[]) => Promise<void>;
}

/** The flow with everything to find one's way in it, and the details beside it. */
export function TemplateFlow({ detail, resourceType, fields, forms, formId, onForm, selection, onSelect, saving, running, test, onPlan }: TemplateFlowProps) {
  const [show, setShow] = useState<FlowFilter>();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Record<string, Openness>>({});
  const state = mappingState(detail);
  // As long as no run shows the way of each field, the list of the system at least says for certain that these places matter.
  const named = useMemo(() => (state === 'listed' ? namedPlaces(fhirMappingOf(detail.mappings, detail.templateId)) : []), [state, detail]);
  // Without a mapping there is nothing to look at yet, only something to plan.
  const [proposing, setProposing] = useState(!detail.resourceType && !detail.plan.length);

  const inForm = useMemo(() => ofForm(fields, formId), [fields, formId]);
  const counts = useMemo(() => countMappingOutcomes(inForm), [inForm]);
  const filled = useMemo(() => new Set(fields.flatMap(({ places }) => places.flatMap((place) => fhirElementOf(resourceType, place)?.path ?? []))), [fields, resourceType]);
  const candidates = useMemo(() => {
    const visible = visibleFields(fields, { formId, show, query }, resourceType);
    // What forms use matters most. The rest is only proposed when someone looks for it.
    return !show && !query && !formId && visible.some(({ forms: used }) => used.length) ? visible.filter(({ forms: used }) => used.length) : visible;
  }, [fields, formId, show, query, resourceType]);
  const proposals = useMemo(() => (candidates.length ? proposeTargets(candidates, fields, resourceType) : new Map()), [candidates, fields, resourceType]);
  const { resource, changed, edited } = test ?? {};
  // From the first change on nothing may open or close by itself, whatever the tests find out.
  const trying = Boolean(edited?.size);
  const [steady, setSteady] = useState<Record<string, Openness>>();
  if (trying !== Boolean(steady)) setSteady(trying ? opennessOf(layoutFlow(fields, resourceType, { open })) : undefined);
  const view = useMemo(() => ({ formId, show, query, open, steady, resource, changed, edited, ...(proposing ? { proposals } : {}) }), [formId, show, query, open, steady, resource, changed, edited, proposing, proposals]);
  const acceptAll = async () => {
    await onPlan([...proposals].map(([flatPath, element]) => ({ flatPath, targetPath: element.path })));
    setProposing(false);
  };
  const tallies: Array<[FlowFilter, string, number]> = [
    ...OUTCOMES.map(([key, text]): [FlowFilter, string, number] => [key, key === 'untested' && state === 'missing' ? t('ohne Mapping') : text, counts[key]]),
    ['planned', t('geplant'), inForm.filter(FLOW_FILTERS.planned).length], ['changed', t('geändert'), inForm.filter(FLOW_FILTERS.changed).length],
  ];

  const amount = `${proposals.size === 1 ? t('1 Vorschlag') : t('{count} Vorschläge', { count: proposals.size })}`;

  return <div className="flow-body">
    <section className="studio-panel flow-panel" aria-label={t('Felder und FHIR-Ziele')}>
      <div className="flow-summary">
        <div className="mapping-filters flow-tallies" role="group" aria-label={t('Nur diese Felder zeigen')}>
          {tallies.map(([key, text, count]) => (count > 0 || show === key) && <button key={key} type="button" className={`is-${key}`} aria-pressed={show === key} onClick={() => setShow(show === key ? undefined : key)}>
            {key === 'planned' ? <Target size={15} /> : key === 'changed' ? <TrendingUp size={15} /> : <OutcomeIcon outcome={key} silent />}<strong>{count}</strong> {text}
          </button>)}
        </div>
        {detail.run && <small className="studio-muted">{test?.news ? t('Mit deinen Testwerten') : t('Geprüft am {dateText}', { dateText: dateText(detail.run.startedAt) })}</small>}
        {detail.run && <OutcomeMeter counts={counts} />}
      </div>
      <div className="flow-tools">
        <label className="studio-search"><Search size={14} /><input type="search" aria-label={t('Felder und Ziele durchsuchen')} placeholder={t('Feld, Überschrift oder FHIR-Ziel …')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {forms.length > 0 && <select className="studio-select" aria-label={t('Felder eines Formulars')} value={formId ?? ''} onChange={(event) => onForm(event.target.value || undefined)}>
          <option value="">{t('Alle Felder des Templates')}</option>{forms.map(({ id, name, status }) => <option key={id} value={id}>{t('Nur Formular „')}{name}{t('“')}{status === 'draft' && forms.length > 1 && t(' (Entwurf)')}</option>)}
        </select>}
        {(proposals.size > 0 || proposing) && <button type="button" className="btn btn-secondary" aria-pressed={proposing} onClick={() => setProposing(!proposing)}>
          <Sparkles size={14} /> {proposing ? t('Vorschläge ausblenden') : t('{amount} zeigen', { amount })}</button>}
      </div>
      {test && <TestBar test={test} system={detail.system.name} fields={fields} resourceType={resourceType} />}
      {visibleFields(fields, view, resourceType).length === 0 ? <div className="studio-empty"><Search size={30} /><div>{t('Kein Feld passt dazu.')}</div></div>
        : <FieldFlow key={detail.run?.id || 'untested'} test={test} fields={fields} resourceType={resourceType} named={named} view={view} selection={selection} running={running} onSelect={onSelect}
          onOpen={(group, openness) => setOpen((current) => ({ ...current, [group]: openness }))} onPlan={(flatPath, targetPath) => void onPlan([{ flatPath, targetPath }])} />}
      {proposing && <div className="flow-proposals" role="status">
        <Sparkles size={16} />
        <p>{!proposals.size ? t('Für diese Felder gibt es keine Vorschläge mehr.')
          : state === 'tested' ? <><strong>{amount}</strong> {t('für Felder, die noch nirgends ankommen. Sie richten sich nach Name und Datentyp und sind nicht geprüft.')}</>
            : <><strong>{amount} {t('von onEHR,')} {state === 'listed' ? t('nicht das bestehende') : t('kein bestehendes')} {t('Mapping.')}</strong> {t('Sie richten sich nach Name und Datentyp.')}{state === 'listed' && t(' Was das Mapping wirklich tut, zeigt erst ein Probelauf.')}</>}</p>
        {/* Before a run nobody knows what is missing, so there is nothing to wish for all at once. */}
        {proposals.size > 0 && state !== 'listed' && <button type="button" className="btn" disabled={saving} onClick={() => void acceptAll()}>{proposals.size === 1 ? t('Als Ziel planen') : t('Alle als Ziel planen')}</button>}
      </div>}
    </section>
    <Inspector detail={detail} test={test} resourceType={resourceType} fields={fields} filled={filled} named={named} proposing={proposing && proposals.size > 0} selection={selection} saving={saving} onSelect={onSelect} onPlan={(change) => void onPlan([change])} />
  </div>;
}
