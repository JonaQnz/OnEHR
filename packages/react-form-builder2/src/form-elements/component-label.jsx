import { t } from '../i18n';
import React from 'react';
import myxss from './myxss';

const ComponentLabel = (props) => {
  if (!props.mutable) {
    return null;
  }
  const hasRequiredLabel =
    props.data.hasOwnProperty('required') &&
    props.data.required === true &&
    !props.read_only;
  const labelText = myxss.process(props.data.label);
  if (!labelText) {
    return null;
  }
  return (
    <label className={props.className || 'form-label'}>
      <span dangerouslySetInnerHTML={{ __html: labelText }} />
      {hasRequiredLabel && (
        <span className="label-required badge badge-danger">{t('Pflicht')}</span>
      )}
    </label>
  );
};

export default ComponentLabel;
