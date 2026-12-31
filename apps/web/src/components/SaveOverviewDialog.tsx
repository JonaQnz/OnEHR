import { t } from 'core';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

export interface SaveOverviewItem {
  key: string;
  section: string;
  /** What the document says, so several of one kind can be told apart. */
  summary?: string;
  /** What saving does with it, e.g. "Neu" or "Unverändert". */
  label: string;
  saved: boolean;
}

/** Shown before documents from widgets are saved together with the form. */
export function SaveOverviewDialog({ items, onConfirm, onCancel }: { items: readonly SaveOverviewItem[]; onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const saved = items.filter((item) => item.saved);
  const list = (entries: readonly SaveOverviewItem[], muted = false) => (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '.4rem' }}>
      {entries.map((item) => (
        <li key={item.key} style={{ display: 'flex', gap: '.75rem', alignItems: 'baseline', padding: '.5rem .7rem', border: '1px solid var(--border)', borderRadius: 8, color: muted ? 'var(--text-muted, #475569)' : undefined }}>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <span style={{ display: 'block' }}>{item.summary || item.section}</span>
            {item.summary && <small style={{ color: 'var(--text-muted, #475569)' }}>{item.section}</small>}
          </span>
          <strong style={{ marginLeft: 'auto', whiteSpace: 'nowrap', fontSize: '.82rem', fontWeight: muted ? 500 : 700 }}>{item.label}</strong>
        </li>
      ))}
    </ul>
  );
  const rest = items.filter((item) => !item.saved);
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, .6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}
      onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="card" style={{ width: '100%', maxWidth: 560, maxHeight: '90vh', margin: 0, display: 'flex', flexDirection: 'column' }}>
        <h2 id={`${id}-title`} ref={title} tabIndex={-1} style={{ margin: '0 0 1rem', fontSize: '1.15rem', outline: 'none' }}>
          {saved.length === 0 ? t('Es gibt nichts zu speichern') : saved.length === 1 ? t('1 Dokument wird gespeichert') : t('{count} Dokumente werden gemeinsam gespeichert', { count: saved.length })}
        </h2>
        <div style={{ overflowY: 'auto', display: 'grid', gap: '1rem' }}>
          {saved.length > 0 && list(saved)}
          {rest.length > 0 && <div><p style={{ margin: '0 0 .4rem', fontSize: '.85rem', color: 'var(--text-muted, #475569)' }}>{t('Wird nicht gespeichert')}</p>{list(rest, true)}</div>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '.6rem', flexWrap: 'wrap', marginTop: '1.1rem' }}>
          <button type="button" className="btn btn-secondary" onClick={onCancel}>{t('Weiter bearbeiten')}</button>
          <button type="button" className="btn btn-primary" onClick={onConfirm}>{saved.length === 0 ? t('Abschließen') : t('Speichern')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
