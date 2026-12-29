import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CompositionBlock, CompositionDefinition } from 'core';
import { CompositionInspector } from './CompositionInspector';
import type { FormRow, WidgetPackage } from '../palette/paletteModel';

const forms: FormRow[] = [
  { id: 'v1', name: 'Blutdruck', status: 'archived', version: '1.0.0' },
  { id: 'v2', parent_id: 'v1', name: 'Blutdruck', status: 'published', version: '1.1.0' },
];
const packages: WidgetPackage[] = [{ id: 'vital', label: 'Vitalzeichen', available: true, widgets: [
  { id: 'w', widgetId: 'w', title: 'Verlauf', available: true, columns: { value: 'v', time: 't' }, chart: { type: 'line' } },
] }];
const widget: CompositionBlock = { id: 'b', type: 'data', title: 'Verlauf', widgetId: 'w', display: 'trend', chartType: 'line', valueColumn: 'v', timeColumn: 't' };
const fields = { v1: [{ id: 'sys', label: 'Systolisch', required: true }, { id: 'pos', label: 'Position', required: false }] };

function setup(block: CompositionBlock) {
  const state: { composition: CompositionDefinition } = { composition: { schemaVersion: '1.0', pages: [{ id: 'p', title: 'Seite', blocks: [block], layout: [{ id: 'l', element: 'block', blockId: 'b' }] }] } };
  function Harness() {
    const [composition, setComposition] = useState(state.composition);
    const [selected, setSelected] = useState<string | null>('l');
    state.composition = composition;
    return <CompositionInspector name="Aufnahme" onNameChange={() => {}} composition={composition} page={composition.pages[0]!} selectedId={selected} onSelect={setSelected}
      allForms={forms} ownId="selbst" widgetPackages={packages} fields={fields} groups={{}} onRemovePage={() => {}} apply={(change) => setComposition(change)} beginTextEdit={() => {}} commitTextEdit={() => {}} />;
  }
  render(<Harness />);
  return () => state.composition.pages[0]!;
}

describe('CompositionInspector', () => {
  it('updates an outdated building block with one click', async () => {
    const page = setup({ id: 'b', type: 'form', formId: 'v1', title: 'Blutdruck' });
    expect(screen.getByRole('status')).toHaveTextContent('Version 1.1.0 ist veröffentlicht');

    await userEvent.click(screen.getByRole('button', { name: 'Aktualisieren' }));
    expect(page().blocks[0]).toMatchObject({ formId: 'v2', title: 'Blutdruck' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('hides and renames fields, but never hides a required one', async () => {
    const page = setup({ id: 'b', type: 'form', formId: 'v1' });
    expect(screen.getByRole('button', { name: 'Systolisch anzeigen' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Systolisch umbenennen' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name für Systolisch' }), 'Oberer Wert');
    await userEvent.click(screen.getByRole('button', { name: 'Position anzeigen' }));
    expect(page().blocks[0]).toMatchObject({ hiddenFieldIds: ['pos'], fieldLabelOverrides: { sys: 'Oberer Wert' } });

    await userEvent.click(screen.getByRole('button', { name: 'Position anzeigen' }));
    await userEvent.click(screen.getByRole('button', { name: 'Systolisch umbenennen' }));
    expect(page().blocks[0]).toMatchObject({ hiddenFieldIds: undefined, fieldLabelOverrides: undefined });
  });

  it('changes how a widget is drawn and leads back to its own chart', async () => {
    const page = setup(widget);
    expect(screen.getByRole('button', { name: 'Matrix' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Kennzahl' }));
    expect(page().blocks[0]).toMatchObject({ display: 'metric', chartType: undefined });
    await userEvent.click(screen.getByRole('button', { name: 'Wie im Widget: Linie' }));
    expect(page().blocks[0]).toMatchObject({ display: 'trend', chartType: 'line' });
  });

  it('sets and clears the normal range', async () => {
    const page = setup(widget);
    await userEvent.click(screen.getByRole('button', { name: /Normalbereich/ }));
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Normal bis' }), '140');
    expect(page().blocks[0]).toMatchObject({ referenceRange: { max: 140 } });
    await userEvent.clear(screen.getByRole('spinbutton', { name: 'Normal bis' }));
    expect(page().blocks[0]).toMatchObject({ referenceRange: undefined });
  });

  it('duplicates and removes the selected element', async () => {
    const page = setup(widget);
    await userEvent.click(screen.getByRole('button', { name: 'Duplizieren' }));
    expect(page().blocks).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Entfernen' }));
    expect(page().blocks.map((block) => block.id)).toEqual(['b']);
    expect(screen.getByLabelText('Seitentitel')).toHaveValue('Seite');
  });
});
