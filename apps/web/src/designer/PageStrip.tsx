import { t } from 'core';
import { Plus } from 'lucide-react';
import type { CompositionPage } from 'core';

/** The pages of a form, switchable whatever is selected on the canvas. */
export function PageStrip({ pages, activeId, onOpen, onAdd }: { pages: CompositionPage[]; activeId: string; onOpen: (pageId: string) => void; onAdd: () => void }) {
  return (
    <nav className="dp-pages" aria-label={t('Seiten')}>
      {pages.map((page, index) => (
        <button key={page.id} type="button" aria-current={page.id === activeId ? 'page' : undefined} onClick={() => onOpen(page.id)}>{page.title || t('Seite {index}', { index: index + 1 })}{page.blocks.length > 0 && <>{' '}<small>{page.blocks.length}</small></>}</button>
      ))}
      <button type="button" className="is-add" onClick={onAdd}><Plus size={14} aria-hidden /> {t('Neue Seite')}</button>
    </nav>
  );
}
