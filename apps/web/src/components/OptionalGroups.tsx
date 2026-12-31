import { collectRuntimeFields, type FormDefinitionV1, t } from 'core';

// Reuse per-block field visibility so saved forms need no new schema or migration.
export function optionalGroups(form: FormDefinitionV1) {
  return (form.layout.children || []).flatMap(node => {
    if (node.type !== 'container' || !node.label || node.repeatable || !(node as { collapsible?: boolean }).collapsible) return [];
    const fields = collectRuntimeFields({ layout: node, locales: form.locales });
    if (!fields.length || fields.some(field => field.required || field.repeatableGroupId)) return [];
    return [{ label: node.label, ids: fields.map(field => field.id) }];
  });
}

export function OptionalGroups({ groups, hidden = [], onChange }: {
  groups: ReturnType<typeof optionalGroups>;
  hidden?: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!groups.length) return null;
  return <fieldset style={{ border: 0, padding: 0, margin: '0 0 .75rem' }}>
    <legend className="form-label">{t('Optionale Bereiche')}</legend>
    {groups.map(({ label, ids }) => {
      const shown = ids.filter(id => !hidden.includes(id)).length;
      return <label key={ids[0]} style={{ display: 'flex', gap: '.45rem', padding: '.25rem 0', fontSize: '.82rem' }}>
        <input type="checkbox" checked={shown === ids.length}
          ref={input => { if (input) input.indeterminate = shown > 0 && shown < ids.length; }}
          onChange={event => onChange(event.target.checked
            ? hidden.filter(id => !ids.includes(id)) : [...new Set([...hidden, ...ids])])} />
        {label}
      </label>;
    })}
  </fieldset>;
}
