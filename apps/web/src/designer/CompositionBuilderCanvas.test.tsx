import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { COMPOSITION_SCHEMA_VERSION, type CompositionDefinition } from 'core';
import { CompositionBuilderCanvas } from './CompositionBuilderCanvas';

const mounts = vi.hoisted(() => [] as any[]);

vi.mock('react-form-builder2', async () => {
  const React = await import('react');
  return {
    default: { Registry: { register: () => {} } },
    ReactFormBuilder: (props: any) => {
      React.useEffect(() => {
        mounts.push(props);
      }, []);
      return null;
    },
  };
});
vi.mock('react-form-builder2/dist/app.css', () => ({}));
vi.mock('react-dnd', () => ({ useDrop: () => [{ isOver: false }, () => undefined] }));

function baseComposition(): CompositionDefinition {
  return {
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    pages: [
      {
        id: 'page-1',
        title: 'Aufnahme',
        blocks: [
          { id: 'block-a', type: 'text', title: 'A', content: 'A Text' },
          { id: 'block-b', type: 'text', title: 'B', content: 'B Text' },
        ],
        layout: [
          { id: 'layout-a', element: 'block', blockId: 'block-a' },
          { id: 'layout-b', element: 'block', blockId: 'block-b' },
        ],
      },
      {
        id: 'page-2',
        title: 'Zweite Seite',
        blocks: [{ id: 'block-c', type: 'text', title: 'C', content: 'C Text' }],
        layout: [{ id: 'layout-c', element: 'block', blockId: 'block-c' }],
      },
    ],
  };
}

function removeBlockB(definition: CompositionDefinition): CompositionDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id === 'page-1'
        ? {
            ...page,
            blocks: page.blocks.filter((block) => block.id !== 'block-b'),
            layout: page.layout.filter((entry) => entry.blockId !== 'block-b'),
          }
        : page,
    ),
  };
}

function renamePage1(definition: CompositionDefinition, title: string): CompositionDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) => (page.id === 'page-1' ? { ...page, title } : page)),
  };
}

beforeEach(() => {
  mounts.length = 0;
});

describe('CompositionBuilderCanvas external sync', () => {
  it('remounts on external page changes, reads fresh definitions on post/load and remounts page switches once', async () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const initial = baseComposition();
    const canvas = (definition: CompositionDefinition, activePageId = 'page-1') => (
      <CompositionBuilderCanvas definition={definition} activePageId={activePageId} onChange={onChange} onSelect={onSelect} />
    );

    const { rerender } = render(canvas(initial));
    await waitFor(() => expect(mounts).toHaveLength(1));

    // (a) external change to the active page (undo removes block b) -> remount with new items
    const afterUndo = removeBlockB(initial);
    rerender(canvas(afterUndo));
    await waitFor(() => expect(mounts).toHaveLength(2));
    const remountedItems = await mounts[1].onLoad();
    expect(remountedItems.map((item: any) => item.id)).toEqual(['layout-a']);

    // (b) old mount posts after a later title edit -> onChange keeps the new title
    const renamed = renamePage1(afterUndo, 'Neue Aufnahme');
    rerender(canvas(renamed));
    await mounts[0].onPost({ task_data: await mounts[0].onLoad() });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const postedDefinition = onChange.mock.calls[onChange.mock.calls.length - 1][0] as CompositionDefinition;
    expect(postedDefinition.pages.find((page) => page.id === 'page-1')?.title).toBe('Neue Aufnahme');

    // (c) rerendering with the canvas-posted definition does not remount
    rerender(canvas(postedDefinition));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mounts).toHaveLength(2);

    // (d) switching page remounts exactly once
    rerender(canvas(postedDefinition, 'page-2'));
    await waitFor(() => expect(mounts).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mounts).toHaveLength(3);
  });
});

it('keeps five reordered siblings in distinct group slots across save and reload', async () => {
  const onChange = vi.fn();
  const definition = baseComposition();
  const page = definition.pages[0];
  page.blocks = [];
  page.layout = [{ id: 'g', element: 'FieldSet', label: 'Gruppe' }];
  const canvas = (value: CompositionDefinition) =>
    <CompositionBuilderCanvas definition={value} activePageId="page-1" onChange={onChange} onSelect={vi.fn()} />;
  const first = render(canvas(definition));
  await waitFor(() => expect(mounts).toHaveLength(1));
  mounts[0].onPost([...mounts[0].data, ...[3, 0, 4, 2, 1].map(col => ({
    id: 'n' + col, parentId: 'g', col, element: 'Paragraph', content: String(col),
  }))]);
  const saved = onChange.mock.calls[0][0];
  first.unmount();
  render(canvas(saved));
  await waitFor(() => expect(mounts).toHaveLength(2));
  expect(mounts[1].data[0].childItems).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', null]);
  expect(mounts[1].data.slice(1).map((child: any) => child.col)).toEqual([0, 1, 2, 3, 4]);
});
