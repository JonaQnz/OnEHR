import { useAuth } from '../App';
import { useConfirmation } from '../hooks/useConfirmation';
import { revisionHeaders } from '../designer/formSaveCoordinator';
import { useEffect, useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, Plus, FileEdit, Download, Copy, UploadCloud, FolderOpen, ExternalLink, Archive, RotateCcw, ChevronDown, ChevronRight, Trash2, LayoutPanelTop } from 'lucide-react';
import { currentLocale, collectRuntimeFields, t as translate } from 'core';
import { unboundFields } from 'openehr-engine';
import { CreateFormModal } from '../components/CreateFormModal';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { isFormBundle, type BundlePlan, type BundlePublication } from '../integration/formBundle';
import { BundleImportDialog } from '../components/FormBundleViews';

type LibraryTab = 'forms' | 'sections';

// Widget Segments live on their own page (/widgets) - this page is only about forms.
const TABS: Array<{ id: LibraryTab; label: string }> = [
  { id: 'forms', label: translate('Formulare') },
  { id: 'sections', label: translate('Bausteine') },
];

export default function Dashboard() {
  useDocumentTitle(translate('Formulare'));
  const { permissions } = useAuth();
  const design = permissions.includes('form.design');
  const publish = design && permissions.includes('form.publish');
  const { ask, dialog } = useConfirmation();
  const [message, setMessage] = useState('');
  const statuses: Record<string, string> = { draft: translate('Entwurf'), published: translate('Veröffentlicht'), archived: translate('Archiviert'), deleted: translate('Gelöscht') };
  const [activeTab, setActiveTab] = useState<LibraryTab>('forms');
  const [forms, setForms] = useState<any[]>([]);
  const [loadError, setLoadError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'draft' | 'published' | 'archived'>('all');
  const [sort, setSort] = useState('recent');
  const [viewDeleted, setViewDeleted] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [createModalKind, setCreateModalKind] = useState<'form' | 'composition' | null>(null);
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [remoteTemplates, setRemoteTemplates] = useState<any[]>([]);


  const [bundleImport, setBundleImport] = useState<{ bundle: unknown; plan: BundlePlan } | null>(null);
  const [bundleImporting, setBundleImporting] = useState(false);
  const [bundleImportError, setBundleImportError] = useState('');

  useEffect(() => {
    void fetchForms();
    if (!design) return;
    fetch(`${API_BASE_URL}/templates/remote`)
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) setRemoteTemplates(data);
      })
      .catch(err => console.error(err));
  }, [design]);

  const fetchForms = async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/forms`);
      const data: unknown = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(translate('Formulare konnten nicht geladen werden.'));
      if (!Array.isArray(data)) throw new Error(translate('Die API hat keine Formularliste zurückgegeben.'));
      setForms(data);
      setLoadError('');
    } catch (error) {
      console.error('Failed to load forms:', error);
      setForms([]);
      setLoadError(error instanceof Error ? error.message : translate('Formulare konnten nicht geladen werden.'));
    }
  };

  const handleFormCreated = (form: any) => {
    setCreateModalKind(null);
    const isComposition = Boolean(form.canonical_json?.extensions?.['watehr.composition']);
    navigate(isComposition ? `/compositions/${form.id}/builder` : `/forms/${form.id}/builder`);
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        if (isFormBundle(json)) {
          await startBundleImport(json);
          return;
        }
        const res = await fetch(`${API_BASE_URL}/forms/import/full`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(json)
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          setMessage(translate('Import fehlgeschlagen: {error}', { error: errData.error || errData.message || translate('Unbekannter Fehler') }));
          return;
        }

        const data = await res.json();
        setMessage(translate('Formular importiert.'));
        fetchForms();
        if (data.form) {
          handleFormCreated(data.form);
        }
      } catch (err) {
        setMessage(translate('Die JSON-Datei konnte nicht importiert werden.'));
      }
    };
    reader.readAsText(file);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Komplett-Paket: dry run first, the real import only after confirmation.
  const startBundleImport = async (bundle: unknown) => {
    setBundleImportError('');
    const res = await fetch(`${API_BASE_URL}/forms/import/bundle/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bundle),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(translate('Paket konnte nicht geprüft werden: {error}', { error: data.error || translate('Unbekannter Fehler') }));
      return;
    }
    setBundleImport({ bundle, plan: data as BundlePlan });
  };

  const confirmBundleImport = async (publish: boolean) => {
    if (!bundleImport) return;
    setBundleImporting(true);
    setBundleImportError('');
    try {
      const res = await fetch(`${API_BASE_URL}/forms/import/bundle${publish ? '?publish=true' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bundleImport.bundle),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.plan) setBundleImport({ bundle: bundleImport.bundle, plan: data.plan });
        setBundleImportError(data.error || translate('Import fehlgeschlagen.'));
        return;
      }
      setBundleImport(null);
      await fetchForms();
      const publication = data.publication as BundlePublication | undefined;
      const failed = publication?.failed;
      // Ready to use: nothing left to edit, the list shows it as published.
      if (publication && !failed) return;
      if (failed) return setMessage(translate('Das Paket ist importiert, aber „{name}“ konnte nicht veröffentlicht werden: {message}', { name: failed.name, message: failed.message }));
      const root = data.rootFormId as string | undefined;
      const rootEntry = (data.plan as BundlePlan | undefined)?.entries.at(-1);
      if (root) navigate(rootEntry?.type === 'composition' ? `/compositions/${root}/builder` : `/forms/${root}/builder`);
    } catch {
      setBundleImportError(translate('Import fehlgeschlagen.'));
    } finally {
      setBundleImporting(false);
    }
  };

  const runVersionAction = async (id: string, action: string, isComposition = false) => {
    const row = forms.find(form => form.id === id);
    if (!row) return;
    try {
      const res = await fetch(`${API_BASE_URL}/forms/${id}/${action}`, {
        method: 'POST', headers: revisionHeaders(row.canonical_json?.revision ?? 0),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 412 || data.code === 'FORM_REVISION_CONFLICT') {
        await fetchForms();
        setMessage(translate('Das Formular wurde inzwischen geändert. Bitte prüfe die aktualisierte Liste und wiederhole die Aktion bei Bedarf.'));
      } else if (!res.ok) {
        setMessage(data.error || data.message || translate('Aktion fehlgeschlagen (HTTP {status}).', { status: res.status }));
      } else if (data.form && (action === 'restore' || action === 'create-draft')) {
        navigate(isComposition ? `/compositions/${data.form.id}/builder` : `/forms/${data.form.id}/builder`);
      } else {
        await fetchForms();
        return true;
      }
    } catch {
      setMessage(translate('Der Server ist nicht erreichbar.'));
    }
    return false;
  };

  /** A form is only usable with its building blocks and the forms its widgets open, so drafts among them are published along with it. */
  const handlePublish = async (id: string) => {
    const row = forms.find(form => form.id === id);
    // Without the list the server still refuses to publish an incomplete form and names what is missing.
    const parts: unknown = await fetch(`${API_BASE_URL}/forms/${id}/unpublished-parts`).then(res => (res.ok ? res.json() : [])).catch(() => []);
    const drafts = (Array.isArray(parts) ? parts : []) as Array<{ id: string; name: string }>;
    const names = drafts.map(form => `„${form.name}“`).join(', ');
    const question = !drafts.length ? translate('„{name}“ veröffentlichen?', { name: row?.name })
      : drafts.length === 1 ? translate('„{name}“ verwendet einen Baustein, der noch ein Entwurf ist: {names}. Beide zusammen veröffentlichen?', { name: row?.name, names })
        : translate('„{name}“ verwendet {count} Bausteine, die noch Entwürfe sind: {names}. Alles zusammen veröffentlichen?', { name: row?.name, count: drafts.length, names });
    const published = [...drafts, { id }].map(entry => forms.find(form => form.id === entry.id)?.canonical_json);
    const unbound = [...new Set(published.flatMap(form => (form?.layout ? unboundFields(form) : [])).map(field => `„${field.label}“`))].join(', ');
    const hint = unbound && translate('Ohne Bindung an openEHR: {names}. Diese Angaben stehen nur in onEHR und kommen nicht zurück, wenn onEHR neu aufgesetzt wird.', { names: unbound });
    if (!await ask([question, hint].filter(Boolean).join('\n\n'), translate('Veröffentlichen'))) return;
    setMessage('');
    for (const entry of [...drafts, row]) if (!await runVersionAction(entry.id, 'publish')) return;
    setMessage(translate('„{name}“ ist veröffentlicht und steht unter „Live-Formulare“ bereit.', { name: row?.name }));
  };

  const handleCreateDraft = (id: string, isComposition: boolean) => runVersionAction(id, 'create-draft', isComposition);

  const handleArchive = async (id: string) => {
    if (await ask(translate('Diese Version ist danach nicht mehr aktiv.'), translate('Archivieren'))) return runVersionAction(id, 'archive');
  };

  const handleRestore = async (id: string, isComposition: boolean) => {
    if (await ask(translate('Aus dieser Version einen neuen Entwurf erstellen?'), translate('Wiederherstellen'))) return runVersionAction(id, 'restore', isComposition);
  };

  const handleDelete = async (id: string) => {
    if (await ask(translate('Diese Version in den Papierkorb verschieben?'), translate('Löschen'))) return runVersionAction(id, 'delete');
  };

  const toggleGroup = (groupId: string) => {
    setExpandedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  // Grouping logic: group by parent_id or id if parent_id is null.
  // Within a group, we sort by creation date desc to find the "latest".
  const groupedForms = forms.filter(form => (form.status === 'deleted') === viewDeleted).reduce((acc, form) => {
    const groupId = form.parent_id || form.id;
    if (!acc[groupId]) {
      acc[groupId] = [];
    }
    acc[groupId].push(form);
    return acc;
  }, {} as Record<string, any[]>);

  // Get the latest form for each group for display
  const displayForms = (Object.values(groupedForms) as any[]).map(group => {
    return group.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .find((item: any) => viewDeleted || filter === 'all' || item.status === filter);
  });

  // Tab 1 (Forms) shows compositions - the page/block assemblies. Tab 2
  // (Bausteine) shows everything else - the atomic, single-archetype
  // building blocks. Same underlying /api/forms records either way, split
  // purely by the watehr.composition extension's presence.
  const filteredForms = displayForms.filter(f => {
    if (!f) return false;
    const isComposition = Boolean(f.canonical_json?.extensions?.['watehr.composition']);
    if (activeTab === 'forms' && !isComposition) return false;
    if (activeTab === 'sections' && isComposition) return false;
    return f.name.toLocaleLowerCase('de').includes(searchQuery.trim().toLocaleLowerCase('de'));
  }).sort((a, b) => sort === 'name'
    ? a.name.localeCompare(b.name, currentLocale(), { numeric: true })
    : Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));

  function actions(row: any, groupId: string, composition: boolean) {
    const { id, status } = row;
    return <div className="version-actions">
      {status === 'published' && permissions.includes('form.execute') &&
        <Link to={composition ? `/compositions/${id}` : `/live/${groupId}`} target="_blank" rel="noopener" className="btn btn-secondary"><ExternalLink size={15}/> {translate('Live öffnen')}</Link>}
      {design && status === 'draft' && <Link to={composition ? `/compositions/${id}/builder` : `/forms/${id}/builder`} className="btn btn-secondary"><FileEdit size={15}/> {translate('Bearbeiten')}</Link>}
      {publish && status === 'draft' && <button className="btn" title={translate('Veröffentlichen')} onClick={() => handlePublish(id)}>{translate('Veröffentlichen')}</button>}
      {design && status === 'published' && <button className="btn btn-secondary" onClick={() => handleCreateDraft(id, composition)}><Copy size={15}/> {translate('Neuer Entwurf')}</button>}
      {publish && (status === 'archived' || status === 'deleted') && <button className="btn btn-secondary" onClick={() => handleRestore(id, composition)}><RotateCcw size={15}/> {translate('Wiederherstellen')}</button>}
      {design && <Link to={`/forms/${id}/export`} className="btn btn-secondary btn-icon" title={translate('Exportieren')} aria-label={translate('Exportieren')}><Download size={16}/></Link>}
      {publish && status === 'published' && <button className="btn btn-secondary btn-icon" onClick={() => handleArchive(id)} title={translate('Archivieren')} aria-label={translate('Archivieren')}><Archive size={16}/></button>}
      {publish && status !== 'deleted' && <button className="btn btn-secondary btn-icon" onClick={() => handleDelete(id)} title={translate('Löschen')} aria-label={translate('Löschen')}><Trash2 size={16}/></button>}
    </div>;
  }

  return (
    <div className="library-page">
      {dialog}
      {message && <div role="status" className="studio-note">{message} <button className="btn btn-secondary" onClick={() => setMessage('')}>{translate('Schließen')}</button></div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
        <div>
          <h1 style={{ fontSize: '2rem', fontWeight: 700, margin: '0 0 0.5rem 0', letterSpacing: '-0.02em' }}>{translate('Formulare')}</h1>
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>{translate('Formulare und Bausteine bearbeiten, versionieren und veröffentlichen.')}</p>
        </div>
        {design && <div className="version-actions">
          <>
              <input
                type="file"
                ref={fileInputRef}
                style={{ display: 'none' }}
                accept=".json"
                onChange={handleFileChange}
              />
              <button className="btn btn-secondary" onClick={handleImportClick} title={translate('Formular-Export (1:1) oder Komplett-Paket importieren')}>
                <UploadCloud size={18} /> {translate('Importieren')}
              </button>
            </>
          {activeTab === 'forms' && (
            <button className="btn" onClick={() => setCreateModalKind('composition')}>
              <LayoutPanelTop size={18} /> {translate('Neues Formular')}
            </button>
          )}
          {activeTab === 'sections' && (
            <button className="btn" onClick={() => setCreateModalKind('form')}>
              <Plus size={18} /> {translate('Neuer Baustein')}
            </button>
          )}
        </div>}
      </div>

      <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--border)' }}>
        {TABS.map(tab => (
          <button
            key={tab.id} aria-pressed={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{
              background: 'none',
              border: 'none',
              borderBottom: activeTab === tab.id ? '2px solid var(--primary)' : '2px solid transparent',
              color: activeTab === tab.id ? 'var(--text-main)' : 'var(--text-muted)',
              fontWeight: activeTab === tab.id ? 600 : 500,
              fontSize: '0.95rem',
              padding: '0.7rem 1rem',
              cursor: 'pointer',
              marginBottom: '-1px',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="card" style={{ marginBottom: '1.5rem', color: 'var(--danger-hover)', borderColor: '#fecaca' }}>
          {loadError}
        </div>
      )}

      <div className="card library-filters" style={{ display: 'flex', gap: '1rem', padding: '1rem 1.5rem', marginBottom: '1.5rem', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={18} style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input
            type="text"
            aria-label={translate('Namen suchen')} placeholder={translate('Namen suchen …')}
            className="form-input"
            style={{ paddingLeft: '2.5rem' }}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>
        <select className="form-input" style={{ width: 'auto' }} aria-label={translate('Sortierung')} value={sort} onChange={e => setSort(e.target.value)}>
          <option value="recent">{translate('Zuletzt geändert')}</option>
          <option value="name">Name A–Z</option>
        </select>
        {!viewDeleted && (
          <select
            className="form-input"
            style={{ width: 'auto', minWidth: '150px' }}
            aria-label="Status" value={filter}
            onChange={e => setFilter(e.target.value as typeof filter)}
          >
            <option value="all">{translate('Alle Status')}</option>
            <option value="draft">{translate('Entwürfe')}</option>
            <option value="published">{translate('Veröffentlicht')}</option>
            <option value="archived">{translate('Archiviert')}</option>
          </select>
        )}
        <button
            className={`btn ${viewDeleted ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setViewDeleted(!viewDeleted)}
          >
            <Trash2 size={18} /> {viewDeleted ? translate('Zurück zur Übersicht') : translate('Papierkorb')}
          </button>
      </div>

      <div className="card" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0 }}>
        <div style={{ padding: '1.5rem', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600 }}>
            {viewDeleted ? translate('Papierkorb') : activeTab === 'forms' ? translate('Formulare') : translate('Bausteine')}
          </h3>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '0 1.5rem 1.5rem 1.5rem' }}>
          {filteredForms.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '4rem 2rem', color: 'var(--text-muted)' }}>
              <FolderOpen size={48} style={{ opacity: 0.5, marginBottom: '1rem' }} />
              <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '1.1rem', color: 'var(--text-main)' }}>{translate('Keine Treffer')}</h4>
              <p style={{ margin: 0, textAlign: 'center' }}>{translate('Prüfen Sie die gewählten Filter und den Suchbegriff.')}</p>
            </div>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {filteredForms.map((f: any) => {
                const groupId = f.parent_id || f.id;
                const isExpanded = expandedGroups[groupId];
                const history = groupedForms[groupId].filter((v: any) => v.id !== f.id).sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

                const tpl = f.canonical_json?.sourceTemplates?.[0];
                const templateId = tpl ? tpl.id : f.canonical_json?.templateId;
                const isTemplateOnServer = templateId ? remoteTemplates.some((t: any) => t.template_id === templateId) : false;
                const isComposition = Boolean(f.canonical_json?.extensions?.['watehr.composition']);

                // Row-detail summary shown when expanded - description/tags
                // from settings, field list/count via the same collectRuntimeFields()
                // the runtime itself uses, so this always matches reality rather
                // than a second hand-rolled field walker drifting out of sync.
                // See [[bibliothek-list-rows-too-sparse]]: rows used to show only
                // name/version/status/template, forcing every actual look at a
                // form's content to be an "open it and see" round-trip.
                const description: string | undefined = f.canonical_json?.settings?.description;
                const tags: string[] = Array.isArray(f.canonical_json?.settings?.tags) ? f.canonical_json.settings.tags : [];
                let fieldSummary: { count: number; visibleLabels: string[]; hiddenCount: number } | undefined;
                if (f.canonical_json?.layout) {
                  try {
                    const allFields = collectRuntimeFields(f.canonical_json);
                    const visible = allFields.filter((field) => !field.alwaysHidden);
                    fieldSummary = { count: allFields.length, visibleLabels: visible.map((field) => field.label || field.name), hiddenCount: allFields.length - visible.length };
                  } catch { /* a malformed/legacy layout should never break the library list, just skip the summary */ }
                }
                const hasDetails = Boolean(description) || tags.length > 0 || Boolean(fieldSummary?.count) || history.length > 0;

                return (
                  <li key={groupId} style={{ borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column' }}>
                    <div style={{ padding: '1.25rem 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', transition: 'background-color 0.2s', borderRadius: '8px' }}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(0,0,0,0.02)'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    >
                      <div style={{ paddingLeft: '0.5rem', display: 'flex', alignItems: 'center', gap: '1rem' }}>
                        {hasDetails ? (
                          <button aria-expanded={!!isExpanded} onClick={() => toggleGroup(groupId)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }} title={translate('Details ein-/ausblenden')}>
                            {isExpanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                          </button>
                        ) : (
                          <div style={{ width: 20 }}></div>
                        )}
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.25rem' }}>
                            <strong style={{ fontSize: '1.05rem', color: 'var(--text-main)' }}>{f.name}</strong>
                            {isComposition && <span className="badge badge-published" style={{ background: '#eef2ff', color: '#4338ca' }}>{translate('Formular')}</span>}
                            <span className={`badge ${f.status === 'published' ? 'badge-published' : f.status === 'archived' ? 'badge-archived' : f.status === 'deleted' ? 'badge-archived' : 'badge-draft'}`}>
                              {statuses[f.status] ?? f.status}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                            <span>Version: <span style={{ fontWeight: 600 }}>v{f.version}</span></span>
                            <span>•</span>
                            <span>{translate('Geändert am')} {new Date(f.updatedAt).toLocaleDateString()}</span>
                            {fieldSummary && fieldSummary.count > 0 && (
                              <>
                                <span>•</span>
                                <span>{fieldSummary.count === 1 ? translate('1 Feld') : translate('{count} Felder', { count: fieldSummary.count })}</span>
                              </>
                            )}
                            {templateId && (
                              <>
                                <span>•</span>
                                <span>
                                  Template: <span style={{ fontFamily: 'monospace' }}>{templateId}</span>
                                  {remoteTemplates.length > 0 && (
                                    isTemplateOnServer
                                      ? <span style={{ color: '#16a34a', marginLeft: '0.35rem', fontWeight: 600 }} title={translate('Template auf dem Server verfügbar')}>{translate('✓ Aktiv')}</span>
                                      : <span style={{ color: '#dc2626', marginLeft: '0.35rem', fontWeight: 600 }} title={translate('Template fehlt auf dem Server')}>{translate('Fehlt auf dem Server')}</span>
                                  )}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {actions(f, groupId, isComposition)}
                    </div>

                    {isExpanded && hasDetails && (
                      <div style={{ padding: '0 0 1rem 3.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        {(description || tags.length > 0 || (fieldSummary && fieldSummary.count > 0)) && (
                          <div>
                            {description && (
                              <p style={{ margin: '0 0 0.6rem 0', fontSize: '0.85rem', color: 'var(--text-main)', maxWidth: '640px' }}>{description}</p>
                            )}
                            {tags.length > 0 && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: fieldSummary?.count ? '0.6rem' : 0 }}>
                                {tags.map((tag) => (
                                  <span key={tag} className="badge" style={{ background: '#f1f5f9', color: '#475569', fontSize: '0.72rem', fontWeight: 500 }}>{tag}</span>
                                ))}
                              </div>
                            )}
                            {fieldSummary && fieldSummary.count > 0 && (
                              <div>
                                <h4 style={{ margin: '0 0 0.35rem 0', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                                  {translate('Felder (')}{fieldSummary.count}{fieldSummary.hiddenCount > 0 ? translate(', davon {hiddenCount} versteckt', { hiddenCount: fieldSummary.hiddenCount }) : ''})
                                </h4>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                                  {fieldSummary.visibleLabels.map((label, idx) => (
                                    <span key={`${label}-${idx}`} style={{ background: 'var(--bg-subtle, #f8fafc)', border: '1px solid var(--border)', borderRadius: '5px', padding: '0.15rem 0.5rem', fontSize: '0.78rem', color: 'var(--text-main)' }}>{label}</span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {history.length > 0 && (
                      <div>
                        <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.9rem', color: 'var(--text-muted)' }}>{translate('Versionsverlauf')}</h4>
                        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                          {history.map((v: any) => (
                            <li key={v.id} style={{ padding: '0.75rem 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed var(--border)' }}>
                              <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                  <span style={{ fontSize: '0.95rem' }}>v{v.version}</span>
                                  <span className={`badge ${v.status === 'published' ? 'badge-published' : v.status === 'archived' ? 'badge-archived' : v.status === 'deleted' ? 'badge-archived' : 'badge-draft'}`} style={{ fontSize: '0.7rem', padding: '0.1rem 0.4rem' }}>
                                    {statuses[v.status] ?? v.status}
                                  </span>
                                </div>
                                <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '0.2rem' }}>
                                  {new Date(v.createdAt).toLocaleDateString()} {new Date(v.createdAt).toLocaleTimeString()}
                                </div>
                              </div>
                              {actions(v, groupId, isComposition)}
                            </li>
                          ))}
                        </ul>
                      </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {createModalKind && (
        <CreateFormModal
          kind={createModalKind}
          onClose={() => setCreateModalKind(null)}
          onCreated={handleFormCreated}
        />
      )}

      {bundleImport && (
        <BundleImportDialog draftOnly={!publish}
          plan={bundleImport.plan}
          importing={bundleImporting}
          error={bundleImportError}
          onConfirm={(publish) => { void confirmBundleImport(publish); }}
          onClose={() => { setBundleImport(null); setBundleImportError(''); }}
        />
      )}
    </div>
  );
}
