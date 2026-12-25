import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useDrag } from 'react-dnd';
import { ReactFormBuilder } from 'react-form-builder2';
import { DraggableFolderHeader, templateDrag } from '../pages/FormBuilder';
import { DesignerShell } from './DesignerShell';
import { canvasStore } from './formCanvasStore';
import { canvasToCanonical, paletteFields, createFieldMatcher, templateGroupKey } from './formCanvasAdapter';
import { orderedGroupChildren } from '../adapters/formBuilderAdapter';

const Canvas = ReactFormBuilder as any;
const field = (id: string, parentId?: string) => ({
  id, element: 'TextInput', label: id, field_name: id, parentId,
});
const group = (ids: string[]) => ({
  id: 'group', element: 'FieldSet', label: 'Group', isContainer: true, childItems: [...ids, null],
});

function Tool({ id }: { id: string }) {
  const [, drag] = useDrag({
    type: 'card',
    item: () => ({
      index: -1, id: 'new-' + id, data: { element: id === 'bundle' ? 'FieldSet' : 'TextInput', label: id },
      onCreate: () => id === 'bundle'
        ? [group(['child']), { ...field('child', 'group'), col: 0 }] : field(id),
    }),
  });
  return <div ref={drag}>Add {id}</div>;
}

function mount(data: any[]) {
  const save = vi.fn();
  const { container } = render(<DesignerShell kind="clinical-form" dragAndDrop>
    <Tool id="A" /><Tool id="B" /><Tool id="bundle" />
    <Canvas data={data} hideToolbar wrapDnd={false} variables={{}} onPost={save} />
  </DesignerShell>);
  const handle = (id: string) => container.querySelector(`[data-drag-id="${id}"]`)!;
  return { save, container, handle };
}

// jsdom has no DragEvent constructor. Dispatch the browser events through
// the real HTML5 backend, including coordinates for the before/after split.
function drag(source: Element, target: Element, y = 10, cancel = false) {
  const dataTransfer = { types: [], setData() {} };
  for (const type of ['dragstart', 'dragenter', 'dragover', ...(cancel ? [] : ['drop']), 'dragend']) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    fireEvent(type === 'dragstart' || type === 'dragend' ? source : target, event);
  }
}

it('keeps the previous palette field when dropping into an empty group', () => {
  const { save, container } = mount([group([])]);
  drag(screen.getByText('Add A'), container.querySelector('.form-place-holder-hidden')!);
  drag(screen.getByText('Add B'), container.querySelector('.rfb-slot.empty')!);
  expect(save).toHaveBeenCalledTimes(2);
  expect(canvasStore.getData().map(i => i.id)).toEqual(['group', 'A', 'B']);
  expect(canvasStore.getData()[0].childItems).toEqual(['B', null]);
});

it('settles only the dropped card once and respects reduced motion', () => {
  const animated: Element[] = [];
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true, value(this: Element, _frames: Keyframe[], options: KeyframeAnimationOptions) {
      expect(options.duration).toBe(360);
      animated.push(this);
    },
  });
  try {
    let reduce = false;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reduce && query === '(prefers-reduced-motion: reduce)',
    }));
    const { handle, container, save } = mount([field('X'), field('Y')]);
    drag(handle('X'), handle('Y'), 10, true);
    drag(handle('X'), handle('Y'), -10);
    expect(animated).toHaveLength(0);
    drag(screen.getByText('Add bundle'), container.querySelector('.form-place-holder-hidden')!);
    expect(animated).toEqual([handle('group').closest('.rfb-item')]);
    drag(handle('X'), handle('child'));
    expect(animated).toHaveLength(2);
    expect(animated[1]).toBe(handle('X').closest('.rfb-item'));
    reduce = true;
    drag(handle('X'), handle('Y'));
    expect(animated).toHaveLength(2);
    expect(save).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(Element.prototype, 'animate', original);
    else Reflect.deleteProperty(Element.prototype, 'animate');
  }
});

it('inserts beside a nested field and keeps editor, preview and canonical order identical', () => {
  const { save, handle } = mount([group(['X', 'Y']), field('X', 'group'), field('Y', 'group')]);
  drag(screen.getByText('Add A'), handle('X'));
  expect(save).toHaveBeenCalledTimes(1);
  const items = canvasStore.getData();
  expect(items[0].childItems).toEqual(['X', 'A', 'Y', null]);
  expect(orderedGroupChildren(items, items[0]).map(i => i.id)).toEqual(['X', 'A', 'Y']);
  const layout = canvasToCanonical(items, { bindings: {} }).layout as any;
  expect(layout.children[0].children[0].children.map((i: any) => i.id)).toEqual(['X', 'A', 'Y']);
});

it('does not save hover, cancellation or a no-op, then saves a reorder once', () => {
  const { save, handle } = mount([field('X'), field('Y')]);
  drag(handle('X'), handle('Y'), 10, true);
  drag(handle('X'), handle('Y'), -10);
  expect(save).not.toHaveBeenCalled();
  drag(handle('X'), handle('Y'));
  expect(save).toHaveBeenCalledTimes(1);
  expect(canvasStore.getData().map(i => i.id)).toEqual(['Y', 'X']);
});

it('shows preview and guide during drag and removes both immediately on cancellation', () => {
  const { handle, container, save } = mount([field('X'), field('Y')]);
  const source = handle('X');
  const dataTransfer = { types: [], setData() {} };
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragEnter(handle('Y'), { dataTransfer });
  expect(document.querySelector('.rfb-drag-preview')).toHaveTextContent('X');
  expect(container.querySelector('.dnd-insertion-line')).toBeInTheDocument();
  fireEvent.dragEnd(source, { dataTransfer });
  expect(document.querySelector('.rfb-drag-preview')).toBeNull();
  expect(container.querySelector('.dnd-insertion-line')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('publishes a group and its children together and rejects a move into its own subtree', () => {
  const { save, handle, container } = mount([]);
  drag(screen.getByText('Add bundle'), container.querySelector('.form-place-holder')!);
  expect(save.mock.calls[0][0].task_data.map((i: any) => i.id)).toEqual(['group', 'child']);
  drag(handle('group'), handle('child'));
  expect(save).toHaveBeenCalledTimes(1);
});

it('swaps occupied columns only inside the same row', () => {
  const { handle, save } = mount([
    { id: 'row', element: 'TwoColumnRow', isContainer: true, childItems: ['X', 'Y'] },
    field('X', 'row'), field('Y', 'row'),
  ]);
  drag(screen.getByText('Add A'), handle('X'));
  expect(save).not.toHaveBeenCalled();
  drag(handle('X'), handle('Y'));
  expect(save).toHaveBeenCalledTimes(1);
  expect(canvasStore.getData()[0].childItems).toEqual(['Y', 'X']);
});

it('moves nested items with the keyboard and keeps slot indices contiguous', () => {
  const { save, handle } = mount([group(['X', 'Y']), field('X', 'group'), field('Y', 'group')]);
  fireEvent.keyDown(handle('X'), { key: 'ArrowDown' });
  expect(save).toHaveBeenCalledTimes(1);
  expect(canvasStore.getData()[0].childItems).toEqual(['Y', 'X', null]);
  expect(canvasStore.getData().slice(1).map(i => i.col)).toEqual([1, 0]);
});

it('matches renamed bindings and exact names without hiding fields with a common prefix', () => {
  const matches = createFieldMatcher([{ field_name: 'pressure_systolic' }, {
    field_name: 'renamed', custom_metadata: { binding: { path: '/test', templateAlias: 'a' } },
  }]);
  expect(matches({ fieldName: 'pressure' })).toBe(false);
  expect(matches({ fieldName: 'pressure_systolic' })).toBe(true);
  expect(matches({ fieldName: 'old', openehrPath: '/test', templateAlias: 'a' })).toBe(true);
});

it('separates equal labels under different template parents and bindings', () => {
  const parent = { parentName: 'Status', parentTechnicalName: 'entry1' };
  expect(templateGroupKey(parent)).not.toBe(templateGroupKey({ ...parent, parentTechnicalName: 'entry2' }));
  const cluster = { ...parent, parentPath: 'doc/first/entry1' };
  expect(templateGroupKey(cluster)).not.toBe(templateGroupKey({ ...cluster, parentPath: 'doc/second/entry1' }));
  const matches = createFieldMatcher([{ field_name: 'value', custom_metadata: { binding: { path: '/first' } } }]);
  expect(matches({ technicalName: 'value', openehrPath: '/second' })).toBe(false);
});

it('moves a field out of a group without leaving a stale slot', () => {
  const { handle, save } = mount([group(['X', 'Y']), field('Z'), field('X', 'group'), field('Y', 'group')]);
  drag(handle('X'), handle('Z'), -10);
  expect(save).toHaveBeenCalledTimes(1);
  const items = canvasStore.getData();
  expect(items.map(i => i.id)).toEqual(['group', 'X', 'Z', 'Y']);
  expect(items[0].childItems).toEqual(['Y', null]);
  expect(items[1].parentId).toBeUndefined();
  expect(items[3].col).toBe(0);
});

it('positions the preview from live movement, never from the stale dragstart coordinate', () => {
  const { handle } = mount([field('X')]);
  const source = handle('X');
  const dataTransfer = { types: [], setData() {} };
  const send = (target: Element, type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 50 });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    fireEvent(target, event);
  };
  send(source, 'dragstart', 10);
  const preview = document.querySelector<HTMLElement>('.rfb-drag-preview')!;
  expect(preview).not.toBeVisible();
  send(document.body, 'dragenter', 100);
  expect(preview).toBeVisible();
  expect(preview.style.transform).toBe('translate3d(114px, 64px, 0)');
  send(document.body, 'dragover', 120);
  expect(preview.style.transform).toBe('translate3d(134px, 64px, 0)');
  send(source, 'dragend', 120);
  send(document.body, 'dragover', 200);
  expect(preview.style.transform).toBe('translate3d(134px, 64px, 0)');
});

it('a dropped folder repeats as often as the node of the template it stands for', () => {
  const inFolder = (parentName: string, technicalName: string, repeat = {}) => ({
    fieldName: `t_${technicalName}`, technicalName, label: technicalName, rmType: 'DV_TEXT', templateAlias: 't', openehrPath: `/${technicalName}`, parentName, ...repeat,
  });
  const folders = {
    Messung: [inFolder('Messung', 'systolisch', { parentRepeatable: true, parentRepeatMin: 0, parentRepeatMax: 3 })],
    Verordnung: [inFolder('Verordnung', 'arzneimittel', { parentRepeatable: true, parentRepeatMin: 1, parentRepeatMax: -1, parentRequiredWithin: '/order' })],
    // The form already has a repeatable group of this name.
    Blutdruck: [inFolder('Blutdruck', 'messort')],
  };
  const { container } = render(<DesignerShell kind="clinical-form" dragAndDrop>
    {Object.entries(folders).map(([name, fields]) => <DraggableFolderHeader key={name} groupName={name} childFields={fields} isExpanded onClick={() => {}} />)}
    <Canvas data={[{ ...group([]), label: 'Blutdruck', custom_metadata: { repeatable: true, repeatMin: 0, repeatMax: -1 } }]} hideToolbar wrapDnd={false} variables={{}} onPost={vi.fn()} />
  </DesignerShell>);
  for (const header of container.querySelectorAll('.tree-folder-header')) drag(header, container.querySelector('.form-place-holder-hidden')!);
  const layout = canvasToCanonical(canvasStore.getData(), { bindings: {} }).layout as any;
  const groups = layout.children.flatMap((row: any) => row.children ?? [row]).flatMap((node: any) => (node.type === 'container' ? [node] : node.children ?? []))
    .filter((node: any) => node.id !== 'group');
  expect(Object.fromEntries(groups.map(({ label, repeatable, repeatMin, repeatMax, requiredWithin }: any) => [label, repeatable ? [repeatMin, repeatMax, requiredWithin] : 'once']))).toEqual({
    Messung: [0, 3, undefined], Verordnung: [1, -1, '/order'], Blutdruck: 'once',
  });
});

it('preserves clinical option metadata on single and grouped template drops', () => {
  const option = { value: 'at0001', text: 'Keine', rmValue: 'None', terminology: 'local', ordinal: 0 };
  for (const names of [undefined, new Set<string>()]) {
    const drag = templateDrag({ fieldName: 'pain', label: 'Pain', rmType: 'DV_ORDINAL', options: [option] }, names);
    const item = drag.onCreate(drag.data);
    expect(item.options[0]).toMatchObject(option);
    expect(item.options[0]).not.toBe(option);
  }
});

it('does not evaluate unrelated drop targets at pickup', () => {
  const unrelated = { ...field('Y'), get custom_metadata() { return { protectedRoot: false }; } };
  const { handle } = mount([field('X'), unrelated]);
  const check = vi.spyOn(unrelated, 'custom_metadata', 'get');
  const dataTransfer = { types: [], setData() {} };
  fireEvent.dragStart(handle('X'), { dataTransfer });
  expect(check).not.toHaveBeenCalled();
  fireEvent.dragEnter(handle('Y'), { dataTransfer });
  expect(check).toHaveBeenCalled();
  fireEvent.dragEnd(handle('X'), { dataTransfer });
  check.mockRestore();
});

it('uses the package alias for placement without claiming another template’s identical path', () => {
  const field = { templateId: 'onehr_mobilitaet.v1', templateAlias: 'mobilitätsverlauf', openehrPath: '/zeit' };
  const [local, other] = paletteFields([field, { ...field, templateId: 'other' }], {
    id: 'onehr_mobilitaet.v1', alias: 'mobilitaet',
  });
  const matches = createFieldMatcher([{ custom_metadata: { binding: { templateAlias: 'mobilitaet', path: '/zeit' } } }]);
  expect(matches(local)).toBe(true);
  expect(matches(other)).toBe(false);
  expect(field.templateAlias).toBe('mobilitätsverlauf');
});
