import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { CompositionBlock, CompositionPage } from 'core';
import { CompositionPageLayout } from './CompositionPageLayout';

const blocks: CompositionBlock[] = ['a', 'b', 'c'].map(id => ({ id, type: 'text', content: id, column: 2 }));
const page: CompositionPage = {
  id: 'one', title: 'Test', columns: 2, blocks,
  layout: [
    { id: 'group', element: 'FieldSet', label: 'Befund' },
    { id: 'three', element: 'ThreeColumnRow', parentId: 'group', column: 2 },
    { id: 'title', element: 'Header', content: 'Verlauf', parentId: 'group', column: 1 },
    { id: 'two', element: 'TwoColumnRow', parentId: 'three', column: 3 },
    { id: 'a-slot', element: 'block', parentId: 'two', column: 2, blockId: 'a' },
    { id: 'b-slot', element: 'block', parentId: 'two', column: 1, blockId: 'b' },
    { id: 'c-slot', element: 'block', parentId: 'three', column: 1, blockId: 'c' },
  ],
};
const renderBlock = (block: CompositionBlock, width: number) => <input key={block.id} aria-label={block.id} data-width={width} />;

it('uses nested layout slots, preserves gaps and keeps existing editors when a sibling is hidden', () => {
  const view = render(<CompositionPageLayout page={page} renderBlock={renderBlock} />);
  const group = view.getByText('Befund').parentElement!;
  const three = group.querySelector('.clinical-grid > .clinical-grid')!;
  expect(three.previousElementSibling?.textContent).toBe('Verlauf');
  expect(three.children).toHaveLength(3);
  expect(three.children[1].childElementCount).toBe(0);
  expect(three.children[2].querySelector('.clinical-grid')?.children).toHaveLength(2);
  expect(view.getAllByRole('textbox').map(el => el.getAttribute('aria-label'))).toEqual(['c', 'b', 'a']);
  const field = view.getByLabelText('a');
  expect(field.getAttribute('data-width')).toBe('1');
  view.rerender(<CompositionPageLayout page={{ ...page, blocks: blocks.slice(0, 2) }} renderBlock={renderBlock} />);
  expect(view.getByLabelText('a')).toBe(field);
  expect(view.queryByLabelText('c')).toBeNull();
});

it('keeps unplaced legacy blocks and clamps their page spans without duplicating them', () => {
  const view = render(<CompositionPageLayout page={{ ...page, columns: 1, layout: [page.layout[4]] }} renderBlock={renderBlock} />);
  expect(view.getAllByRole('textbox').map(el => el.getAttribute('data-width'))).toEqual(['1', '1', '1']);
});
