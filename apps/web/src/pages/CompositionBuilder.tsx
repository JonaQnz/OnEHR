import { optionalGroups } from '../components/OptionalGroups';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Redo2, Save, Undo2 } from 'lucide-react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import {
  COMPOSITION_EXTENSION_KEY,
  COMPOSITION_SCHEMA_VERSION,
  collectRuntimeFields,
  currentLanguage,
  formInLanguage,
  getCompositionDefinition,
  t,
  type CompositionBlock,
  type CompositionDefinition,
  type CompositionLayoutElement,
  type FormDefinitionV1,
  type JsonValue,
} from 'core';
import { ExtensionSlot } from '../components/FrontendPluginRegistry';
import { DesignerShell } from '../designer/DesignerShell';
import CompositionScriptEditor from '../scripting/editor/CompositionScriptEditor';
import { CompositionBuilderCanvas } from '../designer/CompositionBuilderCanvas';
import { CompositionPalette } from '../designer/palette/CompositionPalette';
import type { AqlFunction, FormRow, WidgetPackage } from '../designer/palette/paletteModel';
import { CompositionInspector } from '../designer/inspector/CompositionInspector';
import type { ChildField } from '../designer/inspector/BlockFieldList';
import { PageStrip } from '../designer/PageStrip';
import {
  closeFormSaveCoordinator,
  ensureFormSaveCoordinator,
  type FormSaveStatus,
} from '../designer/formSaveCoordinator';
import { FormLanguageSetting, FormTranslations } from '../designer/FormTranslations';
import { SaveStatusBanner } from '../designer/SaveStatusBanner';
import { useCompositionHistory } from '../designer/useCompositionHistory';
import { useUnsavedChangesGuard } from '../designer/useUnsavedChangesGuard';
import { resendLocalDraftAfterConflict } from '../integration/resendLocalDraftAfterConflict';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import '../styles/workbench.css';
import '../styles/builder-theme.css';

const API = API_BASE_URL;
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
type CompositionResponse = { id: string; name: string; canonical_json: FormDefinitionV1 };
/** What can be changed here besides the pages, to notice unsaved changes. */
const recordState = (record: CompositionResponse | null) => JSON.stringify([record?.name, record?.canonical_json.settings]);

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...options, credentials: 'include', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `Request failed (${response.status})`);
  return body as T;
}

function defaultComposition(): CompositionDefinition {
  return { schemaVersion: COMPOSITION_SCHEMA_VERSION, pages: [{ id: id('page'), title: t('Seite 1'), blocks: [], layout: [] }] };
}

export default function CompositionBuilder() {
  const { id: compositionId } = useParams();
  const [record, setRecord] = useState<CompositionResponse | null>(null);
  useDocumentTitle(record?.name ? `${record.name} (Editor)` : t('Form-Editor'));
  const [composition, setComposition] = useState<CompositionDefinition>(defaultComposition());
  const [forms, setForms] = useState<FormRow[]>([]);
  const [aqlFunctions, setAqlFunctions] = useState<AqlFunction[]>([]);
  const [widgetPackages, setWidgetPackages] = useState<WidgetPackage[]>([]);
  const [groups, setGroups] = useState<Record<string, ReturnType<typeof optionalGroups>>>({});
  const [fields, setFields] = useState<Record<string, ChildField[]>>({});
  // By id, so that moving, undoing and dropping never open another page.
  const [openPageId, setOpenPageId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saveStatus, setSaveStatus] = useState<FormSaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<'designer' | 'script'>('designer');
  const savedSnapshotRef = useRef('');
  /** Name and settings of the saved form, see recordState. */
  const savedRecordRef = useRef('');
  const [translating, setTranslating] = useState(false);
  const { apply, beginTextEdit, commitTextEdit, undo, redo, canUndo, canRedo, reset } = useCompositionHistory(composition, setComposition);
  const dirty = Boolean(record) && (JSON.stringify(composition) !== savedSnapshotRef.current || recordState(record) !== savedRecordRef.current);
  const { confirmLeave } = useUnsavedChangesGuard(dirty);

  useEffect(() => {
    if (!compositionId) return;
    const formId = String(compositionId);
    const coordinator = ensureFormSaveCoordinator(formId, { apiBaseUrl: API_BASE_URL });
    void Promise.all([
      request<CompositionResponse>(`/forms/${encodeURIComponent(compositionId)}`),
      request<FormRow[]>('/forms'),
      // The queries only help to find fitting widgets; EHRbase may be away while a form is designed.
      request<{ functions: AqlFunction[] }>('/functions/aql').catch(() => ({ functions: [] })),
      request<{ packages: WidgetPackage[] }>('/plugins/widget-packages'),
    ]).then(([form, allForms, functions, packages]) => {
      coordinator.adoptServerForm(form);
      const value = getCompositionDefinition(form.canonical_json.extensions) || defaultComposition();
      setRecord(form); setComposition(value); setOpenPageId(value.pages[0]?.id ?? null); savedSnapshotRef.current = JSON.stringify(value); savedRecordRef.current = recordState(form); reset(); setForms(Array.isArray(allForms) ? allForms : []);
      setAqlFunctions((functions.functions || []).filter((candidate) => candidate.enabled));
      setWidgetPackages((packages.packages || []).filter((candidate) => candidate.available));
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t('Form konnte nicht geladen werden.')));
    return () => {
      closeFormSaveCoordinator(formId);
    };
  }, [compositionId, reset]);

  // Building blocks arrive by loading, clicking, dropping and undoing alike.
  const requestedFields = useRef(new Set<string>());
  useEffect(() => {
    for (const block of composition.pages.flatMap((candidate) => candidate.blocks)) {
      if (block.type !== 'form' || !block.formId || requestedFields.current.has(block.formId)) continue;
      requestedFields.current.add(block.formId);
      void loadFields(block.formId);
    }
  }, [composition]);
  const loadFields = async (formId: string) => {
    try {
      const form = await request<CompositionResponse>(`/forms/${encodeURIComponent(formId)}`);
      const optional = optionalGroups(form.canonical_json);
      setGroups(current => ({ ...current, [formId]: optional }));
      setFields((current) => ({ ...current, [formId]: collectRuntimeFields(formInLanguage(form.canonical_json, currentLanguage())).map((field) => ({ id: field.id, label: field.label, required: field.required })) }));
    } catch { setFields((current) => ({ ...current, [formId]: [] })); }
  };

  const activePage = Math.max(0, composition.pages.findIndex((candidate) => candidate.id === openPageId));
  const page = composition.pages[activePage];
  const updatePage = (pageIndex: number, patch: Partial<CompositionDefinition['pages'][number]>) => apply((current) => ({ ...current, pages: current.pages.map((candidate, index) => index === pageIndex ? { ...candidate, ...patch } : candidate) }));
  const addBlock = (block: CompositionBlock, layoutId = id('layout')) => apply((current) => ({ ...current, pages: current.pages.map((candidate, index) => index === activePage ? { ...candidate, blocks: [...candidate.blocks, block], layout: [...candidate.layout, { id: layoutId, element: 'block', blockId: block.id }] } : candidate) }), { coalesceKey: `block:${block.id}` });
  const addLayout = (entry: CompositionLayoutElement) => apply((current) => ({ ...current, pages: current.pages.map((candidate, index) => index === activePage ? { ...candidate, layout: [...candidate.layout, entry] } : candidate) }));
  const openPage = (pageId: string) => { setOpenPageId(pageId); setSelectedBlockId(null); };
  const removePage = () => {
    const neighbour = composition.pages[activePage + 1] ?? composition.pages[activePage - 1];
    if (!page || !neighbour) return;
    apply((current) => ({ ...current, pages: current.pages.filter((candidate) => candidate.id !== page.id) }));
    openPage(neighbour.id);
  };
  const addPage = () => {
    const next = { id: id('page'), title: t('Seite {count}', { count: composition.pages.length + 1 }), blocks: [] as CompositionBlock[], layout: [] as CompositionLayoutElement[] };
    apply((current) => ({ ...current, pages: [...current.pages, next] }));
    openPage(next.id);
  };

  useEffect(() => {
    if (selectedBlockId) {
      const stillExists = composition.pages.some((candidate) => candidate.id === selectedBlockId
        || candidate.blocks.some((block) => block.id === selectedBlockId)
        || candidate.layout.some((entry) => entry.id === selectedBlockId));
      if (!stillExists) setSelectedBlockId(null);
    }
  }, [composition, selectedBlockId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable || target.getAttribute('contenteditable') === 'true' || target.getAttribute('contenteditable') === '')) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo]);

  const currentDefinition = (of: CompositionResponse) => ({ ...of.canonical_json, name: of.name, extensions: { ...of.canonical_json.extensions, [COMPOSITION_EXTENSION_KEY]: composition as unknown as JsonValue } });
  /** A translated form replaces the one on the canvas; like every other change it is saved with the button. */
  const adoptTranslations = (next: FormDefinitionV1) => {
    setTranslating(false);
    setRecord((current) => current ? { ...current, name: next.name, canonical_json: next } : current);
    setComposition(getCompositionDefinition(next.extensions) || composition);
    // The steps so far were written in the language before.
    reset();
  };

  const save = async () => {
    if (!record || !compositionId) return;
    setSaving(true); setError(''); setNotice(''); setSaveError(null); setSaveStatus('saving');
    try {
      const canonical = currentDefinition(record);
      const coordinator = ensureFormSaveCoordinator(String(compositionId), { apiBaseUrl: API_BASE_URL });
      // The coordinator owns the If-Match revision for this form; the record
      // is kept as the local draft until the server confirms it.
      const result = await coordinator.save(canonical);
      if (result.status === 'saved' && result.saved) {
        savedSnapshotRef.current = JSON.stringify(composition); savedRecordRef.current = recordState(result.saved);
        setRecord(result.saved); setSaveStatus('idle'); setNotice(t('Gespeichert. Veröffentlichen geht wie gewohnt unter „Formulare“.'));
      } else if (result.status === 'conflict') {
        setSaveStatus('conflict');
        setSaveError(result.error ?? t('Das Formular wurde in einem anderen Tab geändert.'));
      } else if (result.status === 'error') {
        setSaveStatus('error');
        setSaveError(result.error ?? t('Speichern fehlgeschlagen.'));
        setError(result.error ?? t('Speichern fehlgeschlagen.'));
      } else if (result.status === 'ignored') {
        return;
      }
    } catch (reason) { setSaveStatus('error'); setError(reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.')); }
    finally { setSaving(false); }
  };

  const resendComposition = async () => {
    const coordinator = ensureFormSaveCoordinator(String(compositionId), { apiBaseUrl: API_BASE_URL });
    if (coordinator.isClosed) return;
    setSaveStatus('saving'); setSaveError(null);
    const result = await resendLocalDraftAfterConflict(coordinator, fetch, API_BASE_URL);
    if (result.status === 'saved' && result.saved) {
      savedSnapshotRef.current = JSON.stringify(composition); savedRecordRef.current = recordState(result.saved);
      setRecord(result.saved); setSaveStatus('idle'); setSaveError(null);
    } else if (result.status === 'conflict') {
      setSaveStatus('conflict'); setSaveError(result.error ?? null);
    } else if (result.status === 'error') {
      setSaveStatus('error'); setSaveError(result.error ?? t('Speichern fehlgeschlagen.')); setError(result.error ?? t('Speichern fehlgeschlagen.'));
    }
  };

  if (error && !record) return <div style={{ padding: '2rem', color: '#b91c1c' }}>{error}</div>;
  if (!record || !page) return <div style={{ padding: '2rem' }}>{t('Form wird geladen…')}</div>;

  return <DesignerShell kind="composition" dragAndDrop><div className="dp-shell">
    <header style={{ height: 62, flex: 'none', background: '#fff', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 1.25rem', zIndex: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem' }}><Link to="/forms" aria-label={t('Zurück zu den Formularen')} style={{ color: '#475569' }} onClick={(event) => { if (!confirmLeave()) event.preventDefault(); }}><ArrowLeft size={19} /></Link><div><strong>{record.name}</strong><span style={{ marginLeft: '.6rem', fontSize: '.75rem', color: '#64748b' }}>{t('Formular')}</span>{dirty && <span data-testid="unsaved-changes" style={{ marginLeft: '.6rem', fontSize: '.75rem', color: '#b45309' }}>{t('Ungespeicherte Änderungen')}</span>}</div></div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem' }}><ExtensionSlot name="designer:toolbar" context={{ documentId: record.id, kind: 'composition' }} /><SaveStatusBanner status={saveStatus} error={saveError} onResend={() => void resendComposition()} busy={saving} />{notice && <span style={{ color: '#166534', fontSize: '.82rem' }}>{notice}</span>}{error && <span style={{ color: '#b91c1c', fontSize: '.82rem' }}>{error}</span>}<button className="btn btn-secondary" onClick={() => setWorkspace(workspace === 'designer' ? 'script' : 'designer')}>{workspace === 'designer' ? 'Script' : 'Designer'}</button><button type="button" className="btn btn-secondary" onClick={undo} disabled={!canUndo} title={t('Rückgängig (Cmd/Ctrl+Z)')} aria-label={t('Rückgängig')}><Undo2 size={16} /></button><button type="button" className="btn btn-secondary" onClick={redo} disabled={!canRedo} title={t('Wiederholen (Cmd/Ctrl+Shift+Z)')} aria-label={t('Wiederholen')}><Redo2 size={16} /></button><button className="btn" onClick={() => void save()} disabled={saving}><Save size={16} /> {saving ? t('Speichert…') : t('Speichern')}</button></div>
    </header>
    {workspace === 'script' ? <CompositionScriptEditor compositionId={record.id} definition={record.canonical_json} onClose={() => setWorkspace('designer')} onSaved={(updated) => setRecord((current) => current ? { ...current, canonical_json: updated.canonical_json } : current)} /> : <div className="workbench-panels">
      <div className="workbench-panel left">
        <CompositionPalette composition={composition} allForms={forms} ownId={record.id} functions={aqlFunctions} packages={widgetPackages}
          onPackagesChange={(widgetPackageIds) => apply((current) => ({ ...current, widgetPackageIds }))}
          onAddBlock={(block) => { const layoutId = id('layout'); addBlock(block, layoutId); setSelectedBlockId(layoutId); }}
          onAddLayout={(entry) => { addLayout(entry); setSelectedBlockId(entry.id); }} />
        <ExtensionSlot name="designer:toolbox" context={{ documentId: record.id, kind: 'composition', activePageId: page.id }} />
      </div>
      <div className="workbench-panel center" onClick={(event) => { if (!(event.target as HTMLElement).closest('.SortableItem, .form-input, .dp-pages')) setSelectedBlockId(null); }}>
        <div className="dp-canvas">
          <PageStrip pages={composition.pages} activeId={page.id} onOpen={openPage} onAdd={addPage} />
          <input value={page.title} aria-label={t('Titel der Seite')} onFocus={beginTextEdit} onBlur={commitTextEdit} onChange={(event) => updatePage(activePage, { title: event.target.value })} style={{ boxSizing: 'border-box', width: '100%', border: 0, borderBottom: '1px solid #cbd5e1', background: 'transparent', fontFamily: 'inherit', fontSize: '1.4rem', fontWeight: 700, padding: '.35rem 0', marginBottom: '.6rem' }} />
          <textarea value={page.description || ''} aria-label={t('Beschreibung der Seite')} onFocus={beginTextEdit} onBlur={commitTextEdit} onChange={(event) => updatePage(activePage, { description: event.target.value || undefined })} placeholder={t('Kurze Einordnung für diese Seite (optional)')} className="form-input" style={{ minHeight: '52px', marginBottom: '1.25rem' }} />
          <CompositionBuilderCanvas definition={composition} activePageId={page.id} onChange={(next) => apply(() => next)} onSelect={setSelectedBlockId} />
          <ExtensionSlot name="designer:canvas" context={{ documentId: record.id, kind: 'composition', activePageId: page.id, selectedBlockId }} />
        </div>
      </div>
      <div className="workbench-panel right">
        <div className="dp-panel">
          <CompositionInspector language={<FormLanguageSetting form={currentDefinition(record)} onOpen={() => setTranslating(true)} />} name={record.name} onNameChange={(name) => setRecord((current) => current ? { ...current, name } : current)}
            composition={composition} page={page} selectedId={selectedBlockId} onSelect={setSelectedBlockId} allForms={forms} ownId={record.id} widgetPackages={widgetPackages}
            fields={fields} groups={groups} onRemovePage={removePage} apply={apply} beginTextEdit={beginTextEdit} commitTextEdit={commitTextEdit} />
          <ExtensionSlot name="designer:inspector" context={{ documentId: record.id, kind: 'composition', activePageId: page.id, selectedBlockId }} />
        </div>
      </div>
    </div>}
    {translating && <FormTranslations form={currentDefinition(record)} onApply={adoptTranslations} onClose={() => setTranslating(false)} />}
  </div></DesignerShell>;
}
