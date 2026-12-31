/**
 * Draws the views plugins bring along (plugin-api `registerView`): on the
 * plugin's own page, or next to an open form. A view consists of building
 * blocks in the style of onEHR, or of a page of its own in a closed frame.
 */
import { t } from 'core';
import { Component, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { offerDownload, shareLink, type OfferedFile, type SharedLink } from '../integration/pluginResults';
import type { PluginActionContext } from './PluginHost';
import { SharedLinkField } from './SharedLinkField';
import '../pages/studio.css';
import './pluginViews.css';

type Tone = 'neutral' | 'good' | 'warning' | 'bad';
type Json = Record<string, unknown>;
interface Button { actionId: string; label: string; input?: Json; confirm?: string; primary?: boolean }
interface Field { name: string; label: string; type?: string; options?: { value: string; label: string }[]; value?: string | number | boolean; required?: boolean; description?: string }
type Cell = string | number | { text: string; tone?: Tone };
type Block =
  | { type: 'text'; text: string; tone?: Tone }
  | { type: 'stats'; items: { label: string; value: string | number; tone?: Tone }[] }
  | { type: 'table'; title?: string; columns: string[]; rows: { cells: Cell[]; buttons?: Button[] }[]; empty?: string }
  | { type: 'form'; title?: string; fields: Field[]; submit: Button }
  | { type: 'buttons'; buttons: Button[] };
interface View { blocks?: Block[]; html?: string }
interface Contribution { pluginId: string; extensionPoint: string; key: string; slot?: string; label?: string; actionId?: string; actions?: { actionId: string; readsOnly?: boolean }[] }
interface Result { view?: View; message?: string; error?: string; errors?: { message: string }[]; data?: Json; formValues?: Json; download?: { fileName: string; mediaType: string; base64: string }; share?: unknown }

const API = `${API_BASE_URL}/plugins`;
const list = <T,>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
// With an open session the server uses the stored form, so only the values travel.
const bodyOf = (context: PluginActionContext) => (context.sessionId ? { ...context, form: undefined } : context);
const STATUS: Record<Tone, string> = { neutral: 'is-muted', good: 'is-live', warning: 'is-draft', bad: 'is-danger' };

async function call(pluginId: string, actionId: string, body: object): Promise<Result> {
  const response = await fetch(`${API}/actions/${encodeURIComponent(pluginId)}/${encodeURIComponent(actionId)}`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({})) as Result;
  if (!response.ok) throw new Error(result.error || list(result.errors).map((item) => item.message).join(' ') || t('Das hat nicht geklappt.'));
  return result;
}

// plugin-frame.html has an origin of its own (no allow-same-origin), so the page drawn in it reaches neither onEHR,
// the session nor storage, and its policy shuts off the network. What remains is the message channel below.
function OwnPage({ html, title, run }: { html: string; title: string; run: (actionId: string, input?: Json) => Promise<Result> }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || !event.data || typeof event.data !== 'object') return;
      const { onehr, id, actionId, input } = event.data as Json;
      if (onehr === 'size') setHeight(Math.min(Math.max(Math.ceil(Number((event.data as Json).height)) || 0, 40), 2400));
      if (onehr !== 'run' || typeof actionId !== 'string') return;
      run(actionId, input && typeof input === 'object' && !Array.isArray(input) ? input as Json : undefined).then(
        ({ data, message }) => target.postMessage({ onehr: 'result', id, result: { data, message } }, '*'),
        (reason: unknown) => target.postMessage({ onehr: 'result', id, error: reason instanceof Error ? reason.message : t('Das hat nicht geklappt.') }, '*'),
      );
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [run]);
  return <iframe ref={frame} className="plugin-view-frame" title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" src="/plugin-frame.html" style={{ height }}
    onLoad={() => frame.current?.contentWindow?.postMessage({ onehr: 'page', html }, '*')} />;
}

function FormBlock({ block, disabled, press }: { block: Extract<Block, { type: 'form' }>; disabled: boolean; press: (button: Button, input?: Json) => void }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    press(block.submit, { ...block.submit.input, ...Object.fromEntries(list(block.fields).map(({ name, type }) => {
      const value = values.get(name);
      return [name, type === 'checkbox' ? value !== null : type === 'number' ? (value === '' || value === null ? null : Number(value)) : String(value ?? '')];
    })) });
  };
  return <form className="plugin-view-form" onSubmit={submit}>
    {block.title && <h4>{block.title}</h4>}
    {list(block.fields).map((field) => {
      const shared = { name: field.name, required: field.required, className: 'form-input' };
      const text = typeof field.value === 'boolean' || field.value === undefined ? '' : String(field.value);
      if (field.type === 'checkbox') return <label key={field.name} className="plugin-view-check"><input type="checkbox" name={field.name} defaultChecked={field.value === true} /> {field.label}</label>;
      return <label key={field.name} className={`form-label${field.type === 'number' || field.type === 'date' ? ' is-short' : ''}`}><span>{field.label}</span>
        {field.type === 'textarea' ? <textarea {...shared} rows={3} defaultValue={text} />
          : field.type === 'select' ? <select {...shared} defaultValue={text}>{list(field.options).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : <input {...shared} type={field.type === 'number' || field.type === 'date' ? field.type : 'text'} step={field.type === 'number' ? 'any' : undefined} defaultValue={text} />}
        {field.description && <small className="studio-muted">{field.description}</small>}
      </label>;
    })}
    <button className="btn" type="submit" disabled={disabled}>{block.submit.label}</button>
  </form>;
}

function BlockView({ block, allowed, busy, press }: { block: Block; allowed: (actionId: string) => boolean; busy: boolean; press: (button: Button, input?: Json) => void }) {
  const buttons = (items: Button[] | undefined, small = false) => list(items).map((button, index) => <button key={index} type="button"
    className={button.primary ? 'btn' : 'btn btn-secondary'} style={small ? { padding: '.25rem .6rem', fontSize: '.75rem' } : undefined}
    disabled={busy || !allowed(button.actionId)} onClick={() => press(button)}>{button.label}</button>);
  switch (block?.type) {
    case 'text': return <p className={`plugin-view-text is-${block.tone || 'neutral'}`}>{String(block.text)}</p>;
    case 'stats': return <div className="plugin-view-stats">{list(block.items).map((item) => <div key={item.label} className={`is-${item.tone || 'neutral'}`}><strong>{item.value}</strong><span>{item.label}</span></div>)}</div>;
    case 'table': return <div>
      {block.title && <h4>{block.title}</h4>}
      {!list(block.rows).length ? <p className="studio-muted">{block.empty || t('Keine Einträge.')}</p> : <div className="plugin-view-scroll"><table className="studio-table">
        <thead><tr>{list(block.columns).map((column) => <th key={column}>{column}</th>)}{block.rows.some((row) => list(row.buttons).length) && <th aria-label={t('Aktionen')} />}</tr></thead>
        <tbody>{block.rows.map((row, index) => <tr key={index}>{list(row.cells).map((cell, column) => <td key={column}>
          {typeof cell === 'object' && cell ? cell.tone ? <span className={`studio-status ${STATUS[cell.tone] || 'is-muted'}`}>{cell.text}</span> : cell.text : cell}</td>)}
          {block.rows.some((item) => list(item.buttons).length) && <td><span className="studio-actions">{buttons(row.buttons, true)}</span></td>}</tr>)}</tbody>
      </table></div>}
    </div>;
    case 'form': return <FormBlock block={block} disabled={busy || !allowed(block.submit?.actionId)} press={press} />;
    case 'buttons': return <div className="studio-actions">{buttons(block.buttons)}</div>;
    default: return null; // from a newer plugin: skip what this version does not know
  }
}

function PluginViewPanel({ contribution, context, locked, onFormValues }: { contribution: Contribution; context: PluginActionContext; locked: boolean; onFormValues?: (values: Json) => void }) {
  const { pluginId, actionId: viewId, label } = contribution;
  const [view, setView] = useState<View>();
  const [drawn, setDrawn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [file, setFile] = useState<OfferedFile>();
  const [share, setShare] = useState<SharedLink>();
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  // Always the values on screen, without drawing the view again on every key stroke.
  const latest = useRef(context);
  latest.current = context;
  const { sessionId } = context;
  const status = context.metadata?.status;

  const ownPage = useRef(false);
  const drawnFor = useRef('');
  const draw = useCallback(async () => {
    try {
      const { view: next } = await call(pluginId, viewId!, bodyOf(latest.current));
      ownPage.current = typeof next?.html === 'string';
      setView(next); setDrawn((n) => n + 1);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('Die Ansicht ließ sich nicht laden.')); }
  }, [pluginId, viewId]);
  useEffect(() => {
    // What somebody has open in a page of the plugin's own would be gone with every drawing. The first save
    // ("draft" becomes "in progress") is no reason for that, the end of the form is.
    const state = `${sessionId}:${['submitted', 'cancelled'].includes(String(status))}`;
    if (ownPage.current && drawnFor.current === state) return;
    drawnFor.current = state;
    setError(''); void draw();
  }, [draw, sessionId, status]);

  const allowed = (actionId: string) => { const action = contribution.actions?.find((item) => item.actionId === actionId); return Boolean(action) && (!locked || action!.readsOnly === true); };
  const gate = useRef(allowed);
  gate.current = allowed;
  const write = useRef(onFormValues);
  // A form that can no longer change takes nothing, whatever a view sends.
  write.current = locked ? undefined : onFormValues;
  const run = useCallback(async (actionId: string, input?: Json) => {
    if (!gate.current(actionId)) throw new Error(t('Diese Aktion steht hier nicht zur Verfügung.'));
    const result = await call(pluginId, actionId, { ...bodyOf(latest.current), input });
    if (result.download && typeof result.download.base64 === 'string') setFile(offerDownload(result.download));
    setShare(shareLink(result.share));
    if (result.formValues && typeof result.formValues === 'object' && !Array.isArray(result.formValues)) write.current?.(result.formValues);
    return result;
  }, [pluginId]);
  const press = async (button: Button, input = button.input) => {
    if (button.confirm && !window.confirm(button.confirm)) return;
    setBusy(true); setMessage(''); setError(''); setFile(undefined); setShare(undefined);
    try {
      setMessage((await run(button.actionId, input)).message || t('Erledigt.'));
      await draw();
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Das hat nicht geklappt.')); }
    finally { setBusy(false); }
  };

  return <section className="plugin-view" aria-label={label}>
    <header><h3>{label}</h3><button type="button" className="plugin-view-refresh" aria-label={t('{label} aktualisieren', { label })} disabled={busy} onClick={() => { setError(''); void draw(); }}><RefreshCw size={14} /></button></header>
    {error && <div role="alert" className="studio-error">{error}</div>}
    {!view && !error && <p className="studio-muted">{t('Wird geladen …')}</p>}
    {typeof view?.html === 'string' ? <OwnPage key={drawn} html={view.html} title={label || pluginId} run={run} />
      : list(view?.blocks).map((block, index) => <BlockView key={`${block?.type}-${index}-${block?.type === 'form' ? drawn : ''}`} block={block} allowed={allowed} busy={busy} press={(button, input) => void press(button, input)} />)}
    {message && <div role="status" className="plugin-view-message">{message}{file?.viewable && <> <a href={file.url} target="_blank" rel="noreferrer">{file.fileName} {t('öffnen')}</a></>}</div>}
    {share && <SharedLinkField key={share.url} link={share} />}
  </section>;
}

/** A view a plugin got wrong must not take the form next to it down. */
class Fence extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() { return this.state.broken ? <div role="alert" className="studio-error">{t('Diese Plugin-Ansicht ist fehlerhaft und wird nicht angezeigt.')}</div> : this.props.children; }
}

export default function PluginViews({ slot, pluginId, context = {}, locked = false, onFormValues }: { slot: 'plugin' | 'session'; pluginId?: string; context?: PluginActionContext; locked?: boolean; /** Puts values a view proposes into the open form. */ onFormValues?: (values: Json) => void }) {
  const [views, setViews] = useState<Contribution[]>([]);
  useEffect(() => {
    let active = true;
    fetch(API, { credentials: 'include' }).then(async (response) => {
      const { contributions } = (response.ok ? await response.json() : {}) as { contributions?: Contribution[] };
      if (active) setViews(list(contributions).filter((item) => item.extensionPoint === 'ui' && item.slot === slot && item.actionId && (!pluginId || item.pluginId === pluginId)));
    }).catch(() => undefined); // the page works without them
    return () => { active = false; };
  }, [slot, pluginId]);
  return <>{views.map((item) => <Fence key={`${item.pluginId}:${item.key}`}><PluginViewPanel contribution={item} context={context} locked={locked} onFormValues={onFormValues} /></Fence>)}</>;
}
