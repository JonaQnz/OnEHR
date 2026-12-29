import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDragLayer } from 'react-dnd';
import ItemTypes from '../ItemTypes';
import { BoxDragPreview } from './component-drag-preview';

function FloatingPreview({ item }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    // HTML5 dragstart can report the original mouse-down position. Reveal
    // only at the first live coordinate, including outside drop targets.
    const node = ref.current;
    function follow({ clientX, clientY }) {
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
      const x = Math.max(8, Math.min(clientX + 14, window.innerWidth - 288));
      const y = Math.max(8, Math.min(clientY + 14, window.innerHeight - 80));
      node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      node.style.display = '';
    }
    window.addEventListener('dragenter', follow, true);
    window.addEventListener('dragover', follow, true);
    return () => {
      window.removeEventListener('dragenter', follow, true);
      window.removeEventListener('dragover', follow, true);
    };
  }, []);
  return createPortal(
    <div ref={ref} aria-hidden="true" className="rfb-drag-preview" style={{ display: 'none' }}>
      <BoxDragPreview item={item} />
    </div>, document.body,
  );
}

export default function CustomDragLayer() {
  const { item, type } = useDragLayer(monitor => ({
    item: monitor.getItem(), type: monitor.getItemType(),
  }));
  if (!item?.data || (type !== ItemTypes.BOX && !item.customPreview)) return null;
  return <FloatingPreview key={item.id} item={item} />;
}
