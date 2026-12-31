import { t } from 'core';
import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Copy, ExternalLink, FileText, LayoutPanelTop, MessageSquareText, Shapes, Trash2, X } from 'lucide-react';
import type { CompositionBlock, CompositionDataBlock, CompositionDefinition, CompositionFormBlock, CompositionLayoutElement, CompositionPage } from 'core';
import { OptionalGroups, type optionalGroups } from '../../components/OptionalGroups';
import { SectionBehaviorFields } from '../../components/SectionBehaviorFields';
import { ChartIcon } from '../palette/ChartIcon';
import { CHART_LABELS, buildingBlocks, chartOf, chartProblem, chartSettings, findWidget, replacementFor, type FormRow, type WidgetChart, type WidgetPackage } from '../palette/paletteModel';
import { duplicateBlock, movePage, removeEntry, setPageColumns } from '../compositionEdits';
import { BlockFieldList, type ChildField } from './BlockFieldList';
import { PanelHeader, PanelSection, Segmented, SwitchRow } from './panel';

type Range = NonNullable<CompositionDataBlock['referenceRange']>;
const LAYOUT_NAMES: Record<Exclude<CompositionLayoutElement['element'], 'block'>, string> = {
  FieldSet: t('Gruppe'), TwoColumnRow: t('2 Spalten'), ThreeColumnRow: t('3 Spalten'), Header: t('Überschrift'), Label: t('Beschriftung'), Paragraph: t('Absatz'), LineBreak: t('Trennlinie'), HyperLink: t('Aktion / Button'),
};
const LAYOUT_HINTS: Partial<Record<CompositionLayoutElement['element'], string>> = {
  FieldSet: t('Ziehe Bausteine, Widgets und Texte direkt in die Gruppe.'),
  TwoColumnRow: t('Ziehe je einen Block in jede Spalte.'),
  ThreeColumnRow: t('Ziehe je einen Block in jede Spalte.'),
  HyperLink: t('Dieses Element wird beim Ausfüllen nicht angezeigt und kann entfernt werden.'),
};
const RANGE_FIELDS: Array<[keyof Range, string]> = [['criticalLow', t('Kritisch unter')], ['min', t('Normal ab')], ['max', t('Normal bis')], ['criticalHigh', t('Kritisch über')]];
const COLUMNS = [1, 2, 3] as const;

export interface CompositionInspectorProps {
  name: string;
  onNameChange: (name: string) => void;
  /** The language of the form and its translations. */
  language?: ReactNode;
  composition: CompositionDefinition;
  page: CompositionPage;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  allForms: FormRow[];
  ownId: string;
  widgetPackages: WidgetPackage[];
  fields: Record<string, ChildField[]>;
  groups: Record<string, ReturnType<typeof optionalGroups>>;
  onRemovePage: () => void;
  apply: (change: (current: CompositionDefinition) => CompositionDefinition, options?: { coalesceKey?: string }) => void;
  beginTextEdit: () => void;
  commitTextEdit: () => void;
}

/** Everything that can be set for the element selected on the canvas, or for the form while nothing is. */
export function CompositionInspector(props: CompositionInspectorProps) {
  const { composition, page, selectedId, onSelect, apply, allForms, widgetPackages } = props;
  const textEdit = { onFocus: props.beginTextEdit, onBlur: props.commitTextEdit };
  const entry = page.layout.find((item) => item.id === selectedId);
  const block = entry?.blockId ? page.blocks.find((item) => item.id === entry.blockId) : undefined;

  const updatePage = (patch: Partial<CompositionPage>) => apply((current) => ({ ...current, pages: current.pages.map((item) => item.id === page.id ? { ...item, ...patch } : item) }));
  const updateBlock = (patch: Partial<CompositionBlock>) => apply((current) => ({
    ...current, pages: current.pages.map((item) => ({ ...item, blocks: item.blocks.map((candidate) => candidate.id === block?.id ? { ...candidate, ...patch } as CompositionBlock : candidate) })),
  }));
  const updateEntry = (patch: Partial<CompositionLayoutElement>) => apply((current) => ({
    ...current, pages: current.pages.map((item) => ({ ...item, layout: item.layout.map((candidate) => candidate.id === entry?.id ? { ...candidate, ...patch } : candidate) })),
  }));

  if (!entry) {
    const position = composition.pages.findIndex((item) => item.id === page.id);
    return <div className="dp-inspector">
      <PanelHeader icon={<LayoutPanelTop size={18} />} kind={t('Formular')} title={t('Einstellungen')} />
      <PanelSection title={t('Seite')} badge={composition.pages.length > 1 ? t('{position} von {count}', { position: position + 1, count: composition.pages.length }) : undefined}>
        <label className="dp-field"><span>{t('Seitentitel')}</span><input className="form-input" value={page.title} {...textEdit} onChange={(event) => updatePage({ title: event.target.value })} /></label>
        <label className="dp-field"><span>{t('Seitenbeschreibung')}</span><textarea className="form-input" rows={2} value={page.description || ''} {...textEdit} onChange={(event) => updatePage({ description: event.target.value || undefined })} /></label>
        <Segmented label={t('Spalten')} value={page.columns || 1} options={COLUMNS.map((value) => ({ value, label: String(value) }))} onChange={(columns) => apply((current) => setPageColumns(current, page.id, columns))} />
        {composition.pages.length > 1 && <div className="dp-actions">
          <button type="button" className="btn btn-secondary" disabled={position === 0} onClick={() => apply((current) => movePage(current, page.id, -1))}><ArrowLeft size={14} /> {t('Nach vorn')}</button>
          <button type="button" className="btn btn-secondary" disabled={position === composition.pages.length - 1} onClick={() => apply((current) => movePage(current, page.id, 1))}>{t('Nach hinten')} <ArrowRight size={14} /></button>
          <button type="button" className="btn btn-danger" onClick={props.onRemovePage}><Trash2 size={14} /> {t('Seite löschen')}</button>
        </div>}
      </PanelSection>
      <PanelSection title={t('Formular')}>
        <label className="dp-field"><span>Name</span><input className="form-input" value={props.name} onChange={(event) => props.onNameChange(event.target.value)} /></label>
        {props.language && <div className="dp-field"><span>{t('Sprache')}</span>{props.language}</div>}
        <label className="dp-field"><span>{t('Ansicht im Vorgang')}</span><select className="form-input" value={composition.viewMode || 'tabs'} onChange={(event) => apply((current) => ({ ...current, viewMode: event.target.value === 'stacked' ? 'stacked' : undefined }))}><option value="tabs">{t('Eine Seite nach der anderen')}</option><option value="stacked">{t('Alle Seiten untereinander')}</option></select></label>
        <p className="dp-hint">{t('Voreinstellung; beim Ausfüllen lässt sich die Ansicht umschalten.')}</p>
      </PanelSection>
      <PanelSection title={t('Speicherweise')} closed>
        <label className="dp-field"><span>{t('Gemeinsames Speichern')}</span><select className="form-input" value={composition.requireAtomicCommit === undefined ? '' : String(composition.requireAtomicCommit)} onChange={(event) => apply((current) => ({ ...current, requireAtomicCommit: event.target.value === '' ? undefined : event.target.value === 'true' }))}><option value="">{t('Wie in den Einstellungen')}</option><option value="true">{t('Nur alles zusammen')}</option><option value="false">{t('Notfalls nacheinander')}</option></select></label>
        <p className="dp-hint">{t('„Nur alles zusammen“ blockiert das Speichern, wenn das System keine gemeinsame openEHR-Contribution annimmt. „Notfalls nacheinander“ speichert die Bausteine dann einzeln und meldet, wenn einer fehlt.')}</p>
      </PanelSection>
      <p className="dp-hint dp-tip">{t('Klicke ein Element auf der Seite an, um es einzustellen.')}</p>
    </div>;
  }

  const remove = () => { apply((current) => removeEntry(current, entry.id)); onSelect(null); };
  const duplicate = () => {
    const copy = { blockId: `${block?.type}-${crypto.randomUUID()}`, layoutId: `layout-${crypto.randomUUID()}` };
    apply((current) => duplicateBlock(current, entry.id, copy));
    onSelect(copy.layoutId);
  };
  const actions = (link?: ReactNode) => <>
    {link}
    {block && <button type="button" className="dp-icon-button" aria-label={t('Duplizieren')} title={t('Duplizieren')} onClick={duplicate}><Copy size={15} /></button>}
    <button type="button" className="dp-icon-button is-danger" aria-label={t('Entfernen')} title={t('Entfernen')} onClick={remove}><Trash2 size={15} /></button>
    <button type="button" className="dp-icon-button" aria-label={t('Auswahl aufheben')} title={t('Zurück zum Formular')} onClick={() => onSelect(null)}><X size={16} /></button>
  </>;
  // Inside a group or a row the surrounding slot decides about the width.
  const width = block && !entry.parentId && (page.columns || 1) > 1 && (
    <PanelSection title={t('Breite')}>
      <Segmented label={t('Spalten auf der Seite')} value={Math.min(block.column || 1, page.columns || 1)} options={COLUMNS.slice(0, page.columns).map((value) => ({ value, label: String(value) }))} onChange={(column) => updateBlock({ column: column as 1 | 2 | 3 })} />
    </PanelSection>
  );

  if (block?.type === 'form') return <div className="dp-inspector" key={block.id}>
    <FormBlockSettings block={block} allForms={allForms} ownId={props.ownId} fields={props.fields[block.formId]} groups={props.groups[block.formId] || []} textEdit={textEdit} onChange={updateBlock} actions={actions} />
    {width}
  </div>;

  if (block?.type === 'data') return <div className="dp-inspector" key={block.id}>
    <WidgetSettings block={block} widgetPackages={widgetPackages} textEdit={textEdit} onChange={updateBlock} actions={actions} />
    {width}
  </div>;

  if (block) return <div className="dp-inspector" key={block.id}>
    <PanelHeader icon={<MessageSquareText size={18} />} kind="Text" title={block.title || t('Hinweis')}>{actions()}</PanelHeader>
    <PanelSection title={t('Inhalt')}>
      <label className="dp-field"><span>{t('Titel')}</span><input className="form-input" value={block.title || ''} {...textEdit} onChange={(event) => updateBlock({ title: event.target.value || undefined })} /></label>
      <label className="dp-field"><span>Text</span><textarea className="form-input" rows={6} value={block.content} {...textEdit} onChange={(event) => updateBlock({ content: event.target.value })} /></label>
    </PanelSection>
    {width}
  </div>;

  const element = entry.element as keyof typeof LAYOUT_NAMES;
  const hint = LAYOUT_HINTS[element];
  return <div className="dp-inspector" key={entry.id}>
    <PanelHeader icon={<Shapes size={18} />} kind="Layout" title={LAYOUT_NAMES[element]}>{actions()}</PanelHeader>
    <PanelSection title={t('Einstellungen')}>
      {(element === 'FieldSet' || element === 'Label') && <label className="dp-field"><span>{element === 'FieldSet' ? t('Überschrift der Gruppe') : 'Text'}</span><input className="form-input" value={entry.label || ''} {...textEdit} onChange={(event) => updateEntry({ label: event.target.value || undefined })} /></label>}
      {element === 'Header' && <label className="dp-field"><span>Text</span><input className="form-input" value={entry.content || ''} {...textEdit} onChange={(event) => updateEntry({ content: event.target.value || undefined })} /></label>}
      {element === 'Paragraph' && <label className="dp-field"><span>Text</span><textarea className="form-input" rows={5} value={entry.content || ''} {...textEdit} onChange={(event) => updateEntry({ content: event.target.value || undefined })} /></label>}
      {hint && <p className="dp-hint">{hint}</p>}
      {element === 'LineBreak' && <p className="dp-hint">{t('Eine Trennlinie hat keine Einstellungen.')}</p>}
    </PanelSection>
  </div>;
}

type TextEdit = { onFocus: () => void; onBlur: () => void };
type Actions = (link?: ReactNode) => ReactNode;

function FormBlockSettings({ block, allForms, ownId, fields, groups, textEdit, onChange, actions }: {
  block: CompositionFormBlock; allForms: FormRow[]; ownId: string; fields?: ChildField[]; groups: ReturnType<typeof optionalGroups>;
  textEdit: TextEdit; onChange: (change: Partial<CompositionFormBlock>) => void; actions: Actions;
}) {
  const current = allForms.find((form) => form.id === block.formId);
  const replacement = replacementFor(allForms, block.formId);
  const choices = buildingBlocks(allForms, ownId);
  const choose = (formId: string) => {
    const next = allForms.find((form) => form.id === formId);
    // A title of the author's own stays, one taken from the building block follows it.
    onChange({ formId, ...(!block.title || block.title === current?.name ? { title: next?.name } : {}) });
  };
  const hiddenCount = (fields || []).filter((field) => block.hiddenFieldIds?.includes(field.id)).length;
  const showsOnly = block.mode === 'view';
  return <>
    <PanelHeader tone="form" icon={<FileText size={18} />} kind={t('Baustein')} title={current?.name || block.title || t('Baustein wählen')}>
      {actions(current && <a className="dp-icon-button" href={`/forms/${encodeURIComponent(current.id)}/builder`} target="_blank" rel="noreferrer" aria-label={t('Baustein öffnen')} title={t('Baustein in neuem Tab öffnen')}><ExternalLink size={15} /></a>)}
    </PanelHeader>
    {replacement && <div className="dp-notice" role="status"><p><strong>Version {replacement.version} {t('ist veröffentlicht.')}</strong> {t('Hier steckt noch')} {current?.version}{t('; damit lässt sich das Formular nicht veröffentlichen.')}</p><button type="button" className="btn" onClick={() => choose(replacement.id)}>{t('Aktualisieren')}</button></div>}
    {!replacement && current?.status !== 'published' && <div className="dp-notice" role="status"><p><strong>{current ? t('Dieser Baustein ist nicht mehr veröffentlicht.') : t('Dieser Baustein fehlt.')}</strong> {t('Wähle einen anderen oder entferne ihn.')}</p></div>}
    <PanelSection title={t('Allgemein')}>
      <label className="dp-field"><span>{t('Baustein')}</span><select className="form-input" value={block.formId} onChange={(event) => choose(event.target.value)}>
        {!choices.some((form) => form.id === block.formId) && <option value={block.formId}>{current ? t('{name} · v{version} (nicht veröffentlicht)', { name: current.name, version: current.version }) : t('Baustein wählen …')}</option>}
        {choices.map((form) => <option key={form.id} value={form.id}>{form.name} · v{form.version}</option>)}
      </select></label>
      <label className="dp-field"><span>{t('Anzeigetitel')}</span><input className="form-input" value={block.title || ''} placeholder={current?.name} {...textEdit} onChange={(event) => onChange({ title: event.target.value || undefined })} /></label>
      <Segmented label={t('Höhe')} value={block.displayMode || 'auto'} options={[{ value: 'auto', label: t('Wie der Inhalt') }, { value: 'fixed', label: t('Fest, mit Scrollen') }]} onChange={(value) => onChange({ displayMode: value === 'fixed' ? 'fixed' : undefined })} />
    </PanelSection>
    <PanelSection title={t('Daten')}><SectionBehaviorFields block={block} onChange={onChange} /></PanelSection>
    {!showsOnly && <PanelSection title={t('Einträge')}>
      {block.mode !== 'edit' && <SwitchRow label={t('Per „+“ hinzufügen')} hint={t('Startet nicht von selbst. Beim Ausfüllen lassen sich beliebig viele Einträge anlegen, zum Beispiel mehrere Diagnosen.')} checked={block.manualAdd === true}
        onChange={(checked) => onChange({ manualAdd: checked || undefined, ...(checked ? { optional: undefined, saveDefaults: undefined } : { requireAtLeastOne: undefined }) })} />}
      {block.manualAdd
        ? <SwitchRow label={t('Mindestens ein Eintrag nötig')} checked={block.requireAtLeastOne === true} onChange={(checked) => onChange({ requireAtLeastOne: checked || undefined })} />
        : <SwitchRow label={t('Darf leer bleiben')} hint={t('Ohne Eingabe wird der Baustein beim Speichern ausgelassen. Sonst muss er geöffnet und vollständig sein.')} checked={block.optional === true} onChange={(checked) => onChange({ optional: checked || undefined, saveDefaults: undefined })} />}
      {!block.manualAdd && block.optional && <SwitchRow label={t('Vorbelegungen allein auch speichern')} checked={block.saveDefaults === true} onChange={(checked) => onChange({ saveDefaults: checked || undefined })} />}
    </PanelSection>}
    <PanelSection title={t('Felder')} badge={fields?.length ? hiddenCount ? t('{count} von {count2}', { count: fields.length - hiddenCount, count2: fields.length }) : fields.length : undefined}>
      <OptionalGroups groups={groups} hidden={block.hiddenFieldIds} onChange={(hiddenFieldIds) => onChange({ hiddenFieldIds: hiddenFieldIds.length ? hiddenFieldIds : undefined })} />
      {fields ? <BlockFieldList block={block} fields={fields} textEdit={textEdit} onChange={onChange} /> : <p className="dp-hint">{t('Felder werden geladen …')}</p>}
    </PanelSection>
  </>;
}

function WidgetSettings({ block, widgetPackages, textEdit, onChange, actions }: { block: CompositionDataBlock; widgetPackages: WidgetPackage[]; textEdit: TextEdit; onChange: (change: Partial<CompositionDataBlock>) => void; actions: Actions }) {
  const source = findWidget(widgetPackages, block);
  const chart = chartOf(block);
  const setRange = (key: keyof Range, value: string) => {
    const next: Range = { ...block.referenceRange };
    if (value === '') delete next[key]; else next[key] = Number(value);
    onChange({ referenceRange: Object.keys(next).length ? next : undefined });
  };
  return <>
    <PanelHeader tone="widget" icon={<ChartIcon type={chart} size={18} />} kind="Widget" title={block.title}>
      {actions(block.widgetId && source && <a className="dp-icon-button" href={`/widgets?id=${encodeURIComponent(block.widgetId)}`} target="_blank" rel="noreferrer" aria-label={t('Widget bearbeiten')} title={t('Widget in neuem Tab bearbeiten')}><ExternalLink size={15} /></a>)}
    </PanelHeader>
    {!source && <div className="dp-notice" role="status"><p><strong>{t('Dieses Widget ist nicht verfügbar.')}</strong> {t('Es wurde gelöscht oder sein Plugin ist aus.')}</p></div>}
    <PanelSection title={t('Allgemein')}>
      <label className="dp-field"><span>{t('Titel')}</span><input className="form-input" value={block.title} {...textEdit} onChange={(event) => onChange({ title: event.target.value })} /></label>
      {source && <p className="dp-hint">{t('Aus „')}{source.widgetPackage.label}{t('“:')} {source.widget.title}{source.widget.description ? `. ${source.widget.description}` : ''}</p>}
    </PanelSection>
    <PanelSection title={t('Darstellung')}>
      <div className="dp-charts" role="group" aria-label={t('Darstellung')}>
        {(Object.keys(CHART_LABELS) as WidgetChart[]).map((type) => {
          const problem = type === chart ? undefined : chartProblem(type, block);
          return <button key={type} type="button" aria-pressed={type === chart} disabled={Boolean(problem)} title={problem || CHART_LABELS[type]} onClick={() => onChange(chartSettings(type))}><ChartIcon type={type} /><span>{CHART_LABELS[type]}</span></button>;
        })}
      </div>
      {source && source.widget.chart.type !== chart && <button type="button" className="dp-link" onClick={() => onChange(chartSettings(source.widget.chart.type))}>{t('Wie im Widget:')} {CHART_LABELS[source.widget.chart.type]}</button>}
    </PanelSection>
    {chart !== 'table' && chart !== 'text' && chart !== 'matrix' && <PanelSection title={t('Normalbereich')} badge={block.referenceRange ? t('gesetzt') : undefined} closed={!block.referenceRange}>
      <div className="dp-range">{RANGE_FIELDS.map(([key, label]) => <label key={key} className="dp-field"><span>{label}</span><input type="number" step="any" className="form-input" value={block.referenceRange?.[key] ?? ''} {...textEdit} onChange={(event) => setRange(key, event.target.value)} /></label>)}</div>
      <p className="dp-hint">{t('Werte außerhalb werden farbig hervorgehoben.')}</p>
    </PanelSection>}
  </>;
}
