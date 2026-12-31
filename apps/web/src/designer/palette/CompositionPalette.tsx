import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Columns2, Columns3, FileText, Group, Heading, MessageSquareText, Pilcrow, Search, SeparatorHorizontal, SlidersHorizontal, Sparkles, Type, X } from 'lucide-react';
import { collectRuntimeFields, type CompositionBlock, type CompositionDefinition, type CompositionLayoutElement, t } from 'core';
import { PaletteItem } from './PaletteItem';
import { ChartIcon } from './ChartIcon';
import {
  CHART_LABELS, buildingBlocks, createWidgetBlock, isFormPlaced, isPlaced, matchesSearch, recordedArchetypes, relevantWidgets, searchWidgets, widgetEntries,
  type AqlFunction, type FormRow, type WidgetEntry, type WidgetPackage,
} from './paletteModel';
import '../panels.css';

type LayoutElement = Exclude<CompositionLayoutElement['element'], 'block'>;
type LayoutTile = { element: LayoutElement; name: string; icon: ReactNode; label?: string; content?: string };
type Tab = 'blocks' | 'widgets' | 'layout';

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const CONTAINER_SLOTS: Partial<Record<LayoutElement, null[]>> = { FieldSet: [null], TwoColumnRow: [null, null], ThreeColumnRow: [null, null, null] };
/** With more widgets than this, packages start closed. */
const OPEN_LIMIT = 8;

const STRUCTURE: LayoutTile[] = [
  { element: 'FieldSet', name: t('Gruppe'), icon: <Group size={17} />, label: t('Neue Gruppe') },
  { element: 'LineBreak', name: t('Trennlinie'), icon: <SeparatorHorizontal size={17} /> },
  { element: 'TwoColumnRow', name: t('2 Spalten'), icon: <Columns2 size={17} />, label: t('2 Spalten') },
  { element: 'ThreeColumnRow', name: t('3 Spalten'), icon: <Columns3 size={17} />, label: t('3 Spalten') },
];
const CONTENT: LayoutTile[] = [
  { element: 'Header', name: t('Überschrift'), icon: <Heading size={17} />, label: t('Überschrift'), content: t('Abschnitt') },
  { element: 'Paragraph', name: t('Absatz'), icon: <Pilcrow size={17} />, label: t('Absatz'), content: t('Beschreibung') },
  { element: 'Label', name: t('Beschriftung'), icon: <Type size={17} />, label: t('Beschriftung') },
];

function blockItem(block: CompositionBlock): Record<string, unknown> {
  return {
    id: `toolbox/${block.id}`, index: -1,
    // react-form-builder2 takes an entry for new only while data.id is empty.
    data: {
      element: 'CustomElement', key: 'composition-block', custom: true, bare: true,
      label: block.title || t('Hinweis'), text: block.title || block.type, field_name: block.id, custom_metadata: { compositionBlock: block },
    },
    onCreate: (data: Record<string, unknown>) => ({ ...data, id: newId('layout'), field_name: block.id }),
  };
}

function layoutItem({ element, label = '', content = '' }: LayoutTile): Record<string, unknown> {
  const slots = CONTAINER_SLOTS[element];
  return {
    id: newId('layout'), index: -1,
    data: { element, label, text: label, content, static: !slots, isContainer: Boolean(slots), childItems: slots && [...slots], custom_metadata: {} },
    onCreate: (data: Record<string, unknown>) => ({ ...data, id: newId('layout'), field_name: newId('layout') }),
  };
}

/** Named after its form, with the names the form has in other languages. */
function formBlock(form: FormRow): CompositionBlock {
  const names = form.canonical_json?.settings?.translations?.name;
  return { id: newId('form'), type: 'form', formId: form.id, title: form.name, ...(names ? { translations: { title: names } } : {}) };
}
const textBlock = (): CompositionBlock => ({ id: newId('text'), type: 'text', title: t('Hinweis'), content: '' });

function formDetail(form: FormRow): string {
  const fields = form.canonical_json?.layout ? collectRuntimeFields(form.canonical_json).length : 0;
  return `v${form.version}${fields ? ` · ${fields === 1 ? t('1 Feld') : t('{count} Felder', { count: fields })}` : ''}`;
}

function PaletteGroup({ title, count, icon, open, onToggle, children }: { title: string; count: number; icon?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="dp-group">
      <button type="button" className="dp-group-head" aria-expanded={open} onClick={onToggle}>
        <ChevronRight size={15} className="dp-chevron" aria-hidden />{icon}<span>{title}</span>{' '}<small>{count}</small>
      </button>
      {open && <div className="dp-list">{children}</div>}
    </section>
  );
}

export function CompositionPalette({ composition, allForms, ownId, functions, packages, onPackagesChange, onAddBlock, onAddLayout }: {
  composition: CompositionDefinition;
  /** Every version of every form; only published building blocks are offered. */
  allForms: FormRow[];
  ownId: string;
  functions: AqlFunction[];
  packages: WidgetPackage[];
  /** Undefined offers every package, also those added later. */
  onPackagesChange: (ids: string[] | undefined) => void;
  onAddBlock: (block: CompositionBlock) => void;
  onAddLayout: (entry: CompositionLayoutElement) => void;
}) {
  const [tab, setTab] = useState<Tab>('blocks');
  const [search, setSearch] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const forms = useMemo(() => buildingBlocks(allForms, ownId), [allForms, ownId]);
  const offered = useMemo(() => packages.filter((item) => composition.widgetPackageIds?.includes(item.id) ?? true), [packages, composition.widgetPackageIds]);
  const entries = useMemo(() => widgetEntries(offered), [offered]);
  const recorded = useMemo(() => recordedArchetypes(composition, allForms), [composition, allForms]);
  const relevant = useMemo(() => relevantWidgets(entries, functions, recorded), [entries, functions, recorded]);

  const searching = search.trim() !== '';
  const foundForms = forms.filter((form) => matchesSearch(search, form.name));
  const foundWidgets = searchWidgets(entries, search);
  const matchingTiles = (tiles: LayoutTile[]) => tiles.filter((tile) => matchesSearch(search, tile.name));
  const showsText = matchesSearch(search, t('Text / Hinweis'));
  const structure = matchingTiles(STRUCTURE);
  const content = matchingTiles(CONTENT);

  const isOpen = (key: string, byDefault: boolean) => toggled[key] ?? byDefault;
  const toggle = (key: string, open: boolean) => setToggled((current) => ({ ...current, [key]: !open }));

  const renderForm = (form: FormRow) => (
    <PaletteItem key={form.id} tone="form" icon={<FileText size={17} />} title={form.name} detail={formDetail(form)}
      placed={isFormPlaced(composition, allForms, form)}
      createItem={() => blockItem(formBlock(form))} onAdd={() => onAddBlock(formBlock(form))} />
  );
  const renderWidget = (entry: WidgetEntry, showPackage = false) => {
    const { widget, widgetPackage } = entry;
    return (
      <PaletteItem key={`${widgetPackage.id}/${widget.id}`} tone="widget" icon={<ChartIcon type={widget.chart.type} />} title={widget.title}
        detail={[CHART_LABELS[widget.chart.type], showPackage ? widgetPackage.label : widget.description].filter(Boolean).join(' · ')}
        placed={isPlaced(composition, widget)}
        createItem={() => blockItem(createWidgetBlock(entry, newId('data')))} onAdd={() => onAddBlock(createWidgetBlock(entry, newId('data')))} />
    );
  };
  const renderTile = (tile: LayoutTile) => (
    <PaletteItem key={tile.element} compact icon={tile.icon} title={tile.name} createItem={() => layoutItem(tile)}
      onAdd={() => onAddLayout({ id: newId('layout'), element: tile.element, ...(tile.label ? { label: tile.label } : {}), ...(tile.content ? { content: tile.content } : {}) })} />
  );
  const layoutTiles = <>
    {structure.length > 0 && <><h3 className="dp-kicker">{t('Struktur')}</h3><div className="dp-tiles">{structure.map(renderTile)}</div></>}
    {(content.length > 0 || showsText) && <><h3 className="dp-kicker">{t('Inhalt')}</h3><div className="dp-tiles">
      {showsText && <PaletteItem compact icon={<MessageSquareText size={17} />} title={t('Text / Hinweis')} createItem={() => blockItem(textBlock())} onAdd={() => onAddBlock(textBlock())} />}
      {content.map(renderTile)}
    </div></>}
  </>;

  const togglePackage = (id: string) => {
    const next = packages.map((item) => item.id).filter((item) => (item === id) !== offered.some((other) => other.id === item));
    onPackagesChange(next.length === packages.length ? undefined : next);
  };

  const TABS: Array<[Tab, string, number?]> = [['blocks', t('Bausteine'), forms.length], ['widgets', 'Widgets', entries.length], ['layout', 'Layout']];
  return (
    <div className="dp-palette">
      <div className="dp-search">
        <Search size={15} aria-hidden />
        <input type="search" value={search} aria-label={t('Elemente suchen')} placeholder={t('Bausteine, Widgets, Layout …')} onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Escape') setSearch(''); }} />
        {searching && <button type="button" className="dp-icon-button" aria-label={t('Suche leeren')} onClick={() => setSearch('')}><X size={14} /></button>}
      </div>

      {searching ? (
        <div className="dp-scroll" role="region" aria-label={t('Suchergebnisse')}>
          {foundForms.length > 0 && <><h3 className="dp-kicker">{t('Bausteine')}</h3><div className="dp-list">{foundForms.map(renderForm)}</div></>}
          {foundWidgets.length > 0 && <><h3 className="dp-kicker">Widgets</h3><div className="dp-list">{foundWidgets.map((entry) => renderWidget(entry, true))}</div></>}
          {layoutTiles}
          {!foundForms.length && !foundWidgets.length && !structure.length && !content.length && !showsText && <p className="dp-empty">{t('Nichts gefunden für „')}{search.trim()}{t('“.')}{offered.length < packages.length && t(' Einige Widget-Pakete sind ausgeblendet.')}</p>}
        </div>
      ) : <>
        <div className="dp-tabs" role="tablist" aria-label={t('Elemente')}>
          {TABS.map(([key, label, count]) => (
            <button key={key} type="button" role="tab" id={`palette-${key}`} aria-controls="palette-panel" aria-selected={tab === key} onClick={() => setTab(key)}>{label}{count !== undefined && <>{' '}<small>{count}</small></>}</button>
          ))}
        </div>
        <div className="dp-scroll" role="tabpanel" id="palette-panel" aria-labelledby={`palette-${tab}`}>
          {tab === 'blocks' && (forms.length > 0 ? <div className="dp-list">{forms.map(renderForm)}</div>
            : <p className="dp-empty">{t('Noch kein veröffentlichter Baustein. Veröffentliche zuerst einen unter')} <Link to="/forms">{t('Formulare')}</Link>.</p>)}

          {tab === 'widgets' && (packages.length === 0 ? <p className="dp-empty">{t('Noch keine Widgets. Lege welche unter')} <Link to="/widgets">Widgets</Link> {t('an oder aktiviere ein Plugin.')}</p> : <>
            <button type="button" className="dp-choose" aria-expanded={choosing} onClick={() => setChoosing((open) => !open)}>
              <SlidersHorizontal size={14} aria-hidden /><span>{t('Pakete für dieses Formular')}</span><small>{t('{count} von {total}', { count: offered.length, total: packages.length })}</small>
            </button>
            {choosing && <fieldset className="dp-packages">
              <legend className="dp-sr">{t('Widget-Pakete')}</legend>
              {packages.map((item) => (
                <label key={item.id}><input type="checkbox" checked={offered.includes(item)} onChange={() => togglePackage(item.id)} /><span>{item.label}</span><small>{widgetEntries([item]).length}</small></label>
              ))}
              <div><button type="button" onClick={() => onPackagesChange(undefined)}>{t('Alle')}</button><button type="button" onClick={() => onPackagesChange([])}>{t('Keine')}</button></div>
            </fieldset>}
            {relevant.length > 0 && (() => {
              const open = isOpen('relevant', true);
              return <PaletteGroup title={t('Passend zu den Bausteinen')} count={relevant.length} icon={<Sparkles size={14} className="dp-accent" aria-hidden />} open={open} onToggle={() => toggle('relevant', open)}>{relevant.map((entry) => renderWidget(entry, true))}</PaletteGroup>;
            })()}
            {offered.map((item) => {
              const widgets = widgetEntries([item]);
              const open = isOpen(item.id, entries.length <= OPEN_LIMIT);
              return <PaletteGroup key={item.id} title={item.label} count={widgets.length} open={open} onToggle={() => toggle(item.id, open)}>{widgets.map((entry) => renderWidget(entry))}</PaletteGroup>;
            })}
            {offered.length === 0 && <p className="dp-empty">{t('Alle Pakete sind ausgeblendet.')}</p>}
          </>)}

          {tab === 'layout' && layoutTiles}
        </div>
      </>}
    </div>
  );
}
