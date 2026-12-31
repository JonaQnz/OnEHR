import { currentLanguage, currentLocale, fieldsInLanguage, t } from 'core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CloudDownload, FileStack, LayoutPanelTop, Layers, RefreshCw, Search, UploadCloud } from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import './studio.css';

type LocalTemplate = { id: string; template_id: string; version: string; alias: string; createdAt: string; parsed_registry_json?: { fields?: unknown[] } | unknown[] };
type RemoteTemplate = { template_id: string; concept?: string; archetype_id?: string; created_timestamp?: string };
type Field = { fieldName: string; label: string; rmType: string; openehrPath?: string; required?: boolean; requiredWithin?: string; parentName?: string; maxOccurrences?: number };
type FormRow = { id: string; parent_id?: string | null; name: string; version: string; status: string; canonical_json?: { sourceTemplates?: Array<{ id?: string }>; extensions?: Record<string, unknown> } };
type Tab = 'local' | 'remote';
type Selection = { kind: Tab; templateId: string } | null;

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, { ...options, credentials: 'include', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || t('Anfrage fehlgeschlagen ({status})', { status: response.status }));
  return body as T;
}
const fieldCount = (template: LocalTemplate) => {
  const registry = template.parsed_registry_json;
  return Array.isArray(registry) ? registry.length : Array.isArray(registry?.fields) ? registry.fields.length : 0;
};
/** All paths of a template share the same long prefix - the tail is what tells fields apart. */
const pathTail = (path?: string) => {
  const parts = (path || '').split('/').filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path || '';
};
const dateText = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(currentLocale()) : '–');
const statusClass = (status: string) => (status === 'published' ? 'is-live' : status === 'draft' ? 'is-draft' : 'is-muted');
const statusText: Record<string, string> = { published: 'Live', draft: t('Entwurf'), archived: t('Archiviert'), active: t('Aktiv') };

export default function Templates() {
  useDocumentTitle(t('openEHR-Templates'));
  const [searchParams] = useSearchParams();
  const [local, setLocal] = useState<LocalTemplate[]>([]);
  const [remote, setRemote] = useState<RemoteTemplate[] | null>(null);
  const [remoteError, setRemoteError] = useState('');
  const [forms, setForms] = useState<FormRow[]>([]);
  const [tab, setTab] = useState<Tab>('local');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<Selection>(null);
  const [fields, setFields] = useState<Field[] | null>(null);
  const [fieldQuery, setFieldQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const loadLocal = async () => {
    const list = await request<LocalTemplate[]>('/templates');
    setLocal(list);
    return list;
  };
  const loadRemote = async () => {
    try { setRemote(await request<RemoteTemplate[]>('/templates/remote')); setRemoteError(''); } catch (reason) { setRemote([]); setRemoteError(reason instanceof Error ? reason.message : t('EHRbase nicht erreichbar.')); }
  };
  useEffect(() => {
    void (async () => {
      try {
        const [list] = await Promise.all([loadLocal(), loadRemote(), request<FormRow[]>('/forms').then((rows) => setForms(Array.isArray(rows) ? rows : [])).catch(() => setForms([]))]);
        const requested = searchParams.get('id');
        const first = (requested && list.find((template) => template.template_id === requested)) || list[0];
        if (first) setSelection({ kind: 'local', templateId: first.template_id });
      } catch (reason) { setError(reason instanceof Error ? reason.message : t('Templates konnten nicht geladen werden.')); }
    })();
  // Initial load only; ?id= picks the first selection.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedLocal = selection ? local.find((template) => template.template_id === selection.templateId) : undefined;
  const selectedRemote = selection ? remote?.find((template) => template.template_id === selection.templateId) : undefined;

  useEffect(() => {
    setFields(null); setFieldQuery('');
    if (!selectedLocal) return;
    let cancelled = false;
    request<Field[]>(`/templates/${encodeURIComponent(selectedLocal.id)}/fields`).then((list) => { if (!cancelled) setFields(fieldsInLanguage(list, currentLanguage())); }).catch(() => { if (!cancelled) setFields([]); });
    return () => { cancelled = true; };
  }, [selectedLocal?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Forms (newest version per line, deleted ones left out) that were built on a template. */
  const usage = useMemo(() => {
    const latest = new Map<string, FormRow>();
    for (const form of forms) {
      if (form.status === 'deleted') continue;
      const line = form.parent_id || form.id;
      const current = latest.get(line);
      if (!current || form.status === 'published' || (current.status !== 'published' && form.version > current.version)) latest.set(line, form);
    }
    const byTemplate = new Map<string, FormRow[]>();
    for (const form of latest.values()) {
      for (const source of form.canonical_json?.sourceTemplates || []) if (source.id) byTemplate.set(source.id, [...(byTemplate.get(source.id) || []), form]);
    }
    return byTemplate;
  }, [forms]);

  const needle = query.trim().toLowerCase();
  const localIds = new Set(local.map((template) => template.template_id));
  const localList = local.filter((template) => !needle || `${template.template_id} ${template.alias}`.toLowerCase().includes(needle)).sort((a, b) => a.template_id.localeCompare(b.template_id));
  const remoteList = (remote || []).filter((template) => !needle || `${template.template_id} ${template.concept || ''} ${template.archetype_id || ''}`.toLowerCase().includes(needle)).sort((a, b) => a.template_id.localeCompare(b.template_id));

  const importRemote = async (templateId: string) => {
    setBusy(templateId); setError(''); setNotice('');
    try {
      await request(`/templates/remote/${encodeURIComponent(templateId)}/import`, { method: 'POST' });
      await loadLocal();
      setSelection({ kind: 'local', templateId }); setTab('local');
      setNotice(t('{templateId} von EHRbase {value}.', { templateId, value: localIds.has(templateId) ? t('aktualisiert') : t('importiert') }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Import fehlgeschlagen.')); } finally { setBusy(''); }
  };
  const importFile = async (file: File) => {
    setBusy('file'); setError(''); setNotice('');
    try {
      const webTemplate = JSON.parse(await file.text());
      const result = await request<{ template: LocalTemplate }>('/templates/import', { method: 'POST', body: JSON.stringify(webTemplate) });
      await loadLocal();
      setSelection({ kind: 'local', templateId: result.template.template_id }); setTab('local');
      setNotice(t('{template_id} aus {name} importiert.', { template_id: result.template.template_id, name: file.name }));
    } catch (reason) { setError(reason instanceof SyntaxError ? t('Die Datei ist kein gültiges JSON.') : reason instanceof Error ? reason.message : t('Import fehlgeschlagen.')); } finally { setBusy(''); if (fileInput.current) fileInput.current.value = ''; }
  };

  const groupedFields = useMemo(() => {
    const term = fieldQuery.trim().toLowerCase();
    const groups = new Map<string, Field[]>();
    for (const field of fields || []) {
      if (term && !`${field.label} ${field.rmType} ${field.openehrPath || ''}`.toLowerCase().includes(term)) continue;
      const group = field.parentName || t('Weitere');
      groups.set(group, [...(groups.get(group) || []), field]);
    }
    return [...groups.entries()];
  }, [fields, fieldQuery]);

  const usedBy = selection ? usage.get(selection.templateId) || [] : [];

  return <div className="studio-page">
    <div className="studio-head">
      <div><h1>{t('openEHR-Templates')}</h1><p>{t('WebTemplates von EHRbase importieren, aktualisieren und ihre Felder ansehen.')}</p></div>
      <div className="studio-actions">
        <input ref={fileInput} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); }} />
        <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => fileInput.current?.click()}><UploadCloud size={15} /> {t('WebTemplate-JSON importieren')}</button>
        <button className="btn" onClick={() => { setTab('remote'); if (!remote?.length) void loadRemote(); }}><CloudDownload size={15} /> {t('Von EHRbase importieren')}</button>
      </div>
    </div>

    {error && <div className="studio-error" role="alert">{error}</div>}
    {notice && <div className="studio-error" role="status" style={{ background: 'var(--success-light)', color: '#065f46' }}>{notice}</div>}

    <div className="tpl-layout">
      <section className="studio-panel">
        <div className="tpl-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'local'} className={`tpl-tab${tab === 'local' ? ' is-active' : ''}`} onClick={() => setTab('local')}>{t('Importiert')}<span>{local.length}</span></button>
          <button role="tab" aria-selected={tab === 'remote'} className={`tpl-tab${tab === 'remote' ? ' is-active' : ''}`} onClick={() => setTab('remote')}>{t('Auf EHRbase')}<span>{remote ? remote.length : '…'}</span></button>
        </div>
        <div style={{ padding: '.7rem .75rem .2rem' }}><label className="studio-search"><Search size={14} /><input aria-label={t('Templates durchsuchen')} placeholder={t('Template suchen …')} value={query} onChange={(event) => setQuery(event.target.value)} /></label></div>
        <div className="tpl-list">
          {tab === 'local' && (localList.length ? localList.map((template) => {
            const count = (usage.get(template.template_id) || []).length;
            return <button key={template.id} className={`tpl-item${selection?.templateId === template.template_id ? ' is-active' : ''}`} onClick={() => setSelection({ kind: 'local', templateId: template.template_id })}>
              <span className="tpl-item-icon"><FileStack size={16} /></span>
              <span className="tpl-item-text"><strong>{template.template_id}</strong><small>v{template.version} · {t('{count} Felder', { count: fieldCount(template) })} · {count ? (count === 1 ? t('in 1 Formular') : t('in {count} Formularen', { count })) : t('nicht verwendet')}</small></span>
            </button>;
          }) : <div className="studio-empty">{needle ? t('Kein Treffer.') : t('Noch keine Templates importiert.')}</div>)}
          {tab === 'remote' && (remote === null ? <div className="studio-empty">{t('Lädt …')}</div> : remoteError ? <div className="studio-error" style={{ margin: '.5rem' }}>{remoteError}</div> : remoteList.length ? remoteList.map((template) => {
            const imported = localIds.has(template.template_id);
            return <div key={template.template_id} className={`tpl-item${selection?.templateId === template.template_id ? ' is-active' : ''}`} role="button" tabIndex={0} onClick={() => setSelection({ kind: imported ? 'local' : 'remote', templateId: template.template_id })} onKeyDown={(event) => { if (event.key === 'Enter') setSelection({ kind: imported ? 'local' : 'remote', templateId: template.template_id }); }}>
              <span className="tpl-item-icon"><FileStack size={16} /></span>
              <span className="tpl-item-text"><strong>{template.template_id}</strong><small>{template.archetype_id || '–'} · {dateText(template.created_timestamp)}</small></span>
              {imported ? <span className="studio-status is-live">{t('importiert')}</span> : <button className="btn btn-secondary" disabled={busy === template.template_id} onClick={(event) => { event.stopPropagation(); void importRemote(template.template_id); }}>{busy === template.template_id ? '…' : t('Importieren')}</button>}
            </div>;
          }) : <div className="studio-empty">{t('Kein Treffer.')}</div>)}
        </div>
      </section>

      <section className="studio-panel studio-panel-body">
        {!selection ? <div className="studio-empty"><FileStack size={36} /><div>{t('Template links auswählen.')}</div></div> : <>
          <div className="tpl-detail-head">
            <div><h2>{selection.templateId}</h2><div className="studio-muted" style={{ fontSize: '.8rem', marginTop: '.2rem' }}>{selectedRemote?.archetype_id || selectedLocal?.alias}</div></div>
            <div className="studio-actions">
              {selectedLocal
                ? selectedRemote && <button className="btn btn-secondary" disabled={busy === selection.templateId} onClick={() => void importRemote(selection.templateId)}><RefreshCw size={14} /> {busy === selection.templateId ? t('Aktualisiert …') : t('Von EHRbase aktualisieren')}</button>
                : <button className="btn" disabled={busy === selection.templateId} onClick={() => void importRemote(selection.templateId)}><CloudDownload size={14} /> {busy === selection.templateId ? t('Importiert …') : t('Importieren')}</button>}
            </div>
          </div>
          <dl className="tpl-meta">
            <div><dt>Version</dt><dd>{selectedLocal ? `v${selectedLocal.version}` : '–'}</dd></div>
            <div><dt>{t('Felder')}</dt><dd>{selectedLocal ? fieldCount(selectedLocal) : '–'}</dd></div>
            <div><dt>{t('Importiert')}</dt><dd>{selectedLocal ? dateText(selectedLocal.createdAt) : t('noch nicht')}</dd></div>
            <div><dt>{t('Auf EHRbase')}</dt><dd>{selectedRemote ? dateText(selectedRemote.created_timestamp) : remote === null ? '…' : t('nicht gefunden')}</dd></div>
          </dl>

          <div className="tpl-section-title"><h3>{t('Verwendet in')}</h3></div>
          {usedBy.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.35rem' }}>{usedBy.map((form) => {
            const composition = Boolean(form.canonical_json?.extensions?.['watehr.composition']);
            return <Link key={form.id} className="studio-chip" to="/forms" title={composition ? t('Formular') : t('Baustein')}>{composition ? <LayoutPanelTop size={12} /> : <Layers size={12} />}{form.name}<small>v{form.version}</small><span className={`studio-status ${statusClass(form.status)}`}>{statusText[form.status] || form.status}</span></Link>;
          })}</div> : <div className="studio-muted" style={{ fontSize: '.82rem' }}>{selectedLocal ? t('Noch in keinem Formular verwendet.') : t('Erst nach dem Import verwendbar.')}</div>}

          {selectedLocal && <>
            <div className="tpl-section-title"><h3>{t('Felder')} {fields ? <span className="studio-muted" style={{ fontWeight: 500 }}>({fields.length})</span> : null}</h3><label className="studio-search"><Search size={14} /><input aria-label={t('Felder durchsuchen')} placeholder={t('Feld, Typ oder Pfad …')} value={fieldQuery} onChange={(event) => setFieldQuery(event.target.value)} /></label></div>
            {fields === null ? <div className="studio-empty">{t('Lädt …')}</div> : groupedFields.length === 0 ? <div className="studio-empty">{fieldQuery ? t('Kein Feld passt.') : t('Keine Felder.')}</div> : <div className="tpl-fields">
              {groupedFields.map(([group, list]) => <div key={group}>
                <div className="tpl-field-group">{group}</div>
                {list.map((field) => <div key={field.fieldName} className="tpl-field" title={field.openehrPath}>
                  <strong>{field.label}{field.required ? <span className="tpl-required" title={t('Pflichtfeld')}>*</span> : field.requiredWithin && <span className="tpl-required" title={t('Pflichtfeld, wenn dieser Teil des Dokuments ausgefüllt wird')}>(*)</span>}</strong>
                  <span className="tpl-rm">{field.rmType}</span>
                  <code>{pathTail(field.openehrPath)}</code>
                </div>)}
              </div>)}
            </div>}
          </>}
        </>}
      </section>
    </div>
  </div>;
}
