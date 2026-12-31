import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { canTakeField, widgetTakeFields, widgetTakeProblems, widgetTakeRequired, type CanonicalForm, type RuntimeFieldDescriptor, type WidgetTake, type WidgetTakeField, t } from 'core';

type FormOption = { id: string; name: string; version: string };

export interface WidgetTakeEditorProps {
  /** Published version of the form the listed documents belong to. */
  sourceId?: string;
  /** Published version of the chosen target, if there is one. */
  targetId?: string;
  forms: FormOption[];
  take: WidgetTake;
  loadForm: (id: string) => Promise<{ canonical_json: CanonicalForm }>;
  onChange: (take: WidgetTake) => void;
}

/** What a field's select currently stands for. */
const choiceOf = (entry?: WidgetTakeField): string => (!entry ? '' : entry.from ? `from:${entry.from}` : entry.fromCase ? 'case' : 'fixed');
const firstFixed = (field: RuntimeFieldDescriptor): string | number | boolean =>
  field.options[0]?.value ?? (field.type === 'input-boolean' ? true : field.type === 'input-number' ? 0 : '');

/**
 * Which field of a stored document fills which field of the new one. Offers
 * only what fits without conversion, and names what is still missing; the
 * server applies the same rules before anything is taken over.
 */
export function WidgetTakeEditor({ sourceId, targetId, forms, take, loadForm, onChange }: WidgetTakeEditorProps) {
  const [definitions, setDefinitions] = useState<Record<string, CanonicalForm>>({});
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  // A fixed text is empty while it is being typed; it is stored once it is not.
  const [typing, setTyping] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setError('');
    for (const id of new Set([sourceId, targetId])) {
      if (!id) continue;
      void loadForm(id)
        .then((form) => { if (current) setDefinitions((known) => ({ ...known, [id]: form.canonical_json })); })
        .catch(() => { if (current) setError(t('Die Felder der Formulare konnten nicht geladen werden.')); });
    }
    return () => { current = false; };
  }, [sourceId, targetId]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = sourceId ? definitions[sourceId] : undefined;
  const target = targetId ? definitions[targetId] : undefined;
  const from = useMemo(() => (source ? widgetTakeFields(source) : []), [source]);
  const to = useMemo(() => (target ? widgetTakeFields(target) : []), [target]);
  const problems = source && target ? widgetTakeProblems(source, target, take) : [];

  const entryOf = (id: string) => take.fields.find((entry) => entry.to === id);
  const setField = (id: string, entry?: Omit<WidgetTakeField, 'to'>) => {
    const next = entry ? { to: id, ...entry } : undefined;
    onChange({ ...take, fields: entryOf(id)
      ? take.fields.flatMap((item) => (item.to === id ? next ?? [] : item))
      : next ? [...take.fields, next] : take.fields });
  };
  const choose = (field: RuntimeFieldDescriptor, choice: string) => {
    setTyping(null);
    if (choice.startsWith('from:')) return setField(field.id, { from: choice.slice(5) });
    if (choice === 'case') return setField(field.id, { fromCase: true });
    if (choice !== 'fixed') return setField(field.id);
    const value = firstFixed(field);
    if (value === '') { setTyping(field.id); return setField(field.id); }
    return setField(field.id, { value });
  };
  const pathOf = (field: RuntimeFieldDescriptor) => field.aqlPath;
  const suggestion = (field: RuntimeFieldDescriptor) => from.filter((item) => canTakeField(item, field))
    .find((item) => (pathOf(item) && pathOf(item) === pathOf(field)) || item.label.trim().toLowerCase() === field.label.trim().toLowerCase());
  const open = to.filter((field) => !entryOf(field.id) && suggestion(field));
  const required = target ? widgetTakeRequired(target, take) : new Set<string>();
  const visible = showAll ? to : to.filter((field) => required.has(field.id) || entryOf(field.id) || typing === field.id);
  const isText = (field: RuntimeFieldDescriptor) => ['input-text', 'textarea', 'input-textarea'].includes(field.type) && !field.codeMappings?.enabled && !field.repeatable;
  const canFix = (field: RuntimeFieldDescriptor) => !field.repeatable && !field.codeMappings?.enabled && (field.options.length > 0 || isText(field) || ['input-boolean', 'input-number'].includes(field.type));

  const fixedInput = (field: RuntimeFieldDescriptor, value: WidgetTakeField['value']) => {
    const label = t('Fester Wert für {label}', { label: field.label });
    if (field.options.length > 0) {
      return <select className="form-input" aria-label={label} value={String(value ?? '')} onChange={(event) => setField(field.id, { value: event.target.value })}>
        {!field.options.some((option) => option.value === String(value)) && <option value={String(value ?? '')}>{String(value ?? '')}</option>}
        {field.options.map((option) => <option key={option.value} value={option.value}>{option.text}</option>)}
      </select>;
    }
    if (field.type === 'input-boolean') {
      return <select className="form-input" aria-label={label} value={String(value)} onChange={(event) => setField(field.id, { value: event.target.value === 'true' })}><option value="true">{t('Ja')}</option><option value="false">{t('Nein')}</option></select>;
    }
    return <input className="form-input" aria-label={label} type={field.type === 'input-number' ? 'number' : 'text'} step="any" value={value === undefined ? '' : String(value)}
      onChange={(event) => {
        const raw = event.target.value;
        if (raw === '') { setTyping(field.id); setField(field.id); } else setField(field.id, { value: field.type === 'input-number' ? Number(raw) : raw });
      }} />;
  };

  return <div className="wa-take" role="group" aria-label={t('Übernehmen')}>
    <label className="wa-field">{t('Übernehmen in')}
      <select className="form-input" value={targetId || ''} onChange={(event) => { setTyping(null); onChange({ formId: event.target.value, fields: [] }); }}>
        <option value="">{t('Formularteil wählen…')}</option>
        {forms.map((form) => <option key={form.id} value={form.id}>{form.name} · {form.version}</option>)}
      </select>
    </label>
    {error && <div className="wa-empty is-warning"><AlertTriangle size={14} /> {error}</div>}
    {source && target && <>
      <table className="wa-take-fields">
        <thead><tr><th>{t('Neues Dokument')}</th><th>{t('Wert aus')}</th></tr></thead>
        <tbody>
          {visible.map((field) => {
            const entry = entryOf(field.id);
            const choice = typing === field.id ? 'fixed' : choiceOf(entry);
            const fitting = from.filter((item) => canTakeField(item, field));
            return <tr key={field.id}>
              <td>{field.label}{required.has(field.id) && <span className="wa-take-required"> {t('Pflichtfeld')}</span>}</td>
              <td><div className="wa-take-source">
                <select className="form-input" aria-label={t('Wert für {label}', { label: field.label })} value={choice} onChange={(event) => choose(field, event.target.value)}>
                  <option value="">{t('nicht übernehmen')}</option>
                  {entry?.from && !fitting.some((item) => item.id === entry.from) && <option value={choice}>{from.find((item) => item.id === entry.from)?.label ?? entry.from} {t('(passt nicht)')}</option>}
                  {fitting.length > 0 && <optgroup label={t('Feld des Dokuments')}>{fitting.map((item) => <option key={item.id} value={`from:${item.id}`}>{item.label}</option>)}</optgroup>}
                  {(canFix(field) || choice === 'fixed') && <option value="fixed">{t('Fester Wert')}</option>}
                  {((isText(field) && !field.options.length) || choice === 'case') && <option value="case">{t('Aktueller Fall')}</option>}
                </select>
                {choice === 'fixed' && fixedInput(field, entry?.value)}
              </div></td>
            </tr>;
          })}
          {visible.length === 0 && <tr><td colSpan={2} className="wa-take-none">{t('Noch kein Feld zugeordnet.')}</td></tr>}
        </tbody>
      </table>
      <div className="wa-take-foot">
        {open.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => onChange({ ...take, fields: [...take.fields, ...open.map((field) => ({ to: field.id, from: suggestion(field)!.id }))] })}>{t('Gleiche Felder zuordnen (')}{open.length})</button>}
        {(showAll || visible.length < to.length) && <button type="button" className="btn btn-secondary" onClick={() => setShowAll((value) => !value)}>{showAll ? t('Nur zugeordnete zeigen') : t('Alle {count} Felder zeigen', { count: to.length })}</button>}
      </div>
      {problems.length > 0 && <div className="wa-empty is-warning" role="status"><AlertTriangle size={14} /> <span>{t('Übernehmen bleibt gesperrt, bis die Zuordnung vollständig ist.')} {problems.join(' ')}</span></div>}
    </>}
  </div>;
}
