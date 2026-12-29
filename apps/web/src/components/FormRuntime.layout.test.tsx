import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import FormRuntime from './FormRuntime';
import { canonicalToFormBuilder, formBuilderToCanonical } from '../adapters/formBuilderAdapter';

it.each([2, 3])('round-trips an explicit top-level group with %i responsive columns', count => {
  const columns = Array.from({ length: count }, (_, i) => ({
    type: 'column', spanLarge: count === 3 ? 4 : i ? 8 : 4, spanMedium: 6, spanSmall: 12,
    children: [{ id: 'name' + i, type: 'input-text', label: 'Wert ' + i }],
  }));
  const original = {
    id: 'case', name: 'Beispiel', version: '1.0.0', sourceTemplates: [], locales: { en: {} }, bindings: {},
    layout: { type: 'form', children: [{ type: 'container', id: 'group', label: 'Messwerte', children: [
      { type: 'row', id: 'row', gap: '14px', children: columns },
    ] }] },
  };
  const saved = formBuilderToCanonical(canonicalToFormBuilder(original as any), original as any);
  const reopened = canonicalToFormBuilder(saved);
  expect(reopened.find(item => item.id === 'group').childItems).toEqual(['row', null]);
  const view = render(<FormRuntime definition={saved} showSubmit={false} showHeader={false} />);
  const row = view.getByText('Messwerte').closest('section')!.querySelector<HTMLElement>('.form-row-grid')!;
  expect(row.style.gap).toBe('14px');
  expect(row.children).toHaveLength(count);
  columns.forEach((column, i) => {
    const slot = row.children[i] as HTMLElement;
    expect(slot.textContent).toContain('Wert ' + i);
    expect(slot.style.getPropertyValue('--span-large')).toBe(String(column.spanLarge));
    expect(slot.style.getPropertyValue('--span-medium')).toBe('6');
    expect(slot.style.getPropertyValue('--span-small')).toBe('12');
  });
});

it('respects initially collapsed groups and preserves their input when toggled', () => {
  const definition = {
    id: 'grouped', name: 'Beispiel', version: '1.0.0', sourceTemplates: [], locales: { en: {} }, bindings: {},
    layout: { type: 'form', children: [{
      type: 'container', id: 'group', label: 'Weitere Angaben', collapsible: true, initiallyCollapsed: true,
      children: [{ id: 'note', type: 'input-text', label: 'Notiz' }],
    }] },
  };
  const saved = formBuilderToCanonical(canonicalToFormBuilder(definition as any), definition as any);
  const view = render(<FormRuntime definition={saved} initialValues={{ note: 'Beispiel' }} showSubmit={false} />);
  const summary = view.getByText('Weitere Angaben');
  const group = summary.closest('details')!;
  expect(group.open).toBe(false);
  summary.click();
  expect(group.open).toBe(true);
  const field = view.getByDisplayValue('Beispiel');
  summary.click();
  summary.click();
  expect(view.getByDisplayValue('Beispiel')).toBe(field);
});
