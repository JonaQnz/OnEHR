import type { ReactNode } from 'react';
import type { CompositionBlock, CompositionLayoutElement, CompositionPage } from 'core';
import { ClinicalGrid } from './ClinicalLayout';

type Props = {
  page: CompositionPage;
  renderBlock: (block: CompositionBlock, width: number) => ReactNode;
};

// Layout slots hold positions. A block's own column setting is its span in
// the page grid and must never create implicit columns in a nested row.
export function CompositionPageLayout({ page, renderBlock }: Props) {
  const blocks = new Map(page.blocks.map(block => [block.id, block]));
  const children = new Map<string | undefined, CompositionLayoutElement[]>();
  for (const entry of page.layout || []) {
    const siblings = children.get(entry.parentId) || [];
    siblings.push(entry);
    children.set(entry.parentId, siblings);
  }
  const placed = new Set<string>();
  const place = (block: CompositionBlock, nested = false) => {
    if (placed.has(block.id)) return null;
    placed.add(block.id);
    return renderBlock(block, nested ? 1 : Math.min(page.columns || 1, block.column || 1));
  };
  const full = { gridColumn: '1 / -1', minWidth: 0 };
  const draw = (entry: CompositionLayoutElement): ReactNode => {
    const { id, element, label, content } = entry;
    const items = children.get(id) || [];
    switch (element) {
      case 'block': {
        const block = blocks.get(entry.blockId || '');
        return block ? place(block, Boolean(entry.parentId)) : null;
      }
      case 'FieldSet': {
        const body = items.sort((a, b) => (a.column ?? Infinity) - (b.column ?? Infinity)).map(draw);
        if (!body.some(Boolean)) return null;
        return <section key={id} className="clinical-group" style={full}>
          {label && <h3>{label}</h3>}
          <ClinicalGrid>{body}</ClinicalGrid>
        </section>;
      }
      case 'TwoColumnRow':
      case 'ThreeColumnRow': {
        const count = element === 'TwoColumnRow' ? 2 : 3;
        const slots = Array.from({ length: count }, () => [] as ReactNode[]);
        for (const child of items) {
          const node = draw(child);
          if (node) slots[Math.min(count, child.column || 1) - 1].push(node);
        }
        if (!slots.some(slot => slot.length)) return null;
        return <ClinicalGrid key={id} columns={count} style={full}>
          {slots.map((slot, index) => <div key={index} className="clinical-slot">{slot}</div>)}
        </ClinicalGrid>;
      }
      case 'Header': return <h2 key={id} style={full}>{content || label}</h2>;
      case 'Label': return <strong key={id} style={full}>{label || content}</strong>;
      case 'Paragraph': return <p key={id} style={{ ...full, whiteSpace: 'pre-wrap' }}>{content || label}</p>;
      case 'LineBreak': return <hr key={id} style={{ ...full, width: '100%' }} />;
      default: return null;
    }
  };
  const layout = (children.get(undefined) || []).map(draw);
  // Older pages and unreachable slots must not lose clinical content.
  return <ClinicalGrid columns={page.columns}>{layout}{page.blocks.map(block => place(block))}</ClinicalGrid>;
}
