import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import FormRuntime from './FormRuntime';

// A blood pressure, and an order that nobody has to give. Once someone does,
// it needs the name of the drug.
const field = (id: string, path: string, extra = {}) => ({
  id, name: id, label: id, type: 'input-text', binding: { templateAlias: 't', path, rmType: 'DV_TEXT' }, ...extra,
});
const definition = {
  id: 'form', name: 'Kurve', version: '1.0.0', locales: { en: {} }, bindings: {},
  sourceTemplates: [{ alias: 't', id: 't.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children: [
    field('Blutdruck', '/pressure/value'),
    field('Auftragsnummer', '/order/number'),
    { type: 'container', id: 'activities', label: 'Verordnung', repeatable: true, repeatMin: 1, repeatMax: -1, requiredWithin: '/order', children: [
      field('Arzneimittel', '/order/activity/drug', { requiredWithin: '/order' }),
      field('Hinweis', '/order/activity/note'),
    ] },
  ] },
} as any;

const input = (label: string) => screen.getByRole('textbox', { name: new RegExp(label) });
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });

describe('FormRuntime and the optional parts of a template', () => {
  it('completes a form whose optional part nobody has started', async () => {
    const onSubmit = vi.fn();
    render(<FormRuntime definition={definition} onSubmit={onSubmit} />);
    expect(input('Arzneimittel')).not.toHaveAttribute('aria-required');
    type('Blutdruck', '120');
    fireEvent.click(screen.getByRole('button', { name: /senden|speichern|abschließen/i }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });

  it('marks and demands a field from the moment its part is started', async () => {
    const onSubmit = vi.fn();
    render(<FormRuntime definition={definition} onSubmit={onSubmit} />);
    type('Hinweis', 'zur Nacht');
    expect(input('Arzneimittel')).toHaveAttribute('aria-required', 'true');
    fireEvent.click(screen.getByRole('button', { name: /senden|speichern|abschließen/i }));
    expect(await screen.findByText('Arzneimittel ist ein Pflichtfeld.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    type('Arzneimittel', 'Ramipril');
    expect(input('Arzneimittel')).toHaveAttribute('aria-required', 'true');
    type('Arzneimittel', '');
    type('Hinweis', '');
    expect(input('Arzneimittel')).not.toHaveAttribute('aria-required');
  });

  it('marks the column of a table as well', () => {
    const [pressure, number, group] = definition.layout.children;
    const table = { ...definition, layout: { type: 'form', children: [pressure, number, { ...group, displayMode: 'table' }] } };
    render(<FormRuntime definition={table} showSubmit={false} />);
    const heading = () => screen.getByRole('columnheader', { name: /Arzneimittel/ }).textContent;
    expect(heading()).toBe('Arzneimittel');
    type('Auftragsnummer', '4711');
    expect(heading()).toBe('Arzneimittel *');
  });

  it('shows a hidden field as soon as the form cannot do without it', () => {
    const flat = { ...definition, layout: { type: 'form', children: [
      field('Auftragsnummer', '/order/number'), field('Auftraggeber', '/order/requester', { requiredWithin: '/order' }),
    ] } };
    render(<FormRuntime definition={flat} hiddenFieldIds={['Auftraggeber']} showSubmit={false} />);
    expect(screen.queryByText('Auftraggeber')).toBeNull();
    type('Auftragsnummer', '4711');
    expect(input('Auftraggeber')).toHaveAttribute('aria-required', 'true');
  });
});
