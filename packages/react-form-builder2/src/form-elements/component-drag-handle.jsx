import { t } from '../i18n';
import React, { useContext, useEffect } from 'react';
import { useDrag } from 'react-dnd';
import { getEmptyImage } from 'react-dnd-html5-backend';
import ItemTypes from '../ItemTypes';
import { CanvasDrop } from '../canvas-drop';

export default function DragHandle({ data, index }) {
  const canvas = useContext(CanvasDrop);
  const [, drag, preview] = useDrag({
    type: ItemTypes.BOX,
    canDrag: () => !data.custom_metadata?.protectedRoot,
    item: () => ({ itemType: ItemTypes.BOX, id: data.id, index: data.parentId ? -1 : index, data }),
  });
  useEffect(() => { preview(getEmptyImage()); }, [preview]);

  function move(event) {
    if (!canvas || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const parent = canvas.byId.get(data.parentId);
    const siblings = parent ? parent.childItems.filter(Boolean)
      : Array.from(canvas.byId.values()).filter(item => !item.parentId).map(item => item.id);
    const after = event.key === 'ArrowDown';
    const anchorId = siblings[siblings.indexOf(data.id) + (after ? 1 : -1)];
    if (!anchorId) return;
    const root = event.currentTarget.closest('.react-form-builder-preview');
    canvas.commit({ id: data.id, data }, { anchorId, after });
    requestAnimationFrame(() => {
      const handles = root?.querySelectorAll('[data-drag-id]') || [];
      Array.from(handles).find(handle => handle.dataset.dragId === String(data.id))?.focus();
    });
  }

  return (
    <button type="button" ref={drag} className="btn is-isolated drag-handle" data-drag-id={data.id}
      title={t('Ziehen oder mit ↑ und ↓ verschieben')} aria-label={t('{label} verschieben', { label: data.label || data.text || 'Element' })}
      aria-keyshortcuts="ArrowUp ArrowDown" onKeyDown={move} onClick={event => event.stopPropagation()}>
      <i aria-hidden="true" className="is-isolated fas fa-grip-vertical" />
    </button>
  );
}
