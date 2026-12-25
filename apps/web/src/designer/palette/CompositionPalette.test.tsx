import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { MemoryRouter } from 'react-router-dom';
import type { CompositionDefinition } from 'core';
import { CompositionPalette } from './CompositionPalette';
import type { FormRow, WidgetPackage } from './paletteModel';

const druck: FormRow = {
  id: 'druck', name: 'Blutdruck messen', status: 'published', version: '1.0.0',
  canonical_json: { id: 'druck', layout: { type: 'form', children: [{ id: 'c', type: 'container', binding: { archetypeId: 'openEHR-EHR-OBSERVATION.blood_pressure.v2' }, children: [] }] } } as unknown as FormRow['canonical_json'],
};
const widgetPackage = (id: string, label: string, count: number): WidgetPackage => ({
  id, label, available: true, widgets: Array.from({ length: count }, (_, index) => ({
    id: `${id}-${index}`, widgetId: `${id}-${index}`, title: `${label} ${index + 1}`, aqlFunctionId: id === 'vital' && index === 0 ? 'q-bp' : 'q',
    available: true, columns: { value: 'v', time: 't' }, chart: { type: 'line' as const },
  })),
});
const packages = [widgetPackage('vital', 'Vitalzeichen', 6), widgetPackage('labor', 'Labor', 6)];
const functions = [{ id: 'q-bp', packageName: 'x', name: 'bp', description: '', enabled: true, query: 'CONTAINS OBSERVATION o[openEHR-EHR-OBSERVATION.blood_pressure.v2]' }];
const empty: CompositionDefinition = { schemaVersion: '1.0', pages: [{ id: 'p', title: 'Seite', blocks: [], layout: [] }] };
const withDruck: CompositionDefinition = { schemaVersion: '1.0', pages: [{ id: 'p', title: 'Seite', blocks: [{ id: 'b', type: 'form', formId: 'druck' }], layout: [{ id: 'l', element: 'block', blockId: 'b' }] }] };

function setup(composition = empty) {
  const on = { onPackagesChange: vi.fn(), onAddBlock: vi.fn(), onAddLayout: vi.fn() };
  render(<MemoryRouter><DndProvider backend={HTML5Backend}><CompositionPalette composition={composition} allForms={[druck]} ownId="selbst" functions={functions} packages={packages} {...on} /></DndProvider></MemoryRouter>);
  return on;
}
const openWidgets = () => userEvent.click(screen.getByRole('tab', { name: /Widgets/ }));

describe('CompositionPalette', () => {
  it('shows many widgets as closed packages instead of one long list', async () => {
    setup();
    await openWidgets();

    expect(screen.getByRole('tab', { name: 'Widgets 12' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: /Labor 1/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Labor 6' }));
    expect(screen.getByRole('button', { name: /Labor 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Vitalzeichen 1/ })).not.toBeInTheDocument();
  });

  it('puts widgets first that fit the building blocks on the form', async () => {
    setup(withDruck);
    expect(screen.getByRole('button', { name: /Blutdruck messen/ })).toHaveTextContent('drin');
    await openWidgets();

    expect(screen.getByRole('button', { name: 'Passend zu den Bausteinen 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /Vitalzeichen 1/ })).toBeInTheDocument();
  });

  it('adds the widget that is clicked', async () => {
    const { onAddBlock } = setup();
    await userEvent.type(screen.getByRole('searchbox'), 'labor 3');
    await userEvent.click(within(screen.getByRole('region', { name: 'Suchergebnisse' })).getByRole('button', { name: /Labor 3/ }));

    expect(onAddBlock).toHaveBeenCalledWith(expect.objectContaining({ type: 'data', widgetId: 'labor-2', widgetPackageId: 'labor', display: 'trend' }));
  });

  it('adds building blocks and layout elements by click as well', async () => {
    const { onAddBlock, onAddLayout } = setup();
    await userEvent.click(screen.getByRole('button', { name: /Blutdruck messen/ }));
    expect(onAddBlock).toHaveBeenCalledWith(expect.objectContaining({ type: 'form', formId: 'druck', title: 'Blutdruck messen' }));

    await userEvent.click(screen.getByRole('tab', { name: 'Layout' }));
    await userEvent.click(screen.getByRole('button', { name: '2 Spalten' }));
    expect(onAddLayout).toHaveBeenCalledWith(expect.objectContaining({ element: 'TwoColumnRow' }));
  });

  it('narrows a form to chosen packages, and offers all again without a list', async () => {
    const { onPackagesChange } = setup();
    await openWidgets();
    await userEvent.click(screen.getByRole('button', { name: /Pakete für dieses Formular/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Labor/ }));
    expect(onPackagesChange).toHaveBeenLastCalledWith(['vital']);
    await userEvent.click(screen.getByRole('button', { name: 'Alle' }));
    expect(onPackagesChange).toHaveBeenLastCalledWith(undefined);
  });

  it('hides packages the form does not use', async () => {
    setup({ ...empty, widgetPackageIds: ['vital'] });
    await openWidgets();
    expect(screen.queryByRole('button', { name: /^Labor/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pakete für dieses Formular/ })).toHaveTextContent('1 von 2');
  });
});
