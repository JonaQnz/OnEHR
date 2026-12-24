import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OptionalGroups, optionalGroups } from './OptionalGroups';
import FormRuntime from './FormRuntime';

it('toggles optional sections per block, leaving required and unrelated fields intact', () => {
  const panel = (id: string, required = false) => ({
    type: 'container', id, label: id, collapsible: true, initiallyCollapsed: true,
    children: [{ type: 'row', children: [1, 2].map(n => ({ type: 'column', children: [
      { type: 'input-text', id: id + n, label: id + n, required: required && n === 1 },
    ] })) }],
  });
  const definition = {
    id: 'case', name: 'Beispiel', version: '1.0.0', sourceTemplates: [], locales: {}, bindings: {},
    layout: { type: 'form', children: [panel('Details'), panel('Kern', true)] },
  } as any;
  const groups = optionalGroups(definition);
  expect(groups).toEqual([{ label: 'Details', ids: ['Details1', 'Details2'] }]);
  const change = vi.fn();
  const view = (hidden: string[]) => <>
    <OptionalGroups groups={groups} hidden={hidden} onChange={change}/>
    <FormRuntime definition={definition} hiddenFieldIds={hidden} showSubmit={false}/>
  </>;
  const ui = render(view(['Kern2']));
  fireEvent.click(ui.getByRole('checkbox'));
  expect(change).toHaveBeenCalledWith(['Kern2', 'Details1', 'Details2']);
  ui.rerender(view(change.mock.calls[0][0]));
  expect(ui.container.querySelectorAll('summary')).toHaveLength(1);
  expect(ui.getByText('Kern')).toBeInTheDocument();
  fireEvent.click(ui.getByRole('checkbox'));
  expect(change).toHaveBeenLastCalledWith(['Kern2']);
  ui.rerender(view(['Details1']));
  expect(ui.getByRole('checkbox')).toBePartiallyChecked();
  expect(ui.container.querySelectorAll('summary')).toHaveLength(2);
});
