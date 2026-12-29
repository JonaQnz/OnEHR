import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, Save } from 'lucide-react';
import type { FormDefinitionV1, RuntimeValues } from 'core';
import FormRuntime, { type FormRuntimeHandle } from '../components/FormRuntime';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';

interface GuestForm {
  title: string; organisation?: string; intro?: string; expiresAt: string;
  form: FormDefinitionV1; values: RuntimeValues; revision: number;
}
interface Issue { path?: string; message: string }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/guest/${path}`, { ...init, headers: { 'Content-Type': 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || 'Das hat leider nicht geklappt. Bitte später erneut versuchen.'), { body });
  return body as T;
}

const until = (iso: string) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'long', timeStyle: 'short' });

/** What a patient sees after opening a link: one form, no menus, no other data. */
export default function PatientLink() {
  const { token = '' } = useParams();
  const runtime = useRef<FormRuntimeHandle>(null);
  const [data, setData] = useState<GuestForm>();
  const [values, setValues] = useState<RuntimeValues>({});
  const [revision, setRevision] = useState<number>();
  const [state, setState] = useState<'loading' | 'open' | 'saving' | 'sending' | 'done' | 'closed'>('loading');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  useDocumentTitle(data?.title || 'Formular');

  useEffect(() => {
    let current = true;
    call<GuestForm>(encodeURIComponent(token)).then((loaded) => {
      if (!current) return;
      setData(loaded); setValues(loaded.values || {}); setRevision(loaded.revision); setState('open');
    }).catch((reason: Error) => { if (current) { setError(reason.message); setState('closed'); } });
    return () => { current = false; };
  }, [token]);

  const save = async () => {
    setState('saving'); setError(''); setMessage('');
    try {
      const saved = await call<{ revision: number }>(`${encodeURIComponent(token)}/values`, { method: 'PUT', body: JSON.stringify({ values: runtime.current?.getValues() || values, revision }) });
      setRevision(saved.revision);
      setMessage(`Zwischengespeichert. Sie können mit demselben Link bis ${until(data!.expiresAt)} weitermachen.`);
    } catch (reason) { setError((reason as Error).message); }
    setState('open');
  };
  const send = async (submitted: RuntimeValues) => {
    setState('sending'); setError(''); setMessage(''); setIssues([]);
    try {
      await call(`${encodeURIComponent(token)}/submit`, { method: 'POST', body: JSON.stringify({ values: submitted, revision }) });
      setState('done');
    } catch (reason) {
      const body = (reason as { body?: { revision?: number; issues?: Issue[] } }).body;
      if (typeof body?.revision === 'number') setRevision(body.revision);
      setIssues(body?.issues || []);
      setError((reason as Error).message);
      setState('open');
      return false;
    }
  };

  const shell = (content: React.ReactNode) => (
    <main style={{ minHeight: '100vh', background: 'var(--bg, #f6f7f9)', padding: 'clamp(0.75rem, 3vw, 2rem)' }}>
      <div style={{ maxWidth: 820, margin: '0 auto', display: 'grid', gap: '1rem' }}>
        {data?.organisation && <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>{data.organisation}</div>}
        {content}
        {window.location.protocol === 'https:' && <small style={{ color: 'var(--text-muted, #64748b)' }}>Ihre Angaben werden verschlüsselt übertragen.</small>}
      </div>
    </main>
  );

  if (state === 'loading') return shell(<div className="card">Das Formular wird geladen …</div>);
  if (state === 'closed' || !data) return shell(<div role="alert" className="card" style={{ color: '#b91c1c' }}>{error}</div>);
  if (state === 'done') return shell(
    <div role="status" className="card" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
      <CheckCircle2 size={22} color="#15803d" />
      <div><strong>Vielen Dank!</strong><div>Ihre Angaben sind angekommen. Sie können dieses Fenster jetzt schließen.</div></div>
    </div>,
  );

  const busy = state === 'saving' || state === 'sending';
  return shell(<>
    <section className="card" style={{ display: 'grid', gap: '0.4rem' }}>
      <h1 style={{ margin: 0, fontSize: '1.35rem' }}>{data.title}</h1>
      {data.intro && <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{data.intro}</p>}
      <small style={{ color: 'var(--text-muted, #64748b)' }}>Dieser Link gilt bis {until(data.expiresAt)}.</small>
    </section>
    {error && <div role="alert" className="card" style={{ color: '#b91c1c', borderColor: '#fecaca' }}>{error}{issues.length > 0 && <ul style={{ margin: '0.5rem 0 0' }}>{issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>}</div>}
    {message && <div role="status" className="card" style={{ color: '#15803d', borderColor: '#bbf7d0' }}>{message}</div>}
    <div className="card">
      <FormRuntime ref={runtime} definition={data.form} initialValues={data.values} mode="edit" busy={busy} showHeader={false}
        terminologyUrl={`${API_BASE_URL}/guest/${encodeURIComponent(token)}/terminology`}
        submitLabel={state === 'sending' ? 'Wird gesendet …' : 'Absenden'} onValuesChange={setValues} onSubmit={send} />
    </div>
    <div><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void save()}><Save size={16} /> {state === 'saving' ? 'Wird gespeichert …' : 'Zwischenspeichern und später weitermachen'}</button></div>
  </>);
}
