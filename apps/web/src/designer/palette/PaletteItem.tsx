import { t } from 'core';
import type { ReactNode } from 'react';
import { useDrag } from 'react-dnd';
import { Check } from 'lucide-react';

/** Something to drag onto the canvas, or to append with a click or the Enter key. */
export function PaletteItem({ icon, title, detail, tone = 'neutral', placed = false, compact = false, createItem, onAdd }: {
  icon: ReactNode;
  title: string;
  detail?: string;
  tone?: 'neutral' | 'form' | 'widget';
  placed?: boolean;
  compact?: boolean;
  /** Called for every drag, so that no two drops share an id. */
  createItem: () => Record<string, unknown>;
  onAdd: () => void;
}) {
  const [{ isDragging }, drag] = useDrag(() => ({
    type: 'card', item: createItem, collect: (monitor) => ({ isDragging: monitor.isDragging() }),
  }), [createItem]);
  return (
    <button type="button" ref={drag} className={`dp-item is-${tone}${compact ? ' is-compact' : ''}${isDragging ? ' is-dragging' : ''}`}
      title={t('{title}{value}\nZiehen oder klicken zum Einfügen', { title, value: detail ? ` – ${detail}` : '' })} onClick={onAdd}>
      <span className="dp-item-icon" aria-hidden>{icon}</span>
      <span className="dp-item-text"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
      {placed && <span className="dp-item-placed"><Check size={12} aria-hidden /> {t('drin')}</span>}
    </button>
  );
}
