import type { CompositionDefinition, CompositionPage } from 'core';

const mapPage = (definition: CompositionDefinition, pageId: string, change: (page: CompositionPage) => CompositionPage): CompositionDefinition =>
  ({ ...definition, pages: definition.pages.map((page) => page.id === pageId ? change(page) : page) });
const pageOf = (definition: CompositionDefinition, layoutId: string) => definition.pages.find((page) => page.layout.some((entry) => entry.id === layoutId));

/** Removes a layout entry with everything inside it. */
export function removeEntry(definition: CompositionDefinition, layoutId: string): CompositionDefinition {
  const page = pageOf(definition, layoutId);
  if (!page) return definition;
  const removed = new Set([layoutId]);
  for (let size = 0; size !== removed.size;) {
    size = removed.size;
    for (const entry of page.layout) if (entry.parentId && removed.has(entry.parentId)) removed.add(entry.id);
  }
  const layout = page.layout.filter((entry) => !removed.has(entry.id));
  const kept = new Set(layout.map((entry) => entry.blockId));
  return mapPage(definition, page.id, (current) => ({ ...current, layout, blocks: current.blocks.filter((block) => kept.has(block.id)) }));
}

/** Puts a copy of a block right behind it. A column holds one entry, so the copy goes below such a row. */
export function duplicateBlock(definition: CompositionDefinition, layoutId: string, copy: { blockId: string; layoutId: string }): CompositionDefinition {
  const page = pageOf(definition, layoutId);
  const entry = page?.layout.find((item) => item.id === layoutId);
  const block = page?.blocks.find((item) => item.id === entry?.blockId);
  if (!page || !entry || !block) return definition;
  let anchor = entry;
  for (;;) {
    const parent = page.layout.find((item) => item.id === anchor.parentId);
    if (!parent || parent.element === 'FieldSet') break;
    anchor = parent;
  }
  const { parentId, column } = anchor;
  const slot = { id: copy.layoutId, element: 'block' as const, blockId: copy.blockId, ...(parentId ? { parentId } : {}), ...(column ? { column } : {}) };
  return mapPage(definition, page.id, (current) => ({
    ...current,
    blocks: current.blocks.flatMap((item) => item === block ? [item, { ...block, id: copy.blockId }] : [item]),
    layout: current.layout.flatMap((item) => item === anchor ? [item, slot] : [item]),
  }));
}

/** Fewer columns also narrow the blocks that were wider; the form could not be saved otherwise. */
export const setPageColumns = (definition: CompositionDefinition, pageId: string, columns: 1 | 2 | 3): CompositionDefinition => mapPage(definition, pageId, (page) => ({
  ...page, columns, blocks: page.blocks.map((block) => (block.column || 1) > columns ? { ...block, column: columns } : block),
}));

export function movePage(definition: CompositionDefinition, pageId: string, by: -1 | 1): CompositionDefinition {
  const from = definition.pages.findIndex((page) => page.id === pageId);
  const to = from + by;
  if (from < 0 || to < 0 || to >= definition.pages.length) return definition;
  const pages = [...definition.pages];
  pages.splice(to, 0, ...pages.splice(from, 1));
  return { ...definition, pages };
}
