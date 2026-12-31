import { t } from 'core';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { FollowUpStepList, formatTimestamp, technicalRequest, type FollowUpStep } from './FollowUpSteps';

/** Administrators' view behind a composed form: versions and documents of the
 * sections, AQL of the widgets, save attempts and follow-up steps. Loads
 * nothing before it is opened. */
interface Section {
  blockId: string; formSessionId: string; formName?: string; formVersion?: string; mode: string; status: string; revision: number; changeType: string | null;
  providerReference: string | null; baseVersionUid: string | null; draftReference: string | null; sourceReference: string | null;
}
interface Operation { id: string; formSessionId: string; type: string; status: string; baseVersionUid?: string; resultVersionUid?: string; errorCode?: string; errorMessage?: string }
interface Transaction { id: string; status: string; contributionUid?: string; instanceVersionUid?: string; atomic?: boolean; operations: Operation[]; skipped?: unknown[]; errorCode?: string; errorMessage?: string; createdAt: string }
interface Details {
  session: { id: string; ehrId?: string; revision: number; status: string };
  sections: Section[];
  queries: Array<{ blockId: string; widgetName: string; name: string; query: string; parameters: Record<string, unknown> }>;
  transactions: Transaction[];
  steps: FollowUpStep[];
}
interface Documents { stored?: { versionUid: string; document?: unknown; error?: string }; draft?: { document?: unknown; error?: string } }

const muted = { color: 'var(--text-muted)' } as const;

function Code({ label, text, wrap }: { label: string; text: string; wrap?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', marginBottom: '.3rem' }}>
        <strong style={{ fontSize: '.8rem', ...muted }}>{label}</strong>
        <button type="button" className="btn btn-secondary" style={{ marginLeft: 'auto', fontSize: '.75rem', padding: '.2rem .5rem' }}
          onClick={() => void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined)}>
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? t('Kopiert') : t('Kopieren')}
        </button>
      </div>
      <pre tabIndex={0} aria-label={label} style={{ margin: 0, padding: '.75rem', background: '#0f172a', color: '#e2e8f0', borderRadius: 6, fontSize: '.76rem', overflow: 'auto', maxHeight: 360, ...(wrap ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } : {}) }}>{text}</pre>
    </div>
  );
}

function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(5rem, 7rem) minmax(0, 1fr)', flex: '1 1 260px', minWidth: 0, gap: '.2rem 1rem', margin: 0, fontSize: '.82rem' }}>
      {items.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([name, value]) => (
        <div key={name} style={{ display: 'contents' }}><dt style={muted}>{name}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{value}</dd></div>
      ))}
    </dl>
  );
}

function SectionDetails({ sessionId, section, name }: { sessionId: string; section: Section; name: string }) {
  const [documents, setDocuments] = useState<Documents | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | string>('idle');
  async function load() {
    setState('loading');
    try {
      setDocuments(await technicalRequest<Documents>(`/composition-sessions/${encodeURIComponent(sessionId)}/sections/${encodeURIComponent(section.formSessionId)}/document`));
      setState('idle');
    } catch (reason) { setState(reason instanceof Error ? reason.message : t('Das Dokument konnte nicht geladen werden.')); }
  }
  const view = (label: string, part: { document?: unknown; error?: string }) => part.document
    ? <Code label={label} text={JSON.stringify(part.document, null, 2)} />
    : <p style={{ margin: 0, fontSize: '.85rem' }}><strong>{label}:</strong> <span style={{ color: 'var(--danger-hover)' }}>{part.error}</span></p>;
  return (
    <li style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.75rem', display: 'grid', gap: '.6rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem' }}>
        <strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{name}</strong>
        <button type="button" className="btn btn-secondary" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: '.8rem', padding: '.35rem .7rem' }} disabled={state === 'loading'} onClick={() => void load()}>
          {state === 'loading' ? t('Lädt…') : documents ? t('JSON neu laden') : t('JSON anzeigen')}
        </button>
      </div>
      <Facts items={[
        [t('Formular'), section.formName && `${section.formName} · ${section.formVersion}`],
        [t('Zustand'), `${section.mode} · ${section.status} · Revision ${section.revision}`],
        [t('Gespeichert als'), section.providerReference], [t('Schreibt auf'), section.baseVersionUid], [t('Entwurf'), section.draftReference],
        [t('Übernommen aus'), section.sourceReference], [t('Art der Änderung'), section.changeType], [t('Sitzung'), section.formSessionId],
      ]} />
      {state !== 'idle' && state !== 'loading' && <p role="alert" style={{ margin: 0, color: 'var(--danger-hover)' }}>{state}</p>}
      {documents && (documents.stored || documents.draft ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '.75rem' }}>
          {documents.stored && view(t('In EHRbase gespeichert'), documents.stored)}
          {documents.draft && view(t('Würde gespeichert (letzter gesicherter Entwurf)'), documents.draft)}
        </div>
      ) : <p style={{ margin: 0, ...muted }}>{t('Zu diesem Formularteil gibt es noch kein Dokument.')}</p>)}
    </li>
  );
}

const heading = (text: string) => <h4 style={{ margin: '0 0 .5rem', fontSize: '.95rem' }}>{text}</h4>;
const list = { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '.6rem' } as const;

export function TechnicalDetails({ sessionId, encounterId, refreshKey, sectionName }: {
  sessionId: string; encounterId?: string;
  /** Reloads an opened panel when it changes. */
  refreshKey?: string | number;
  sectionName: (formSessionId: string) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const load = useCallback(() => {
    const call = ++latest.current;
    technicalRequest<Details>(`/composition-sessions/${encodeURIComponent(sessionId)}${encounterId ? `?encounterId=${encodeURIComponent(encounterId)}` : ''}`)
      .then((result) => { if (call === latest.current) { setDetails(result); setError(''); } })
      .catch((reason) => { if (call === latest.current) setError(reason instanceof Error ? reason.message : t('Technische Details konnten nicht geladen werden.')); });
  }, [sessionId, encounterId]);
  useEffect(() => { if (open) load(); }, [open, load, refreshKey]);
  const name = (id: string) => sectionName(id) ?? details?.sections.find((section) => section.formSessionId === id)?.formName ?? id;

  return (
    <details className="card" style={{ marginTop: '1.5rem' }} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('Technische Details')}</summary>
      {open && (
        <div style={{ marginTop: '1rem', display: 'grid', gap: '1.4rem' }}>
          {error && <p role="alert" style={{ margin: 0, color: 'var(--danger-hover)' }}>{error}</p>}
          {!details && !error && <p style={{ margin: 0, ...muted }}>{t('Lädt…')}</p>}
          {details && <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-start' }}>
              <Facts items={[[t('Vorgang'), details.session.id], ['EHR', details.session.ehrId], [t('Zustand'), `${details.session.status} · Revision ${details.session.revision}`]]} />
              <button type="button" className="btn btn-secondary" style={{ marginLeft: 'auto', flexShrink: 0 }} onClick={load}><RefreshCw size={14} /> {t('Aktualisieren')}</button>
            </div>
            <section>
              {heading(t('Formularteile'))}
              {details.sections.length ? <ul style={list}>{details.sections.map((section) => (
                <SectionDetails key={`${section.formSessionId}:${section.revision}`} sessionId={details.session.id} section={section} name={name(section.formSessionId)} />
              ))}</ul> : <p style={{ margin: 0, ...muted }}>{t('Noch keiner geöffnet.')}</p>}
            </section>
            {details.queries.length > 0 && <section>
              {heading(t('Abfragen der Widgets'))}
              <ul style={list}>{details.queries.map((query) => (
                <li key={query.blockId} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.75rem', display: 'grid', gap: '.6rem' }}>
                  <strong>{query.widgetName}</strong>
                  <Facts items={[[t('Name in EHRbase'), query.name]]} />
                  <Code label="AQL" text={query.query} wrap />
                  <Code label={t('Parameter')} text={JSON.stringify(query.parameters, null, 2)} />
                </li>
              ))}</ul>
            </section>}
            <section>
              {heading(t('Speichervorgänge'))}
              {details.transactions.length ? <ul style={list}>{details.transactions.map((transaction) => (
                <li key={transaction.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.75rem', display: 'grid', gap: '.5rem' }}>
                  <Facts items={[
                    [t('Zeitpunkt'), formatTimestamp(transaction.createdAt)],
                    [t('Ergebnis'), `${transaction.status}${transaction.atomic === undefined ? '' : transaction.atomic ? t(' · gemeinsam') : t(' · einzeln')}`],
                    ['CONTRIBUTION', transaction.contributionUid],
                    [t('Fehler'), transaction.errorMessage && <span style={{ color: 'var(--danger-hover)' }}>{[transaction.errorCode, transaction.errorMessage].filter(Boolean).join(': ')}</span>],
                    [t('Ausgelassen'), transaction.skipped?.length || undefined],
                    ...transaction.operations.map((operation): [string, ReactNode] => [name(operation.formSessionId), <span key={operation.id}>
                      {operation.type} · {operation.status}{operation.baseVersionUid ? t(' · auf {baseVersionUid}', { baseVersionUid: operation.baseVersionUid }) : ''}{operation.resultVersionUid ? ` → ${operation.resultVersionUid}` : ''}
                      {operation.errorMessage && operation.errorMessage !== transaction.errorMessage && <span style={{ color: 'var(--danger-hover)' }}> · {operation.errorMessage}</span>}
                    </span>]),
                    [t('Ausgefülltes Formular'), transaction.instanceVersionUid && `→ ${transaction.instanceVersionUid}`],
                  ]} />
                </li>
              ))}</ul> : <p style={{ margin: 0, ...muted }}>{t('Noch nichts gespeichert.')}</p>}
            </section>
            <section>
              {heading(t('Folgeschritte'))}
              <FollowUpStepList steps={details.steps} empty={t('Keine. Folgeschritte entstehen z. B., wenn ein Formular eine Ordnerablage hat.')} onChanged={load} />
            </section>
          </>}
        </div>
      )}
    </details>
  );
}
