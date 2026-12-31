import { currentLocale, COMPOSITION_EXTENSION_KEY, type CompositionDataBlock, type CompositionDefinition, type FormDefinitionV1, t } from 'core';

export type FormRow = { id: string; parent_id?: string | null; name: string; status: string; version: string; canonical_json?: FormDefinitionV1 };
export type AqlFunction = { id: string; packageName: string; name: string; description: string; query?: string; enabled: boolean };
export type WidgetChart = 'line' | 'area' | 'bar' | 'metric' | 'table' | 'text' | 'matrix' | 'timeline';
export type WidgetDefinition = {
  id: string; widgetId?: string; title: string; description?: string; aqlFunctionId?: string; available: boolean;
  columns: { value: string; label?: string; time?: string }; chart: { type: WidgetChart };
  referenceRange?: CompositionDataBlock['referenceRange'];
};
export type WidgetPackage = { id: string; label: string; available: boolean; widgets: WidgetDefinition[] };
export type WidgetEntry = { widgetPackage: WidgetPackage; widget: WidgetDefinition };

export const CHART_LABELS: Record<WidgetChart, string> = {
  line: t('Linie'), area: t('Fläche'), bar: t('Balken'), metric: t('Kennzahl'), table: t('Tabelle'), text: 'Text', matrix: 'Matrix', timeline: t('Zeitleiste'),
};

/** The published building blocks: whole forms cannot be placed inside each other. */
export const buildingBlocks = (forms: FormRow[], ownId?: string): FormRow[] => forms
  .filter((form) => form.status === 'published' && form.id !== ownId && !form.canonical_json?.extensions?.[COMPOSITION_EXTENSION_KEY])
  .sort((a, b) => a.name.localeCompare(b.name, currentLocale()));

const lineage = (form: FormRow) => form.parent_id || form.id;

/** Publishing a building block archives its predecessor, which forms may still point to. */
export function replacementFor(forms: FormRow[], formId: string): FormRow | undefined {
  const current = forms.find((form) => form.id === formId);
  if (!current || current.status === 'published') return undefined;
  return forms.find((form) => form.status === 'published' && lineage(form) === lineage(current));
}

/** Whether some version of this building block is on the form. */
export function isFormPlaced(composition: CompositionDefinition, forms: FormRow[], form: FormRow): boolean {
  const versions = new Set(forms.filter((item) => lineage(item) === lineage(form)).map((item) => item.id));
  return composition.pages.some((page) => page.blocks.some((block) => block.type === 'form' && versions.has(block.formId)));
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('de');

/** Every word of the search has to occur somewhere, in any order. */
export function matchesSearch(search: string, ...texts: (string | undefined)[]): boolean {
  const text = fold(texts.filter(Boolean).join(' '));
  return fold(search).split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

// Only entries say what a query or a form is about. Compositions, sections and
// clusters are shared by unrelated content.
const ENTRY_ARCHETYPE = /openEHR-EHR-((?:OBSERVATION|EVALUATION|INSTRUCTION|ACTION|ADMIN_ENTRY)\.[\w-]+)\.v\d/g;
const entryArchetypes = (text: string) => new Set([...text.matchAll(ENTRY_ARCHETYPE)].map((match) => match[1]!));

/** What the building blocks on this form record, as archetype names without version. */
export function recordedArchetypes(composition: CompositionDefinition, forms: FormRow[]): Set<string> {
  const placed = new Set(composition.pages.flatMap((page) => page.blocks).flatMap((block) => block.type === 'form' ? [block.formId] : []));
  return new Set(forms.filter((form) => placed.has(form.id)).flatMap((form) => [...entryArchetypes(JSON.stringify(form.canonical_json?.layout ?? ''))]));
}

/** Widgets that show what the building blocks on this form record. */
export function relevantWidgets(entries: WidgetEntry[], functions: AqlFunction[], recorded: Set<string>): WidgetEntry[] {
  if (recorded.size === 0) return [];
  const queries = new Map(functions.map((item) => [item.id, item.query || '']));
  return entries.filter(({ widget }) => [...entryArchetypes(queries.get(widget.aqlFunctionId || '') || '')].some((name) => recorded.has(name)));
}

export const widgetEntries = (packages: WidgetPackage[]): WidgetEntry[] => packages
  .flatMap((widgetPackage) => widgetPackage.widgets.filter((widget) => widget.available).map((widget) => ({ widgetPackage, widget })));

export const searchWidgets = (entries: WidgetEntry[], search: string): WidgetEntry[] => entries
  .filter(({ widgetPackage, widget }) => matchesSearch(search, widget.title, widget.description, widgetPackage.label, CHART_LABELS[widget.chart.type]));

const source = (item: { widgetId?: string; aqlFunctionId?: string }) => item.widgetId ? `widget/${item.widgetId}` : `aql/${item.aqlFunctionId || ''}`;

export const findWidget = (packages: WidgetPackage[], block: CompositionDataBlock): WidgetEntry | undefined =>
  widgetEntries(packages).find(({ widget }) => source(widget) === source(block));

export const isPlaced = (composition: CompositionDefinition, widget: WidgetDefinition): boolean => composition.pages
  .some((page) => page.blocks.some((block) => block.type === 'data' && source(block) === source(widget)));

/** How a data block stores a chart: `display` says what it is, `chartType` how a trend is drawn. */
export function chartSettings(type: WidgetChart): Pick<CompositionDataBlock, 'display' | 'chartType'> {
  if (type === 'line' || type === 'area' || type === 'bar') return { display: 'trend', chartType: type };
  return { display: type === 'table' ? 'list' : type, chartType: undefined };
}

export function chartOf(block: Pick<CompositionDataBlock, 'display' | 'chartType'>): WidgetChart {
  if (block.display === 'trend') return block.chartType || 'line';
  return block.display === 'list' ? 'table' : block.display;
}

/** Why a chart cannot be drawn with the columns of a widget, if so. */
export function chartProblem(type: WidgetChart, columns: { labelColumn?: string; timeColumn?: string }): string | undefined {
  const needsTime = type === 'line' || type === 'area' || type === 'matrix' || type === 'timeline';
  if (needsTime && !columns.timeColumn) return t('Das Widget hat keine Zeitspalte.');
  if (type === 'matrix' && !columns.labelColumn) return t('Das Widget hat keine Beschriftungsspalte.');
  return undefined;
}

export function createWidgetBlock({ widgetPackage, widget }: WidgetEntry, id: string): CompositionDataBlock {
  const { display, chartType } = chartSettings(widget.chart.type);
  return {
    id, type: 'data', title: widget.title, widgetPackageId: widgetPackage.id,
    ...(widget.widgetId ? { widgetId: widget.widgetId } : { aqlFunctionId: widget.aqlFunctionId || '' }),
    display, ...(chartType ? { chartType } : {}),
    valueColumn: widget.columns.value,
    ...(widget.columns.label ? { labelColumn: widget.columns.label } : {}),
    ...(widget.columns.time ? { timeColumn: widget.columns.time } : {}),
    ...(widget.referenceRange ? { referenceRange: widget.referenceRange } : {}),
    limit: 100,
  };
}
