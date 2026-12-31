import { t } from 'core';
import { REQUIRED_WITHIN_HINT, elementDisplayName, elementIconClass, elementTypeLabel } from './elementDisplay';

export function FieldInspectorHeader({ element }: { element: any }) {
  return (
    <div className="inspector-element-name" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontStyle: 'italic', color: '#64748b', fontWeight: 500, fontSize: '0.78rem' }}>
        <i className={elementIconClass(element.element)} style={{ fontSize: '0.75rem' }}></i>
        {elementTypeLabel(element.element, element.custom_metadata?.type)}:
      </span>
      <span style={{ fontWeight: 700 }}>
        {elementDisplayName(element)}
      </span>
      {element.custom_metadata?.binding && (
        <span style={{ fontSize: '0.65rem', color: '#7c3aed', background: '#f5f3ff', padding: '0.1rem 0.35rem', borderRadius: '3px', fontFamily: 'monospace', fontWeight: 600 }}>
          {element.custom_metadata.binding.rmType}
        </span>
      )}
      {element.custom_metadata?.binding && element.custom_metadata.requiredWithin && !element.required && (
        <span title={REQUIRED_WITHIN_HINT} style={{ fontSize: '0.65rem', color: '#b91c1c', background: '#fef2f2', padding: '0.1rem 0.35rem', borderRadius: '3px', fontWeight: 600 }}>
          {t('Pflicht im Teil')}
        </span>
      )}
      {element.custom_metadata?.repeatable && (
        <span style={{ fontSize: '0.65rem', color: '#0891b2', background: '#ecfeff', padding: '0.1rem 0.35rem', borderRadius: '3px', fontFamily: 'monospace', fontWeight: 600 }}>
          ↻ {element.custom_metadata.repeatMin ?? 0}..{(element.custom_metadata.repeatMax ?? 1) === -1 ? '*' : element.custom_metadata.repeatMax}
        </span>
      )}
    </div>
  );
}
