import { t } from 'core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  collectRuntimeFields, collectRuntimeGroups, comparableRuntimeValues, compareRepeats, createInitialRuntimeValues, formatRuntimeValue,
  type FormDefinitionV1, type RuntimeFieldDescriptor, type RuntimeValue, type RuntimeValues,
} from 'core';

/**
 * Shown when a document was changed elsewhere while it was being edited here.
 * Lists every difference between the own input and the current state and lets
 * the user decide per field. A decision is only suggested where one side left
 * the field alone; where both changed it, there is no default. Repeated
 * entries are decided one by one as long as they can be told apart.
 */
type Side = 'mine' | 'current';

export interface VersionConflictDialogProps {
  form: Pick<FormDefinitionV1, 'layout' | 'locales'>;
  /** An existing document is being edited, which gets no default values. */
  existing?: boolean;
  mine: RuntimeValues;
  current: RuntimeValues;
  /** What both sides started from, if known. */
  base?: RuntimeValues;
  author?: string;
  busy?: boolean;
  error?: string;
  onApply: (values: RuntimeValues) => void;
  onCancel: () => void;
}

interface Difference {
  key: string;
  label: string;
  mine: string[];
  current: string[];
  /** What both sides started from; absent when unknown. */
  original?: string[];
  /** A single entry of a repeatable group; a side without it says so. */
  entry?: { mine: boolean; current: boolean; added: boolean };
  suggested?: Side;
  similar?: boolean;
}
type Resolve = (values: RuntimeValues, choice: (key: string) => Side | undefined) => void;
export interface Comparison { differences: Difference[]; resolve: Resolve }

const same = (left: unknown, right: unknown) => JSON.stringify(comparableRuntimeValues(left)) === JSON.stringify(comparableRuntimeValues(right));

function plain(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value)) return value.map(plain).filter(Boolean).join(', ');
  if (typeof value === 'object') return Object.values(value).map(plain).filter(Boolean).join(' ');
  return String(value);
}

function display(field: RuntimeFieldDescriptor, value: RuntimeValue): string {
  const text = formatRuntimeValue(field, value);
  return text.includes('[object Object]') ? plain(value) : text;
}

/** Every difference, plus how to write the decisions into the own values. */
export function compareVersions(form: VersionConflictDialogProps['form'], mine: RuntimeValues, current: RuntimeValues, base?: RuntimeValues, existing = false): Comparison {
  const fields = collectRuntimeFields(form);
  const groups = collectRuntimeGroups(form);
  const defaults = createInitialRuntimeValues(form, { defaults: !existing });
  // What the editor itself adds to the loaded values is no change.
  const sides = { mine: { ...defaults, ...mine }, current: { ...defaults, ...current }, base: base && { ...defaults, ...base } };
  const order = [...new Set([...fields.map((field) => field.repeatableGroupId ?? field.id), ...groups.map((group) => group.id)])];
  const keys = [...new Set([...order, ...Object.keys(sides.mine), ...Object.keys(sides.current)])];
  const differences: Difference[] = [];
  const resolvers: Resolve[] = [];
  for (const key of keys) {
    const [own, other, original] = [sides.mine[key], sides.current[key], sides.base?.[key]];
    if (same(own, other)) continue;
    const field = fields.find((item) => item.id === key && !item.repeatableGroupId);
    const members = fields.filter((item) => item.repeatableGroupId === key);
    const label = field?.label ?? groups.find((group) => group.id === key)?.label ?? key;
    const line = (row: RuntimeValue): string => {
      const cells = (row ?? {}) as Record<string, RuntimeValue>;
      const known = members.flatMap((member) => {
        const text = display(member, cells[member.id]);
        return text ? [`${member.label}: ${text}`] : [];
      });
      // Entries nested inside this one would otherwise differ invisibly.
      const nested = groups.filter((group) => group.parentGroupId === key && plain(cells[group.id])).map((group) => `${group.label}: ${plain(cells[group.id])}`);
      return [...known, ...nested].join(' · ') || plain(row);
    };
    const lines = (value: RuntimeValue): string[] => {
      if (field) return [display(field, value)].filter(Boolean);
      if (!members.length || !Array.isArray(value)) return [plain(value)].filter(Boolean);
      return value.map(line).filter(Boolean);
    };
    const slots = sides.base && !field && members.length ? compareRepeats(original, own, other) : undefined;
    if (slots) {
      let added = 0;
      const rows = slots.map((slot) => {
        if (same(slot.mine, slot.current)) return { slot };
        const isNew = slot.position === undefined;
        if (isNew) added += 1;
        const suggested = slot.similar ? undefined : isNew ? (slot.mine !== undefined ? 'mine' : 'current')
          : same(slot.mine, slot.base) ? 'current' : same(slot.current, slot.base) ? 'mine' : undefined;
        const id = isNew ? `${key}+${added}` : `${key}#${slot.position}`;
        differences.push({
          key: id, label: `${label} · ${isNew ? t('neuer Eintrag') : t('Eintrag {position}', { position: slot.position! + 1 })}`,
          mine: slot.mine === undefined ? [] : [line(slot.mine)], current: slot.current === undefined ? [] : [line(slot.current)],
          entry: { mine: slot.mine !== undefined, current: slot.current !== undefined, added: isNew },
          ...(isNew ? {} : { original: [line(slot.base)] }), ...(suggested ? { suggested } : {}), ...(slot.similar ? { similar: true } : {}),
        });
        return { slot, id };
      });
      resolvers.push((values, choice) => {
        const kept = rows.map(({ slot, id }) => slot[id && choice(id) === 'current' ? 'current' : 'mine']).filter((row) => row !== undefined);
        if (kept.length || Array.isArray(own)) values[key] = kept as RuntimeValue;
        else delete values[key];
      });
      continue;
    }
    const suggested = !sides.base ? undefined : same(own, original) ? 'current' : same(other, original) ? 'mine' : undefined;
    differences.push({
      key, label, mine: lines(own), current: lines(other), ...(sides.base ? { original: lines(original) } : {}), ...(suggested ? { suggested } : {}),
    });
    resolvers.push((values, choice) => {
      if (choice(key) !== 'current') return;
      if (current[key] === undefined) delete values[key];
      else values[key] = current[key];
    });
  }
  return { differences, resolve: (values, choice) => resolvers.forEach((resolver) => resolver(values, choice)) };
}

export function VersionConflictDialog({ form, existing, mine, current, base, author, busy, error, onApply, onCancel }: VersionConflictDialogProps) {
  const id = useId();
  const { differences, resolve } = useMemo(() => compareVersions(form, mine, current, base, existing), [form, mine, current, base, existing]);
  const [chosen, setChosen] = useState<Record<string, Side>>({});
  useEffect(() => setChosen({}), [differences]);
  const choice = (item: Difference) => chosen[item.key] ?? item.suggested;
  const open = differences.filter((item) => !choice(item)).length;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);

  const apply = () => {
    const values = { ...mine };
    const decisions = new Map(differences.map((item) => [item.key, choice(item)]));
    resolve(values, (key) => decisions.get(key));
    onApply(values);
  };

  const option = (item: Difference, side: Side, heading: string) => (
    <label style={{
      display: 'flex', gap: '.5rem', alignItems: 'flex-start', padding: '.6rem .7rem', borderRadius: 8, cursor: 'pointer',
      border: `1px solid ${choice(item) === side ? 'var(--primary, #4f46e5)' : 'var(--border, #e2e8f0)'}`,
      background: choice(item) === side ? 'var(--primary-light, #e0e7ff)' : 'transparent',
    }}>
      <input type="radio" name={`${id}-${item.key}`} checked={choice(item) === side} disabled={busy}
        onChange={() => setChosen((values) => ({ ...values, [item.key]: side }))} />
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <small style={{ display: 'block', color: 'var(--text-muted, #475569)' }}>{heading}</small>
        {item[side].length ? item[side].map((line, index) => <span key={index} style={{ display: 'block' }}>{line}</span>) : <em>{item.entry ? (item.entry.added ? t('nicht vorhanden') : t('entfernt')) : t('leer')}</em>}
      </span>
    </label>
  );

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, .6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !busy) onCancel(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="card" style={{ width: '100%', maxWidth: 720, maxHeight: '90vh', margin: 0, display: 'flex', flexDirection: 'column' }}>
        <h2 id={`${id}-title`} ref={title} tabIndex={-1} style={{ margin: '0 0 .4rem', fontSize: '1.15rem', outline: 'none' }}>{t('Dieses Dokument wurde inzwischen geändert')}</h2>
        <p style={{ margin: '0 0 1rem', color: 'var(--text-muted, #475569)', fontSize: '.9rem' }}>
          {author ? t('Der aktuelle Stand ist von {author}. ', { author }) : ''}{t('Bitte festlegen, was gelten soll. Gespeichert wird erst beim Finalisieren.')}
        </p>
        <div style={{ overflowY: 'auto', display: 'grid', gap: '1rem' }}>
          {differences.length === 0 && <p style={{ margin: 0 }}>{t('Ihre Eingaben stimmen mit dem aktuellen Stand überein.')}</p>}
          {differences.map((item) => (
            <fieldset key={item.key} style={{ border: 0, margin: 0, padding: 0 }}>
              <legend style={{ fontWeight: 600, fontSize: '.9rem', padding: 0, marginBottom: '.35rem' }}>
                {item.label}{!item.suggested && base && <span style={{ marginLeft: '.5rem', color: '#92400e', fontWeight: 500 }}>{item.similar ? t('ähnlicher Eintrag auf beiden Seiten') : t('von beiden geändert')}</span>}
              </legend>
              {item.original && (
                <p style={{ margin: '0 0 .4rem', fontSize: '.84rem', color: 'var(--text-muted, #475569)', overflowWrap: 'anywhere' }}>
                  {t('Ursprünglich:')} {item.original.length > 1 ? item.original.map((text, index) => <span key={index} style={{ display: 'block' }}>{text}</span>) : item.original[0] || <em>{t('leer')}</em>}
                </p>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '.5rem', fontSize: '.88rem' }}>
                {option(item, 'mine', t('Meine Eingabe'))}
                {option(item, 'current', t('Aktueller Stand'))}
              </div>
            </fieldset>
          ))}
        </div>
        {error && <p role="alert" style={{ color: 'var(--danger, #dc2626)', margin: '.75rem 0 0' }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap', marginTop: '1.1rem' }}>
          {open > 0 && <span role="status" style={{ marginRight: 'auto', fontSize: '.85rem', color: 'var(--text-muted, #475569)' }}>{open === 1 ? t('Noch eine Angabe auswählen') : t('Noch {open} Angaben auswählen', { open })}</span>}
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>{t('Später entscheiden')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || open > 0} style={busy || open > 0 ? { opacity: .5, cursor: 'not-allowed' } : undefined} onClick={apply}>{t('Übernehmen und weiter bearbeiten')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
