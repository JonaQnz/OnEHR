import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ReactFormBuilder } from 'react-form-builder2';
import { useCanvasBridge } from './useCanvasBridge';
import { FieldPropertiesEditor } from './inspector/FieldPropertiesEditor';
import { normalizeCanvasItems } from './formCanvasAdapter';
import { canvasStore } from './formCanvasStore';

const Canvas = ReactFormBuilder as any;
function Designer({ data }: { data: any[] }) {
  const [items, setItems] = useState(data);
  const bridge = useCanvasBridge({
    builderItems: items, setBuilderItems: setItems, hydratedItems: data,
    onSave(next) {
      if (normalizeCanvasItems(next)) canvasStore.setData([...next], false);
    },
  });
  return <>
    <Canvas data={data} hideToolbar variables={{}} onLoad={bridge.onLoad} onPost={bridge.onPost}
      renderEditForm={({ updateElement, element }: any) => {
        bridge.bindEditor(updateElement, element);
        return null;
      }} />
    {bridge.activeEditElement && <aside>
      <FieldPropertiesEditor element={bridge.activeEditElement} items={items} onUpdate={updated => {
        bridge.updateElementFnRef.current?.(updated);
        bridge.setActiveEditElement({ ...updated });
      }} />
    </aside>}
  </>;
}

const field = {
  id: 'a', element: 'TextInput', label: 'Name', field_name: 'name', custom_metadata: { type: 'input-text' },
};

it('closes the inspector when deleting the edited field via the button edge', async () => {
  const { container } = render(<Designer data={[field]} />);
  await screen.findByText('Name');
  fireEvent.click(container.querySelector('.fa-edit')!);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'Dropdown' } });
  expect(canvasStore.getData()[0].element).toBe('Dropdown');
  fireEvent.click(container.querySelector('.delete')!);
  expect(canvasStore.getData()).toEqual([]);
  expect(screen.queryByRole('complementary')).toBeNull();
});

it('changes display types and deletes an individual field within a group', async () => {
  const { container } = render(<Designer data={[
    { id: 'g', element: 'FieldSet', childItems: ['a', null], label: 'Group' },
    { ...field, parentId: 'g', col: 0 },
  ]} />);
  await screen.findByText('Name');
  fireEvent.click(container.querySelector('.field-title-bar .fa-edit')!);
  const select = await screen.findByRole('combobox');
  for (const value of ['Dropdown', 'Checkboxes', 'RadioButtons', 'Tags', 'TextInput']) {
    fireEvent.change(select, { target: { value } });
    expect(canvasStore.getData()[1].element).toBe(value);
  }
  fireEvent.click(container.querySelector('.field-title-bar .delete')!);
  expect(screen.queryByText('Name')).toBeNull();
  expect(canvasStore.getData()[0].childItems).toEqual([null]);
});

it('edits a field whose label is null without crashing the inspector', async () => {
  const { container } = render(<Designer data={[{ ...field, label: null, text: 'Text' }]} />);
  await screen.findByText('Ohne Bezeichnung');
  fireEvent.click(container.querySelector('.fa-edit')!);
  const input = await screen.findByDisplayValue('Text');
  fireEvent.change(input, { target: { value: 'Vorname' } });
  fireEvent.blur(input);
  expect(screen.getByText('Vorname')).toBeInTheDocument();
});

it('keeps a removed field out of the group when an already open editor saves', async () => {
  const { container } = render(<Designer data={[
    { id: 'g', element: 'FieldSet', childItems: ['a', 'b', null], label: 'Group' },
    { ...field, parentId: 'g', col: 0 },
    { ...field, id: 'b', parentId: 'g', col: 1, label: 'Other', field_name: 'other' },
  ]} />);
  await screen.findByText('Name');
  fireEvent.click(screen.getByTitle('Group Settings'));
  const input = await screen.findByDisplayValue('Group');
  fireEvent.click(container.querySelector('.field-title-bar .delete')!);
  fireEvent.change(input, { target: { value: 'Updated' } });
  fireEvent.blur(input);
  expect(canvasStore.getData()[0]).toMatchObject({ label: 'Updated', childItems: ['b', null] });
  expect(screen.getByText('Other')).toBeInTheDocument();
});

it('opens group settings and removes all descendants without deleting a sibling', async () => {
  const { container } = render(<Designer data={[
    { id: 'group', element: 'FieldSet', label: 'Outer', childItems: ['inner', null] },
    { id: 'inner', element: 'FieldSet', label: 'Inner', parentId: 'group', childItems: ['a', null] },
    { ...field, parentId: 'inner' },
    { ...field, id: 'other', label: 'Other', field_name: 'other' },
  ]} />);
  await screen.findByText('Name');
  fireEvent.click(screen.getAllByTitle('Group Settings')[0]);
  await screen.findByDisplayValue('Outer');
  fireEvent.click(container.querySelector('.group-header-actions .delete')!);
  expect(canvasStore.getData().map(item => item.id)).toEqual(['other']);
  expect(screen.getByText('Other')).toBeInTheDocument();
  expect(screen.queryByRole('complementary')).toBeNull();
});

it('never runs markup that comes with a form, e.g. from the hub', async () => {
  const { container } = render(<Designer data={[
    { ...field, label: '<b>Name</b><img src=x onerror="window.__hacked=1"><script>window.__hacked=1</script>' },
    { id: 'link', element: 'HyperLink', content: 'Mehr dazu', href: ' JavaScript:alert(1)' },
  ]} />);
  await screen.findAllByText('Name');
  expect(container.querySelector('[onerror], script')).toBeNull();
  expect(container.querySelector('a[href*="cript:"]')).toBeNull();
});
