import { currentLocale, t } from 'core';
import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import '../pages/studio.css';

interface Source {
  id: string; label: string; description?: string;
  terms: { label: string; url: string };
  manual: { url: string; hint: string };
  /** No download without sign-in at the publisher; the file is uploaded. */
  uploadOnly?: boolean;
}
interface Provider { id: string; displayName: string }
interface Version { version: string; label: string; detail?: string; stored: boolean }

const API = `${API_BASE_URL}/terminology/sources`;
const external = { target: '_blank', rel: 'noreferrer' } as const;

async function answer<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || t('Anfrage fehlgeschlagen ({status})', { status: response.status }));
  return body as T;
}

function SourceRow({ source, provider, canImport, onImported }: { source: Source; provider?: Provider; canImport: boolean; onImported: () => void }) {
  const [versions, setVersions] = useState<Version[]>();
  const [version, setVersion] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState<'' | 'versions' | 'import'>('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ text: string; notes: string[] }>();
  const query = `?provider=${encodeURIComponent(provider?.id || '')}`;
  const selected = versions?.find((entry) => entry.version === version);

  const loadVersions = async () => {
    setBusy('versions'); setError('');
    try {
      const list = await answer<Version[]>(await fetch(`${API}/${encodeURIComponent(source.id)}/versions${query}`));
      setVersions(list);
      setVersion(list[0]?.version || '');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(''); }
  };
  const run = async (init: RequestInit) => {
    setBusy('import'); setError(''); setResult(undefined);
    try {
      const done = await answer<{ version: string; conceptCount: number; notes: string[] }>(await fetch(`${API}/${encodeURIComponent(source.id)}/import${query}`, { method: 'POST', ...init }));
      setResult({ text: t('{label} {version} ist mit {conceptCount} Codes eingespielt und kann sofort gesucht werden.', { label: source.label, version: done.version, conceptCount: done.conceptCount.toLocaleString(currentLocale()) }), notes: done.notes });
      setOpen(false); setFile(undefined); setAccepted(false); setVersions(undefined);
      onImported();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(''); }
  };

  return (
    <div>
      <div className="bundle-row" style={{ borderTop: '1px solid var(--border)', alignItems: 'center' }}>
        <div className="bundle-row-main">
          <div className="bundle-row-name">{source.label}</div>
          {source.description && <div className="bundle-row-message">{source.description}</div>}
          {!provider && <div className="bundle-row-message">{t('Zum Einspielen fehlt ein Terminologieserver. Bitte unter „Plugins“ das Terminologie-Plugin einschalten.')}</div>}
        </div>
        {canImport && provider && !open && (
          <button type="button" className="btn btn-secondary" onClick={() => { setOpen(true); setResult(undefined); if (!source.uploadOnly) void loadVersions(); }}><Download size={15} /> {t('Einspielen')}</button>
        )}
      </div>
      {result && <div role="status" className="studio-panel-body" style={{ color: '#10774c' }}>{result.text}{result.notes.map((note) => <div key={note} className="studio-muted">{t('Hinweis:')} {note}</div>)}</div>}
      {open && provider && (
        <div className="studio-panel-body" style={{ display: 'grid', gap: '.75rem', borderTop: '1px solid var(--border)' }}>
          {source.uploadOnly ? <>
            <small className="studio-muted">{t('Gebraucht wird „')}{source.manual.hint}{t('“ von der')} <a href={source.manual.url} {...external}>{t('Downloadseite')}</a>{t('. Dort ist eine kostenlose Anmeldung nötig, und die')} <a href={source.terms.url} {...external}>{source.terms.label}</a> {t('wird beim Herunterladen angenommen. Die ZIP-Datei muss nicht entpackt werden.')}</small>
            <input type="file" aria-label={t('Katalogdatei')} accept=".zip" disabled={Boolean(busy)} onChange={(event) => setFile(event.target.files?.[0])} />
            {error && <div role="alert" className="studio-error">{error}</div>}
            <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn" disabled={!file || Boolean(busy)} onClick={() => void run({ headers: { 'Content-Type': 'application/octet-stream' }, body: file })}>{busy === 'import' ? t('Wird eingespielt …') : t('Datei einspielen')}</button>
              <button type="button" className="btn btn-secondary" disabled={busy === 'import'} onClick={() => { setOpen(false); setError(''); setFile(undefined); }}>{t('Abbrechen')}</button>
            </div>
          </> : <>
            {busy === 'versions' && <div className="studio-muted">{t('Verfügbare Versionen werden abgefragt …')}</div>}
            {versions && <>
              <label>Version<br />
                <select className="form-input" value={version} disabled={Boolean(busy)} onChange={(event) => setVersion(event.target.value)} style={{ maxWidth: '22rem' }}>
                  {versions.map((entry) => <option key={entry.version} value={entry.version}>{entry.label}{entry.stored ? t(' – schon vorhanden') : entry.detail ? ` (${entry.detail})` : ''}</option>)}
                </select>
              </label>
              <label style={{ display: 'flex', gap: '.5rem', alignItems: 'baseline' }}>
                <input type="checkbox" checked={accepted} disabled={Boolean(busy)} onChange={(event) => setAccepted(event.target.checked)} />
                <span>{t('Ich habe die')} <a href={source.terms.url} {...external}>{source.terms.label}</a> {t('gelesen und stimme ihnen zu.')}</span>
              </label>
            </>}
            {error && <div role="alert" className="studio-error">{error}</div>}
            <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
              {versions
                ? <button type="button" className="btn" disabled={!selected || selected.stored || !accepted || Boolean(busy)} onClick={() => void run({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, acceptTerms: true }) })}>{busy === 'import' && !file ? t('Wird geladen und eingespielt …') : t('Herunterladen und einspielen')}</button>
                : busy !== 'versions' && <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void loadVersions()}>{t('Erneut abfragen')}</button>}
              <button type="button" className="btn btn-secondary" disabled={busy === 'import'} onClick={() => { setOpen(false); setError(''); setFile(undefined); }}>{t('Abbrechen')}</button>
            </div>
            <details>
              <summary>{t('Datei selbst herunterladen und hier auswählen')}</summary>
              <div style={{ display: 'grid', gap: '.5rem', marginTop: '.5rem' }}>
                <small className="studio-muted">{t('Gebraucht wird „')}{source.manual.hint}{t('“ von der')} <a href={source.manual.url} {...external}>{t('Downloadseite')}</a>{t('. Die ZIP-Datei muss nicht entpackt werden.')}</small>
                <input type="file" aria-label={t('Katalogdatei')} accept=".zip,.xml" disabled={Boolean(busy)} onChange={(event) => setFile(event.target.files?.[0])} />
                <div><button type="button" className="btn btn-secondary" disabled={!file || Boolean(busy)} onClick={() => void run({ headers: { 'Content-Type': 'application/octet-stream' }, body: file })}>{busy === 'import' && file ? t('Wird eingespielt …') : t('Datei einspielen')}</button></div>
              </div>
            </details>
          </>}
        </div>
      )}
    </div>
  );
}

/** Published catalogues that plugins can fetch, e.g. ICD-10-GM. Shows nothing without such a plugin. */
export function TerminologySources({ canImport, onImported }: { canImport: boolean; onImported: () => void }) {
  const [data, setData] = useState<{ sources: Source[]; providers: Provider[] }>();
  const load = useCallback(async (isCurrent: () => boolean) => {
    // Older servers do not know this address; the page works without it.
    const body = await fetch(API).then((response) => (response.ok ? response.json() : undefined)).catch(() => undefined);
    if (isCurrent() && Array.isArray(body?.sources)) setData(body);
  }, []);
  useEffect(() => { let current = true; void load(() => current); return () => { current = false; }; }, [load]);

  if (!data?.sources.length) return null;
  return (
    <section className="studio-panel" aria-label={t('Kataloge')} style={{ marginBottom: '1.25rem' }}>
      <div className="studio-panel-head"><div><h2>{t('Kataloge')}</h2><small>{t('Amtliche Terminologien direkt beim Herausgeber holen')}{data.providers[0] ? t(' und in „{displayName}“ einspielen', { displayName: data.providers[0].displayName }) : ''}.</small></div></div>
      {data.sources.map((source) => <SourceRow key={source.id} source={source} provider={data.providers[0]} canImport={canImport} onImported={onImported} />)}
    </section>
  );
}
