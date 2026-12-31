import { currentLocale, parseTerminologyFile, type TerminologyFile, t } from 'core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import '../pages/studio.css';

interface TerminologyReference {
  key: string; providerId: string; label: string; namespace?: string; bindingId?: string; requiredVersion?: string;
  state: 'available' | 'missing' | 'unknown'; version?: string; canImport: boolean; usedBy: string[];
}

const STATE = {
  available: ['is-live', t('Vorhanden')],
  missing: ['is-draft', t('Fehlt noch')],
  unknown: ['is-muted', t('Nicht prüfbar')],
} as const;

/** BfArM and Excel still write tables in the old Windows encoding. */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

function UploadForm({ reference, onDone, onClose }: { reference: TerminologyReference; onDone: (message: string) => void; onClose: () => void }) {
  const [file, setFile] = useState<TerminologyFile>();
  const [version, setVersion] = useState(reference.requiredVersion || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const choose = async (selected?: File) => {
    setFile(undefined); setError('');
    if (!selected) return;
    try {
      const parsed = parseTerminologyFile(await readText(selected));
      setFile(parsed);
      if (!reference.requiredVersion) setVersion(parsed.version || selected.name.match(/20\d{2}/)?.[0] || '');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`${API_BASE_URL}/terminology/import?provider=${encodeURIComponent(reference.providerId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ namespace: reference.namespace, bindingId: reference.bindingId, label: reference.label, version: version.trim(), concepts: file.concepts }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || t('Hochladen fehlgeschlagen ({status})', { status: response.status }));
      onDone(t('{label} {version} ist mit {count} Codes hochgeladen und kann sofort gesucht werden.', { label: reference.label, version: version.trim(), count: file.concepts.length.toLocaleString(currentLocale()) }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };

  return (
    <div className="studio-panel-body" style={{ display: 'grid', gap: '.6rem', borderTop: '1px solid var(--border)' }}>
      <label>{t('Datei mit den Codes')}<br />
        <input type="file" accept=".json,.csv,.txt,.tsv" disabled={busy} onChange={(event) => void choose(event.target.files?.[0])} />
      </label>
      <small className="studio-muted">{t('FHIR-CodeSystem als JSON, Tabelle mit den Spalten „code“ und „text“ oder die Codetabelle des BfArM (…_kodes.txt). ZIP-Dateien bitte vorher entpacken.')}</small>
      {file && <>
        <div>
          <strong>{file.concepts.length.toLocaleString(currentLocale())} {t('Codes erkannt.')}</strong> {t('Zum Beispiel:')}
          <ul style={{ margin: '.3rem 0 0', paddingLeft: '1.1rem' }}>{file.concepts.slice(0, 3).map((concept) => <li key={concept.code}><code>{concept.code}</code> {concept.display}</li>)}</ul>
        </div>
        {file.namespace && file.namespace !== reference.namespace && <small className="studio-muted">
          {t('Die Datei nennt sich')} <code>{file.namespace}</code>{t('. Hochgeladen wird sie als')} <code>{reference.namespace}</code>{t(', weil die Formulare diese Adresse verwenden.')}
        </small>}
        <label>Version<br />
          <input className="form-input" value={version} disabled={busy || Boolean(reference.requiredVersion)} placeholder="z. B. 2026" onChange={(event) => setVersion(event.target.value)} style={{ maxWidth: '12rem' }} />
        </label>
      </>}
      {error && <div role="alert" className="studio-error">{error}</div>}
      <div style={{ display: 'flex', gap: '.5rem' }}>
        <button type="button" className="btn" disabled={!file || !version.trim() || busy} onClick={() => void upload()}>{busy ? t('Wird hochgeladen …') : t('Hochladen')}</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{t('Abbrechen')}</button>
      </div>
    </div>
  );
}

/** Terminologies forms refer to without bringing them along, e.g. ICD-10-GM from a package. */
export function ExternalTerminologies({ canUpload }: { canUpload: boolean }) {
  const [references, setReferences] = useState<TerminologyReference[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState('');
  const mounted = useRef(true);
  const load = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/terminology/references`);
      if (!response.ok) throw new Error();
      const list = await response.json();
      if (mounted.current) { setReferences(list); setError(''); }
    } catch { if (mounted.current) setError(t('Externe Terminologien konnten nicht geladen werden.')); }
  }, []);
  useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false; }; }, [load]);

  if (error) return <div role="alert" className="studio-error" style={{ marginBottom: '1rem' }}>{error}</div>;
  if (!references?.length) return null;
  return (
    <section className="studio-panel" aria-label={t('Externe Terminologien')} style={{ marginBottom: '1.25rem' }}>
      <div className="studio-panel-head"><div><h2>{t('Externe Terminologien')}</h2><small>{t('Von Formularen verwendet, aber nicht in Paketen enthalten. Der Inhalt lässt sich jederzeit nachreichen.')}</small></div></div>
      {notice && <div role="status" className="studio-panel-body" style={{ color: '#10774c' }}>{notice}</div>}
      {references.map((reference) => {
        const [status, label] = STATE[reference.state];
        return (
          <div key={reference.key}>
            <div className="bundle-row" style={{ borderTop: '1px solid var(--border)', alignItems: 'center' }}>
              <div className="bundle-row-main">
                <div className="bundle-row-name">{reference.label} {(reference.requiredVersion || reference.version) && <span className="bundle-version">{reference.requiredVersion || reference.version}</span>}</div>
                <div className="bundle-row-message">{t('Verwendet in:')} {reference.usedBy.join(', ')}</div>
              </div>
              <span className={`studio-status ${status}`}>{label}</span>
              {canUpload && reference.canImport && reference.state !== 'unknown' && !(reference.requiredVersion && reference.state === 'available') && open !== reference.key && (
                <button type="button" className="btn btn-secondary" onClick={() => { setOpen(reference.key); setNotice(''); }}>
                  <Upload size={15} /> {reference.state === 'available' ? t('Neue Version') : t('Hochladen')}
                </button>
              )}
            </div>
            {open === reference.key && <UploadForm reference={reference} onClose={() => setOpen('')} onDone={(message) => { setOpen(''); setNotice(message); void load(); }} />}
          </div>
        );
      })}
    </section>
  );
}
