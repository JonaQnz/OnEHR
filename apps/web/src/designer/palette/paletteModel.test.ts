import { describe, expect, it } from 'vitest';
import { COMPOSITION_EXTENSION_KEY, type CompositionBlock, type CompositionDefinition } from 'core';
import {
  buildingBlocks, chartOf, chartProblem, chartSettings, createWidgetBlock, findWidget, isFormPlaced, isPlaced, matchesSearch,
  recordedArchetypes, relevantWidgets, replacementFor, searchWidgets, widgetEntries,
  type AqlFunction, type FormRow, type WidgetChart, type WidgetPackage,
} from './paletteModel';

const form = (id: string, patch: Partial<FormRow> = {}, canonical: Record<string, unknown> = {}): FormRow =>
  ({ id, name: id, status: 'published', version: '1.0.0', ...patch, canonical_json: { id, layout: { type: 'form', children: [] }, ...canonical } as unknown as FormRow['canonical_json'] });
const records = (archetypeId: string) => ({ layout: { type: 'form', children: [{ id: 'c', type: 'container', binding: { archetypeId } }] } });
const page = (...blocks: CompositionBlock[]): CompositionDefinition => ({ schemaVersion: '1.0', pages: [{ id: 'p', title: 'Seite', blocks, layout: [] }] });
const packages: WidgetPackage[] = [
  { id: 'vital', label: 'Vitalzeichen', available: true, widgets: [
    { id: 'bp', widgetId: 'bp', title: 'Blutdruck Verlauf', aqlFunctionId: 'q-bp', available: true, columns: { value: 'v', time: 't' }, chart: { type: 'line' } },
    { id: 'off', widgetId: 'off', title: 'Ohne Abfrage', available: false, columns: { value: 'v' }, chart: { type: 'line' } },
  ] },
  { id: 'dx', label: 'Diagnosen', available: true, widgets: [
    { id: 'list', widgetId: 'list', title: 'Aktuelle Diagnosen', aqlFunctionId: 'q-dx', available: true, columns: { value: 'v' }, chart: { type: 'table' } },
  ] },
];
const query = (id: string, archetypes: string): AqlFunction => ({ id, packageName: 'x', name: id, description: '', enabled: true, query: `SELECT o FROM EHR e CONTAINS ${archetypes}` });
const titles = (entries: ReturnType<typeof widgetEntries>) => entries.map(({ widget }) => widget.title);

describe('building blocks', () => {
  it('offers published building blocks by name, not whole forms and not the form itself', () => {
    const forms = [
      form('Puls'), form('Ärztliche Notiz'), form('Entwurf', { status: 'draft' }), form('selbst'),
      form('Aufnahme', {}, { extensions: { [COMPOSITION_EXTENSION_KEY]: {} } }),
    ];
    expect(buildingBlocks(forms, 'selbst').map((item) => item.id)).toEqual(['Ärztliche Notiz', 'Puls']);
  });

  it('finds the published successor of an archived version', () => {
    const forms = [form('v1', { status: 'archived' }), form('v2', { parent_id: 'v1' }), form('other')];
    expect(replacementFor(forms, 'v1')?.id).toBe('v2');
    expect(replacementFor(forms, 'v2')).toBeUndefined();
    expect(replacementFor([form('v1', { status: 'archived' }), form('other')], 'v1')).toBeUndefined();
  });

  it('counts a building block as placed whatever version is on the form', () => {
    const forms = [form('v1', { status: 'archived' }), form('v2', { parent_id: 'v1' }), form('other')];
    const composition = page({ id: 'b', type: 'form', formId: 'v1' });
    expect(isFormPlaced(composition, forms, forms[1]!)).toBe(true);
    expect(isFormPlaced(composition, forms, forms[2]!)).toBe(false);
  });
});

describe('search', () => {
  it('ignores case, accents and word order', () => {
    expect(matchesSearch('warme MESSEN', 'Messen der Wärme')).toBe(true);
    expect(matchesSearch('puls', 'Blutdruck', undefined)).toBe(false);
  });

  it('finds widgets by title, package and kind, and leaves out what cannot run', () => {
    const entries = widgetEntries(packages);
    expect(titles(entries)).toEqual(['Blutdruck Verlauf', 'Aktuelle Diagnosen']);
    expect(titles(searchWidgets(entries, 'vital'))).toEqual(['Blutdruck Verlauf']);
    expect(titles(searchWidgets(entries, 'tabelle'))).toEqual(['Aktuelle Diagnosen']);
  });
});

describe('relevant widgets', () => {
  const forms = [form('druck', {}, records('openEHR-EHR-OBSERVATION.blood_pressure.v1'))];
  const functions = [
    query('q-bp', 'COMPOSITION c[openEHR-EHR-COMPOSITION.encounter.v1] CONTAINS OBSERVATION o[openEHR-EHR-OBSERVATION.blood_pressure.v2]'),
    query('q-dx', 'COMPOSITION c[openEHR-EHR-COMPOSITION.encounter.v1] CONTAINS EVALUATION o[openEHR-EHR-EVALUATION.problem_diagnosis.v1]'),
  ];

  it('are those that read what the building blocks record, in any version', () => {
    const recorded = recordedArchetypes(page({ id: 'b', type: 'form', formId: 'druck' }), forms);
    expect(titles(relevantWidgets(widgetEntries(packages), functions, recorded))).toEqual(['Blutdruck Verlauf']);
  });

  it('are none while no building block is placed', () => {
    expect(relevantWidgets(widgetEntries(packages), functions, recordedArchetypes(page(), forms))).toEqual([]);
  });

  it('do not match on a shared composition archetype', () => {
    const recorded = recordedArchetypes(page({ id: 'b', type: 'form', formId: 'x' }), [form('x', {}, records('openEHR-EHR-COMPOSITION.encounter.v1'))]);
    expect(relevantWidgets(widgetEntries(packages), functions, recorded)).toEqual([]);
  });
});

describe('widget blocks', () => {
  it('keep every chart through storing and reading', () => {
    for (const type of ['line', 'area', 'bar', 'metric', 'table', 'text', 'matrix', 'timeline'] as WidgetChart[]) expect(chartOf(chartSettings(type))).toBe(type);
  });

  it('take columns and normal range from the widget and find their way back', () => {
    const entry = widgetEntries(packages)[0]!;
    const block = createWidgetBlock({ ...entry, widget: { ...entry.widget, referenceRange: { min: 90, max: 140 } } }, 'data-1');
    expect(block).toEqual({ id: 'data-1', type: 'data', title: 'Blutdruck Verlauf', widgetPackageId: 'vital', widgetId: 'bp', display: 'trend', chartType: 'line', valueColumn: 'v', timeColumn: 't', referenceRange: { min: 90, max: 140 }, limit: 100 });
    expect(findWidget(packages, block)?.widget.id).toBe('bp');
    expect(isPlaced(page(block), entry.widget)).toBe(true);
    expect(isPlaced(page(block), packages[1]!.widgets[0]!)).toBe(false);
  });

  it('say which charts their columns do not allow', () => {
    expect(chartProblem('line', {})).toMatch(/Zeitspalte/);
    expect(chartProblem('matrix', { timeColumn: 't' })).toMatch(/Beschriftungsspalte/);
    expect(chartProblem('metric', {})).toBeUndefined();
  });
});
