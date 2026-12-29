import React, { useContext, useRef, useState } from 'react';
import { useDrop } from 'react-dnd';
import ItemTypes from './ItemTypes';
import { CanvasDrop } from './canvas-drop';

export default function createDraggableCard(Component) {
  return function SortableCard(props) {
    const canvas = useContext(CanvasDrop);
    const ref = useRef(null);
    const [after, setAfter] = useState(false);
    const target = { anchorId: props.id === 'form-place-holder' ? undefined : props.id };
    const position = monitor => {
      const rect = ref.current?.getBoundingClientRect();
      const pointer = monitor.getClientOffset();
      return rect && pointer ? pointer.y >= (rect.top + rect.bottom) / 2 : after;
    };
    const [{ over, allowed, dragging }, drop] = useDrop({
      accept: [ItemTypes.CARD, ItemTypes.BOX],
      canDrop: item => !!canvas?.resolve(item, target),
      hover: (item, monitor) => {
        if (monitor.isOver({ shallow: true })) setAfter(position(monitor));
      },
      drop: (item, monitor) => {
        if (monitor.didDrop()) return undefined;
        // An invalid inner target must never fall through to an outer group.
        if (!monitor.isOver({ shallow: true })) return { rejected: true };
        return canvas.commit(item, { ...target, after: position(monitor) });
      },
      collect: monitor => {
        // Checking every target at pickup would re-render all eligible cards.
        const over = monitor.isOver({ shallow: true });
        return {
          over,
          allowed: over && monitor.canDrop(),
          dragging: monitor.getItem()?.data?.id === props.id && !!props.id,
        };
      },
    });
    drop(ref);
    const handleClick = event => {
      if (!props.data || props.data.custom_metadata?.protectedRoot ||
          event.target.closest('.btn, button, .drag-handle')) return;
      event.stopPropagation();
      props.editModeOn?.(props.data, event);
    };
    const column = props.data?.parentId && canvas?.byId.get(props.data.parentId)?.element !== 'FieldSet';
    return (
      <div ref={ref} style={{ position: 'relative', opacity: dragging ? 0.4 : 1 }}
        className={over && !dragging ? (!allowed ? 'rfb-drop-invalid' : column ? 'rfb-drop-swap' : '') : ''}
        onClick={handleClick}>
        {over && allowed && !column && <div className={`dnd-insertion-line ${after ? 'bottom' : 'top'}`} />}
        <Component {...props} />
      </div>
    );
  };
}
