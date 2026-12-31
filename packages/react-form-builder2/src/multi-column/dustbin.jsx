import { t } from '../i18n';
import React, { useContext } from 'react';
import { useDrop } from 'react-dnd';
import FormElements from '../sortable-form-elements';
import Registry from '../stores/registry';
import { CanvasDrop } from '../canvas-drop';

export default function Dustbin({ accepts, data, items, col, ...props }) {
  const canvas = useContext(CanvasDrop);
  const target = { parentId: data.id, col };
  const item = props.getDataById(items[col]);
  const [{ over, allowed }, drop] = useDrop({
    accept: accepts,
    canDrop: drag => !!canvas?.resolve(drag, target),
    drop: (drag, monitor) => {
      if (monitor.didDrop()) return undefined;
      if (!monitor.isOver({ shallow: true })) return { rejected: true };
      return canvas.commit(drag, target);
    },
    collect: monitor => {
      const over = monitor.isOver({ shallow: true });
      return { over, allowed: over && monitor.canDrop() };
    },
  });
  const Element = item && FormElements[item.element || item.key];
  const child = item?.custom && !item.component ? { ...item, component: Registry.get(item.key) } : item;
  return (
    <div ref={drop} className={`rfb-slot ${item ? 'filled' : 'empty'} ${over ? (allowed ? 'rfb-drop-active' : 'rfb-drop-invalid') : ''}`}>
      {Element ? <Element {...props} mutable={false} id={item.id} index={col} data={child} />
        : <span>{t('＋ Hier ablegen')}</span>}
    </div>
  );
}
