import { t } from 'core';
import { useDraftGuard } from '../hooks/useDraftGuard';
import { useEffect, useState, type ReactNode } from 'react';
import { API_BASE_URL } from '../integration/apiBaseUrl';

interface PluginContribution {
  pluginId: string;
  extensionPoint: string;
  key: string;
  label?: string;
  propertySchema?: Record<string, unknown>;
  secretKeys?: string[];
  scope?: 'global' | 'form';
  /** A check the plugin offers next to its settings, e.g. "send a test event". */
  actionId?: string;
  actionLabel?: string;
}
interface PluginSnapshot { contributions?: PluginContribution[] }
interface Entry { baseline: string; pluginId: string; contribution: PluginContribution; draft: Record<string, unknown>; saving: boolean; message?: string; error?: string }
const API = `${API_BASE_URL}/plugins`;
function asText(value: unknown): string { return value === undefined || value === null ? '' : String(value); }
function fields(contribution: PluginContribution): Record<string, Record<string, unknown>> {
  const properties = contribution.propertySchema?.properties;
  return properties && typeof properties === 'object' && !Array.isArray(properties) ? properties as Record<string, Record<string, unknown>> : {};
}
/** Fields that name the same `group` are shown together under that heading; their keys stay flat. */
function grouped(properties: Record<string, Record<string, unknown>>): [string, Record<string, Record<string, unknown>>][] {
  const groups = new Map<string, Record<string, Record<string, unknown>>>();
  for (const [key, descriptor] of Object.entries(properties)) {
    const group = asText(descriptor.group);
    groups.set(group, { ...groups.get(group), [key]: descriptor });
  }
  return [...groups];
}
function objectValue(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function hydrate(properties: Record<string, Record<string, unknown>>, stored: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties).map(([key, descriptor]) => {
    if (descriptor.type === 'object') {
      const nested = descriptor.properties && typeof descriptor.properties === 'object' && !Array.isArray(descriptor.properties) ? descriptor.properties as Record<string, Record<string, unknown>> : {};
      return [key, hydrate(nested, objectValue(stored[key]))];
    }
    if (descriptor.type === 'boolean') return [key, typeof stored[key] === 'boolean' ? stored[key] : descriptor.default !== undefined ? descriptor.default : false];
    return [key, stored[key] ?? descriptor.default ?? ''];
  }));
}
function readPath(source: Record<string, unknown>, path: string): unknown { return path.split('.').reduce<unknown>((value, part) => objectValue(value)[part], source); }
function writePath(source: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const result = { ...source };
  const parts = path.split('.');
  let cursor = result;
  parts.slice(0, -1).forEach((part) => { cursor[part] = { ...objectValue(cursor[part]) }; cursor = cursor[part] as Record<string, unknown>; });
  cursor[parts[parts.length - 1]] = value;
  return result;
}
/** What the server sends in place of a stored secret, and takes back as "unchanged". */
const STORED = '***';
/** A secret or a consent belongs to the address it was given for (`boundTo`). With another
 * address both start over, back at the old one they are as stored. The server insists on it. */
function settleBound(properties: Record<string, Record<string, unknown>>, stored: Record<string, unknown>, draft: Record<string, unknown>, changed: string): Record<string, unknown> {
  const address = (value: unknown) => asText(value).trim().replace(/\/+$/, '');
  const same = address(draft[changed]) === address(stored[changed]);
  return Object.fromEntries(Object.entries(draft).map(([key, value]) => {
    if (properties[key]?.boundTo !== changed) return [key, value];
    const none = properties[key].type === 'boolean' ? false : '';
    if (same) return [key, value === none ? stored[key] : value];
    return [key, properties[key].type === 'boolean' || value === STORED ? none : value];
  }));
}
function renderFields(properties: Record<string, Record<string, unknown>>, draft: Record<string, unknown>, update: (path: string, value: unknown) => void, secretKeys: string[] = [], prefix = ''): ReactNode {
  return Object.entries(properties).map(([key, descriptor]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    const title = asText(descriptor.title) || key;
    if (descriptor.type === 'object') {
      const nested = descriptor.properties && typeof descriptor.properties === 'object' && !Array.isArray(descriptor.properties) ? descriptor.properties as Record<string, Record<string, unknown>> : {};
      return <fieldset key={path} style={{ gridColumn: '1 / -1', border: '1px solid var(--border)', borderRadius: 8, padding: '0.75rem' }}><legend style={{ padding: '0 0.35rem', color: 'var(--text-muted)', fontSize: '0.8rem' }}>{title}</legend><div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.35rem' }}>{renderFields(nested, draft, update, secretKeys, path)}</div></fieldset>;
    }
    if (descriptor.type === 'boolean') {
      return <label key={path} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', minHeight: 38, padding: '0.35rem 0' }}><span>{title}</span><span style={{ position: 'relative', width: 42, height: 24, display: 'inline-flex' }}><input type="checkbox" checked={Boolean(readPath(draft, path))} onChange={(event) => update(path, event.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} /><span aria-hidden="true" style={{ position: 'absolute', inset: 0, borderRadius: 999, background: Boolean(readPath(draft, path)) ? '#2563eb' : '#cbd5e1', transition: 'background 0.15s', cursor: 'pointer' }}><span style={{ position: 'absolute', top: 3, left: Boolean(readPath(draft, path)) ? 21 : 3, width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left 0.15s' }} /></span></span></label>;
    }
    const format = asText(descriptor.format);
    const secret = secretKeys.includes(key) || format === 'password';
    const options = Array.isArray(descriptor.enum) ? descriptor.enum.map(String) : undefined;
    const optionLabels = Array.isArray(descriptor.enumLabels) ? descriptor.enumLabels.map(String) : [];
    const value = asText(readPath(draft, path));
    const hint = secret && value === STORED ? t('Hinterlegt. Zum Ändern einfach überschreiben, zum Entfernen leeren.') : '';
    const input = options
      ? <select className="form-input" value={value} onChange={(event) => update(path, event.target.value)}>{options.map((option, index) => <option key={option} value={option}>{optionLabels[index] || option}</option>)}</select>
      : format === 'textarea' && !secret
        ? <textarea className="form-input" rows={3} value={value} onChange={(event) => update(path, event.target.value)} />
        : <input className="form-input" type={secret ? 'password' : format === 'uri' ? 'url' : format === 'email' ? 'email' : 'text'} value={value} onChange={(event) => update(path, event.target.value)} autoComplete={secret ? 'new-password' : undefined} placeholder={secret ? t('Nicht hinterlegt') : undefined}
          onFocus={secret && value === STORED ? (event) => event.target.select() : undefined} />;
    return <label key={path} className="form-label"><span>{title}</span>{input}
      {hint && <small style={{ display: 'block', marginTop: '.4rem', color: 'var(--text-muted)' }}>{hint}</small>}
      {descriptor.description && typeof descriptor.description === 'string' ? <small style={{ display: 'block', marginTop: '.4rem', color: 'var(--text-muted)' }}>{descriptor.description}</small> : null}
    </label>;
  });
}
/** All global plugin settings, or with `pluginId` those of one plugin on its own page (nothing if it has none). */
export default function PluginSettingsHost({ title = t('Plugin-Einstellungen'), section, pluginId, onSaved }: { title?: string; section?: 'terminology' | 'plugins'; pluginId?: string; onSaved?: () => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const snapshotResponse = await fetch(API, { credentials: 'include' });
        const snapshot = await snapshotResponse.json() as PluginSnapshot;
        if (!snapshotResponse.ok) throw new Error((snapshot as { error?: string }).error || t('Plugins konnten nicht geladen werden.'));
        const contributions = (snapshot.contributions || []).filter((item) => item.extensionPoint === 'settings' && item.scope === 'global' && (!pluginId || item.pluginId === pluginId));
        const loaded = await Promise.all(contributions.map(async (contribution) => {
          const response = await fetch(`${API}/settings/${encodeURIComponent(contribution.pluginId)}`, { credentials: 'include' });
          const body = await response.json() as { settings?: Record<string, unknown>; error?: string };
          if (!response.ok) throw new Error(body.error || t('{label} konnte nicht geladen werden.', { label: contribution.label || contribution.pluginId }));
          const stored = body.settings || {};
          const draft = hydrate(fields(contribution), stored);
          return { pluginId: contribution.pluginId, contribution, draft, baseline: JSON.stringify(draft), saving: false };
        }));
        if (active) setEntries(loaded);
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : t('Plugin-Einstellungen konnten nicht geladen werden.')); }
      finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [pluginId]);
  const updateDraft = (pluginId: string, key: string, value: unknown) => setEntries((current) => current.map((entry) => entry.pluginId === pluginId ? { ...entry, draft: settleBound(fields(entry.contribution), JSON.parse(entry.baseline), writePath(entry.draft, key, value), key), message: '', error: '' } : entry));
  const save = async (entry: Entry) => {
    setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, saving: true, message: '', error: '' } : item));
    try {
      const response = await fetch(`${API}/settings/${encodeURIComponent(entry.pluginId)}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry.draft) });
      const body = await response.json() as { settings?: Record<string, unknown>; error?: string };
      if (!response.ok) throw new Error(body.error || t('Plugin-Einstellungen konnten nicht gespeichert werden.'));
      const stored = body.settings || {};
      const draft = hydrate(fields(entry.contribution), stored);
      setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, draft, baseline: JSON.stringify(draft), saving: false, message: t('Gespeichert.') } : item));
      onSaved?.();
    } catch (reason) {
      setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, saving: false, error: reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.') } : item));
      throw reason;
    }
  };
  const runAction = async (entry: Entry) => {
    const actionId = entry.contribution.actionId!;
    setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, saving: true, message: '', error: '' } : item));
    try {
      const response = await fetch(`${API}/actions/${encodeURIComponent(entry.pluginId)}/${encodeURIComponent(actionId)}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await response.json().catch(() => ({})) as { message?: string; error?: string; errors?: Array<{ message: string }> };
      if (!response.ok) throw new Error(body.error || body.errors?.map((item) => item.message).join(' ') || t('Die Prüfung ist fehlgeschlagen.'));
      setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, saving: false, message: body.message || t('Erledigt.') } : item));
    } catch (reason) {
      setEntries((current) => current.map((item) => item.pluginId === entry.pluginId ? { ...item, saving: false, error: reason instanceof Error ? reason.message : t('Die Prüfung ist fehlgeschlagen.') } : item));
    }
  };
  const changed = entries.filter(entry => JSON.stringify(entry.draft) !== entry.baseline);
  useDraftGuard(changed.length > 0, entries.some(entry => entry.saving), async () => {
    for (const entry of changed) await save(entry);
  });
  const visible = entries.filter(entry => !section || (entry.pluginId === 'hapi-terminology') === (section === 'terminology'));
  if (loading) return <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('Plugin-Einstellungen werden geladen…')}</div>;
  if (error) return <div style={{ color: '#b91c1c', fontSize: '0.85rem' }}>{error}</div>;
  if (visible.length === 0 && pluginId) return null;
  if (visible.length === 0) return <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{section === 'terminology' ? t('Das HAPI-Plugin ist nicht aktiv.') : t('Keine weiteren globalen Plugin-Einstellungen vorhanden.')}</div>;
  return <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
    {pluginId ? <h3>{title}</h3> : <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{title} {t('werden separat pro Plugin gespeichert. Status und weitere Bereiche stehen unter')} <a href="/plugins">Plugins</a> {t('in den Details.')}</div>}
    {visible.map((entry) => <fieldset disabled={entry.saving} key={`${entry.pluginId}:${entry.contribution.key}`} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '1rem' }}>
      <h4 style={{ margin: '0 0 0.25rem' }}>{entry.contribution.label || entry.pluginId}{changed.includes(entry) && t(' · Ungespeichert')}</h4>
      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginBottom: '0.75rem' }}>{entry.pluginId}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))', gap: '1rem' }}>
        {grouped(fields(entry.contribution)).map(([group, properties]) => {
          const inputs = renderFields(properties, entry.draft, (path, value) => updateDraft(entry.pluginId, path, value), entry.contribution.secretKeys ? [...entry.contribution.secretKeys] : []);
          return group ? <fieldset key={group} style={{ gridColumn: '1 / -1', border: '1px solid var(--border)', borderRadius: 8, padding: '0.75rem' }}><legend style={{ padding: '0 0.35rem', fontWeight: 650, fontSize: '0.8rem' }}>{group}</legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))', gap: '0.75rem 1.25rem', alignItems: 'start' }}>{inputs}</div></fieldset> : inputs;
        })}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '1rem' }}><button className="btn btn-secondary" type="button" disabled={entry.saving || !changed.includes(entry)} onClick={() => void save(entry).catch(() => undefined)}>{entry.saving ? t('Speichert…') : t('Plugin-Einstellungen speichern')}</button>{entry.contribution.actionId && <button className="btn btn-secondary" type="button" disabled={entry.saving || changed.includes(entry)} title={changed.includes(entry) ? t('Erst speichern') : undefined} onClick={() => void runAction(entry)}>{entry.contribution.actionLabel || t('Prüfen')}</button>}{entry.message && <span style={{ color: '#15803d', fontSize: '0.8rem' }}>{entry.message}</span>}{entry.error && <span style={{ color: '#b91c1c', fontSize: '0.8rem' }}>{entry.error}</span>}</div>
    </fieldset>)}
  </div>;
}
