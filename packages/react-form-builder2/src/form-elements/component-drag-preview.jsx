import React from 'react';

export function BoxDragPreview({ item }) {
  const { data } = item;
  const count = item.count ?? data.childItems?.filter(Boolean).length;
  return <>
    <i className="fas fa-grip-vertical" />
    <div>
      <strong>{data.label || data.name || data.text || data.element}</strong>
      <small>{count === undefined ? data.custom_metadata?.binding?.rmType || data.element
        : `${count} ${count === 1 ? 'Element' : 'Elemente'}`}</small>
    </div>
  </>;
}
