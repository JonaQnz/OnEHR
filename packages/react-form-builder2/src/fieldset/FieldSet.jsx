/* eslint-disable camelcase */
import React, { useState } from 'react';

import FieldsetDustbin from '../multi-column/dustbin';
import ItemTypes from '../ItemTypes';
import DragHandle from '../form-elements/component-drag-handle';
import { t } from '../i18n';


const accepts = [ItemTypes.BOX, ItemTypes.CARD];

export default function FieldSetBase(props) {
  const childData = props.data;
  const childItems = childData.childItems || [null];
  const [collapsed, setCollapsed] = useState(childData.custom_metadata?.initiallyCollapsed === true);
  const { controls, editModeOn, getDataById, getIndexById, removeChild, seq, index } = props;
  const isProtectedRoot = childData.custom_metadata?.protectedRoot === true;
  const isCollapsible = childData.custom_metadata?.collapsible === true;
  const fieldCount = childItems ? childItems.filter((item) => item !== null && item !== undefined).length : 0;
  const groupLabel = childData.label || childData.text || t('Gruppe');
  const technicalName = childData.custom_metadata?.technicalName || childData.field_name || childData.id || 'group_container';
  const toggleCollapse = () => { if (isCollapsible) setCollapsed(!collapsed); };

  return <div style={{ ...props.style }} className={`SortableItem rfb-item group-fieldset-container ${collapsed ? 'collapsed' : ''} ${isProtectedRoot ? 'composition-page-root' : ''}`}>
    <div className="group-container-header" onClick={isCollapsible ? toggleCollapse : undefined} style={{ cursor: isCollapsible ? 'pointer' : 'default' }}>
      <div className="group-header-info"><div className="group-title">{isProtectedRoot ? '▣' : '📁'} {groupLabel}</div><div className="group-subtitle"><span className="group-tech-id">{isProtectedRoot ? t('Seite') : technicalName}</span><span className="status-dot-sep">·</span><span className="group-fields-count">{fieldCount === 1 ? t('1 Element') : t('{count} Elemente', { count: fieldCount })}</span></div></div>
      {!isProtectedRoot && <div className="group-header-actions" onClick={(event) => event.stopPropagation()}>
        {isCollapsible && <button type="button" className="btn-group-action" title={collapsed ? 'Expand Group' : 'Collapse Group'} onClick={toggleCollapse}><i className={collapsed ? 'fas fa-chevron-right' : 'fas fa-chevron-down'} /></button>}
        <button type="button" className="btn-group-action" title="Group Settings" onClick={(event) => editModeOn(props.data, event)}><i className="fas fa-edit" /></button>
        <button type="button" className="btn-group-action delete" title="Delete Group" onClick={() => props._onDestroy(props.data)}><i className="fas fa-trash" /></button>
        <DragHandle data={props.data} index={props.index} onDestroy={props._onDestroy} />
      </div>}
    </div>
    <div className="group-container-content" style={{ display: collapsed ? 'none' : 'block' }}><div className="row">{childItems?.map((item, childIndex) => <div key={`${childIndex}_${item || '_'}`} className="col-md-12">{controls ? controls[childIndex] : <FieldsetDustbin style={{ width: '100%' }} data={childData} accepts={accepts} items={childItems} col={childIndex} parentIndex={index} editModeOn={editModeOn} _onDestroy={() => removeChild(childData, childIndex)} getDataById={getDataById} getIndexById={getIndexById} removeChild={removeChild} seq={seq} rowNo={childIndex} />}</div>)}</div></div>
  </div>;
}
