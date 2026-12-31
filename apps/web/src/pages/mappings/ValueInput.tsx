import { t } from 'core';
import { useState, type KeyboardEvent } from 'react';
import { CircleSlash, FlaskConical } from 'lucide-react';
import type { MappingField, MappingTestValue } from 'core';
import { choicesOf, CODE_SYSTEMS, codeSystemLabel, fromLocalMoment, takesCode, toLocalMoment, unitTitle, valueKind } from './testValue';
import type { ValueTest } from './useMappingTest';

const EMPTY: MappingTestValue = { value: '' };

interface ValueInputProps { field: MappingField; test: ValueTest; label: string; id?: string }

/** One control for the value alone, fitting the data type. */
export function ValueInput({ field, test, label, id }: ValueInputProps) {
  const kind = valueKind(field);
  const entry = test.values[field.flatPath] ?? EMPTY;
  const wrong = test.problem?.fields.includes(field.flatPath) || undefined;
  const common = {
    id, 'aria-label': id ? undefined : label, 'aria-invalid': wrong, disabled: test.locked,
    onBlur: test.send,
    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter') test.send(); },
  };
  const change = (value: string, atOnce?: boolean) => test.change(field.flatPath, { ...entry, value }, atOnce);
  if (kind === 'choice') return <select {...common} className={entry.value ? undefined : 'is-empty'} value={entry.value} onChange={(event) => change(event.target.value, true)}>
    <option value="">{t('leer')}</option>{choicesOf(field).map(({ code, text }) => <option key={code} value={code}>{text}</option>)}
  </select>;
  if (kind === 'moment') return <input {...common} type="datetime-local" value={toLocalMoment(entry.value)} onChange={(event) => change(fromLocalMoment(event.target.value))} />;
  if (kind === 'date' || kind === 'time') return <input {...common} type={kind} {...(kind === 'time' ? { step: 1 } : {})} value={entry.value} onChange={(event) => change(event.target.value)} />;
  // Units come from the template. Without a choice the first one is meant.
  const [unit = ''] = test.units[field.flatPath] ?? [];
  return <input {...common} type="text" inputMode={kind === 'number' ? 'decimal' : undefined} value={kind === 'number' ? entry.value.replace('.', ',') : entry.value} placeholder={t('leer')} autoComplete="off" spellCheck={false}
    onChange={(event) => test.change(field.flatPath, { ...entry, value: kind === 'number' ? event.target.value.replace(',', '.') : event.target.value, ...(kind === 'number' && !entry.unit && unit ? { unit } : {}) })} />;
}

/** The value of a field in its row of the picture. */
export function InlineValue({ field, test }: { field: MappingField; test: ValueTest }) {
  if (!valueKind(field)) return null;
  const { unit, code, terminology } = test.values[field.flatPath] ?? EMPTY;
  const wrong = test.problem?.fields.includes(field.flatPath);
  return <span className={`flow-value${wrong ? ' is-wrong' : ''}`}>
    <ValueInput field={field} test={test} label={t('Testwert für „{label}{value}“', { label: field.label, value: field.variant ? ` (${field.variant})` : '' })} />
    {unit && <small title={unit}>{unitTitle(unit)}</small>}
    {code && <small className="is-code" title={`${codeSystemLabel(terminology ?? '')} ${code}`}>{code}</small>}
  </span>;
}

const OTHER = 'other';

/** A code for a text. Many mappings only take over a text that has one. */
function CodeFields({ field, test }: { field: MappingField; test: ValueTest }) {
  const entry = test.values[field.flatPath] ?? EMPTY;
  const known = CODE_SYSTEMS.some(({ id }) => id === entry.terminology);
  const [typing, setTyping] = useState(Boolean(entry.terminology && !known));
  const chosen = typing ? OTHER : known ? entry.terminology : '';
  const change = (next: Partial<MappingTestValue>, atOnce?: boolean) => test.change(field.flatPath, { ...entry, ...next }, atOnce);
  const choose = (id: string) => {
    setTyping(id === OTHER);
    if (id === OTHER) return;
    const system = CODE_SYSTEMS.find((candidate) => candidate.id === id);
    const example = !entry.code || !known || CODE_SYSTEMS.some((candidate) => candidate.example === entry.code);
    change(system ? { terminology: id, code: example ? system.example : entry.code } : { terminology: undefined, code: undefined, coded: undefined }, true);
  };
  const typed = { disabled: test.locked, autoComplete: 'off', spellCheck: false, onBlur: test.send, onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter') test.send(); } };
  return <div className="value-code">
    <label>{t('Code dazu')}<select value={chosen} disabled={test.locked} onChange={(event) => choose(event.target.value)}>
      <option value="">{t('ohne Code')}</option>{CODE_SYSTEMS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}<option value={OTHER}>{t('anderes Codesystem …')}</option>
    </select></label>
    {(chosen || entry.code) && <label>Code<input {...typed} type="text" value={entry.code ?? ''} onChange={(event) => change({ code: event.target.value })} /></label>}
    {typing && <label className="is-wide">{t('Name des Codesystems')}<input {...typed} type="text" value={entry.terminology ?? ''} placeholder="http://…" onChange={(event) => change({ terminology: event.target.value })} /></label>}
    {entry.code && field.rmType === 'DV_TEXT' && <fieldset><legend>{t('So steht er im Dokument')}</legend>
      <label><input type="radio" name={`coded-${field.flatPath}`} checked={!entry.coded} disabled={test.locked} onChange={() => change({ coded: undefined }, true)} />{t('an den Text angehängt, wie Formulare es speichern')}</label>
      <label><input type="radio" name={`coded-${field.flatPath}`} checked={Boolean(entry.coded)} disabled={test.locked} onChange={() => change({ coded: true }, true)} />{t('als kodierter Text')}</label>
    </fieldset>}
  </div>;
}

/** Everything a test value consists of, for the details of a field. */
export function ValueEditor({ field, test, lost }: { field: MappingField; test: ValueTest; lost: boolean }) {
  if (!valueKind(field)) return null;
  const entry = test.values[field.flatPath] ?? EMPTY;
  const units = test.units[field.flatPath] ?? [];
  const id = `value-${field.flatPath}`;
  return <section className="side-section side-value-editor">
    <h3><FlaskConical size={14} /> <label htmlFor={id}>{t('Testwert')}</label>
      {entry.value && <button type="button" disabled={test.locked} onClick={() => test.change(field.flatPath, EMPTY, true)}><CircleSlash size={12} /> {t('leer lassen')}</button>}</h3>
    <div className="value-row">
      <ValueInput field={field} test={test} id={id} label={t('Testwert')} />
      {units.length > 1 ? <select aria-label={t('Einheit')} value={entry.unit ?? units[0]} disabled={test.locked} onChange={(event) => test.change(field.flatPath, { ...entry, unit: event.target.value }, true)}>
        {units.map((unit) => <option key={unit} value={unit}>{unitTitle(unit)}</option>)}</select>
        : (entry.unit ?? units[0]) && <span>{unitTitle(entry.unit ?? units[0])}</span>}
    </div>
    {takesCode(field) && <>{lost && entry.value && !entry.code && <p>{t('Manche Mappings übernehmen einen Text nur, wenn ein Code dabei ist. Hier lässt sich das ausprobieren.')}</p>}<CodeFields key={field.flatPath} field={field} test={test} /></>}
  </section>;
}
