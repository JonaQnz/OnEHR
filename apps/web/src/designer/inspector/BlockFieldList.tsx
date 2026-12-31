import { t } from 'core';
import { useState } from 'react';
import { Eye, EyeOff, Pencil } from 'lucide-react';
import type { CompositionFormBlock } from 'core';
import { matchesSearch } from '../palette/paletteModel';

export type ChildField = { id: string; label: string; required: boolean };
type TextEdit = { onFocus: () => void; onBlur: () => void };
/** From here on a search is quicker than scrolling. */
const SEARCH_FROM = 8;

/** Which fields of a building block this form shows, and under which name. The building block itself stays as it is. */
export function BlockFieldList({ block, fields, textEdit, onChange }: { block: CompositionFormBlock; fields: ChildField[]; textEdit: TextEdit; onChange: (change: Partial<CompositionFormBlock>) => void }) {
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const hidden = block.hiddenFieldIds || [];
  const setHidden = (ids: string[]) => onChange({ hiddenFieldIds: ids.length ? ids : undefined });
  const rename = (id: string, value: string) => {
    const next = { ...block.fieldLabelOverrides };
    if (value.trim()) next[id] = value; else delete next[id];
    onChange({ fieldLabelOverrides: Object.keys(next).length ? next : undefined });
  };
  const shown = fields.filter((field) => matchesSearch(search, field.label, block.fieldLabelOverrides?.[field.id]));

  if (fields.length === 0) return <p className="dp-hint">{t('Dieser Baustein hat keine Felder, oder sie konnten nicht geladen werden.')}</p>;
  return <>
    {fields.length >= SEARCH_FROM && <input type="search" className="form-input" value={search} aria-label={t('Felder suchen')} placeholder={t('Felder suchen …')} onChange={(event) => setSearch(event.target.value)} />}
    {hidden.length > 0 && <button type="button" className="dp-link" onClick={() => setHidden([])}>{t('Alle Felder einblenden')}</button>}
    <ul className="dp-fields">
      {shown.map((field) => {
        const isHidden = hidden.includes(field.id);
        const override = block.fieldLabelOverrides?.[field.id];
        const editing = !isHidden && (renaming === field.id || override !== undefined);
        return (
          <li key={field.id} className={isHidden ? 'is-hidden' : undefined}>
            <div>
              <span title={field.label}>{field.label}</span>
              {field.required && <small>{t('Pflicht')}</small>}
              {!isHidden && <button type="button" className="dp-icon-button" aria-label={t('{label} umbenennen', { label: field.label })} aria-pressed={editing} title={t('Für dieses Formular umbenennen')}
                onClick={() => { if (editing) { rename(field.id, ''); setRenaming(null); } else setRenaming(field.id); }}><Pencil size={13} /></button>}
              <button type="button" className="dp-icon-button" aria-label={t('{label} anzeigen', { label: field.label })} aria-pressed={!isHidden} disabled={field.required}
                title={field.required ? t('Pflichtfelder bleiben sichtbar') : isHidden ? t('Einblenden') : t('Ausblenden')}
                onClick={() => setHidden(isHidden ? hidden.filter((id) => id !== field.id) : [...hidden, field.id])}>{isHidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
            </div>
            {editing && <input className="form-input" aria-label={t('Name für {label}', { label: field.label })} autoFocus={renaming === field.id} placeholder={field.label} value={override || ''} {...textEdit} onChange={(event) => { setRenaming(field.id); rename(field.id, event.target.value); }} />}
          </li>
        );
      })}
      {shown.length === 0 && <li className="dp-hint">{t('Kein Feld passt zu „')}{search}{t('“.')}</li>}
    </ul>
  </>;
}
