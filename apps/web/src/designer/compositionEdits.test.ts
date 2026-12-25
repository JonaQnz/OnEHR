import { describe, expect, it } from 'vitest';
import { normalizeCompositionDefinition, type CompositionDefinition } from 'core';
import { duplicateBlock, movePage, removeEntry, setPageColumns } from './compositionEdits';

const definition = (): CompositionDefinition => ({ schemaVersion: '1.0', pages: [
  { id: 'p1', title: 'Eins', columns: 3, blocks: [
    { id: 'a', type: 'text', content: 'A', column: 3 }, { id: 'b', type: 'text', content: 'B' }, { id: 'c', type: 'text', content: 'C' },
  ], layout: [
    { id: 'la', element: 'block', blockId: 'a' },
    { id: 'group', element: 'FieldSet', label: 'Gruppe' },
    { id: 'row', element: 'TwoColumnRow', parentId: 'group' },
    { id: 'lb', element: 'block', blockId: 'b', parentId: 'row', column: 1 },
    { id: 'lc', element: 'block', blockId: 'c' },
  ] },
  { id: 'p2', title: 'Zwei', blocks: [], layout: [] },
] });
const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('compositionEdits', () => {
  it('removes a group with everything inside it, however deep', () => {
    const page = removeEntry(definition(), 'group').pages[0]!;
    expect([ids(page.layout), ids(page.blocks)]).toEqual([['la', 'lc'], ['a', 'c']]);
  });

  it('puts a copy right behind the block', () => {
    const result = duplicateBlock(definition(), 'la', { blockId: 'a2', layoutId: 'la2' });
    expect(ids(result.pages[0]!.layout).slice(0, 2)).toEqual(['la', 'la2']);
    expect(result.pages[0]!.blocks[1]).toMatchObject({ id: 'a2', content: 'A', column: 3 });
    expect(() => normalizeCompositionDefinition(result)).not.toThrow();
  });

  it('puts the copy of a block in a row below that row', () => {
    const result = duplicateBlock(definition(), 'lb', { blockId: 'b2', layoutId: 'lb2' });
    expect(result.pages[0]!.layout.find((entry) => entry.id === 'lb2')).toEqual({ id: 'lb2', element: 'block', blockId: 'b2', parentId: 'group' });
    expect(() => normalizeCompositionDefinition(result)).not.toThrow();
  });

  it('narrows blocks that are wider than the page has columns', () => {
    const page = setPageColumns(definition(), 'p1', 2).pages[0]!;
    expect([page.columns, page.blocks.map((block) => block.column)]).toEqual([2, [2, undefined, undefined]]);
  });

  it('moves a page, but not beyond the ends', () => {
    expect(ids(movePage(definition(), 'p1', 1).pages)).toEqual(['p2', 'p1']);
    expect(ids(movePage(definition(), 'p1', -1).pages)).toEqual(['p1', 'p2']);
  });
});
