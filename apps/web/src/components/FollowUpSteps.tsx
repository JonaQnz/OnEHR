import { currentLocale, t } from 'core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { API_BASE_URL } from '../integration/apiBaseUrl';

/** What still has to happen after a document was saved. The document itself is
 * final by then; "Jetzt ausführen" repeats the step only. */
export interface FollowUpStep {
  id: string;
  kind: string;
  path?: string;
  versionUid: string;
  ehrId: string;
  status: 'pending' | 'completed' | 'failed';
  attempts: number;
  running?: boolean;
  nextAttemptAt?: string;
  lastError?: string;
  createdAt: string;
}

const statusLabels: Record<FollowUpStep['status'], string> = { pending: t('Offen'), completed: t('Erledigt'), failed: t('Fehlgeschlagen') };
const statusColors: Record<FollowUpStep['status'], string> = { pending: '#92400e', completed: 'var(--success-hover)', failed: 'var(--danger-hover)' };

export const formatTimestamp = (value: string) => new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));

export async function technicalRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/admin/technical${path}`, { ...options, credentials: 'include' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || t('Anfrage fehlgeschlagen ({status})', { status: response.status }));
  return body as T;
}

export function FollowUpStepList({ steps, empty, onChanged }: { steps: readonly FollowUpStep[]; empty: string; onChanged: () => void }) {
  const [running, setRunning] = useState('');
  const [error, setError] = useState('');
  // A running step ends within seconds; show how.
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    if (!steps.some((step) => step.running)) return undefined;
    const timer = setTimeout(() => changed.current(), 3000);
    return () => clearTimeout(timer);
  }, [steps]);
  async function retry(step: FollowUpStep) {
    setRunning(step.id);
    setError('');
    try {
      const { status } = await technicalRequest<{ status: FollowUpStep['status'] }>(`/post-commit-steps/${encodeURIComponent(step.id)}/retry`, { method: 'POST' });
      if (status !== 'completed') setError(t('Der Schritt ist wieder fehlgeschlagen. Er wird automatisch weiter versucht.'));
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Der Schritt konnte nicht gestartet werden.'));
    } finally { setRunning(''); }
  }
  return <>
    {error && <p role="alert" style={{ color: 'var(--danger-hover)', margin: '0 0 .6rem' }}>{error}</p>}
    {steps.length === 0 ? <p style={{ margin: 0, color: 'var(--text-muted)' }}>{empty}</p> : (
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '.5rem' }}>
        {steps.map((step) => (
          <li key={step.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '.6rem 1rem', alignItems: 'flex-start', padding: '.6rem .75rem', border: '1px solid var(--border)', borderRadius: 8 }}>
            <div style={{ flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere', fontSize: '.88rem' }}>
              <strong>{step.kind === 'folder' ? t('Ordnerablage{value}', { value: step.path ? `: ${step.path}` : '' }) : step.kind}</strong>
              <span style={{ marginLeft: '.6rem', color: statusColors[step.status], fontWeight: 600 }}>{step.running ? t('Läuft') : statusLabels[step.status]}</span>
              <small style={{ display: 'block', color: 'var(--text-muted)' }}>
                {step.versionUid} · {formatTimestamp(step.createdAt)} · {step.attempts === 1 ? t('1 Versuch') : t('{attempts} Versuche', { attempts: step.attempts })}
                {step.nextAttemptAt && t(' · nächster Versuch {formatTimestamp}', { formatTimestamp: formatTimestamp(step.nextAttemptAt) })}
              </small>
              {step.lastError && <small style={{ display: 'block', color: 'var(--danger-hover)' }}>{step.lastError}</small>}
            </div>
            {step.status !== 'completed' && !step.running && (
              <button type="button" className="btn btn-secondary" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: '.8rem', padding: '.35rem .7rem' }}
                disabled={running !== ''} onClick={() => void retry(step)}>{running === step.id ? t('Läuft…') : t('Jetzt ausführen')}</button>
            )}
          </li>
        ))}
      </ul>
    )}
  </>;
}

/** Self-loading card: one patient's steps, or with `open` everything that is
 * still waiting or gave up. */
export function FollowUpSteps({ ehrId, open }: { ehrId?: string; open?: boolean }) {
  const [steps, setSteps] = useState<FollowUpStep[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    const query = new URLSearchParams({ ...(ehrId ? { ehrId } : {}), ...(open ? { open: 'true' } : {}) });
    technicalRequest<{ steps: FollowUpStep[] }>(`/post-commit-steps?${query}`)
      .then((result) => { setSteps(result.steps); setError(''); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : t('Folgeschritte konnten nicht geladen werden.')));
  }, [ehrId, open]);
  useEffect(load, [load]);
  return (
    <div className="card" style={{ marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '.6rem 1rem', marginBottom: '.6rem' }}>
        <h3 style={{ margin: 0 }}>{t('Folgeschritte nach dem Speichern')}</h3>
        <button type="button" className="btn btn-secondary" style={{ marginLeft: 'auto' }} onClick={load}><RefreshCw size={14} /> {t('Aktualisieren')}</button>
      </div>
      <p style={{ color: 'var(--text-muted)', margin: '0 0 .8rem', fontSize: '.88rem' }}>
        {t('Diese Dokumente sind bereits gespeichert. Wiederholt wird nur der Folgeschritt, z. B. die Ablage im Ordner.')}
      </p>
      {error ? <p role="alert" style={{ color: 'var(--danger-hover)', margin: 0 }}>{error}</p>
        : steps ? <FollowUpStepList steps={steps} empty={open ? t('Es ist nichts offen.') : t('Für diesen Patienten gibt es keine Folgeschritte.')} onChanged={load} />
          : <p style={{ margin: 0, color: 'var(--text-muted)' }}>{t('Lädt…')}</p>}
    </div>
  );
}
