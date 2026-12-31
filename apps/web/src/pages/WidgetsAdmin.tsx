import { useDraftGuard, useGuardedExit } from '../hooks/useDraftGuard';
import { useConfirmation } from '../hooks/useConfirmation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, AreaChart, BarChart3, Check, ChevronDown, Code2, Database, GanttChartSquare, Grid3x3, Hash, LineChart, Pencil, Plus, RefreshCw, Save, Search, Table2, Trash2, Type, Undo2, X } from 'lucide-react';
import { currentLocale, parseAqlSelectColumns, setAqlSelectColumnAlias, type AqlSelectColumn, type CompositionDataBlock, type CanonicalForm, type WidgetAction, type WidgetActions, t } from 'core';
import { WidgetTakeEditor } from '../components/WidgetTakeEditor';
import { WidgetDataCard, type WidgetDataState } from '../components/WidgetDataCard';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import './WidgetsAdmin.css';

const API = API_BASE_URL;
type Display = 'line' | 'area' | 'bar' | 'metric' | 'table' | 'text' | 'matrix' | 'timeline';
type Aql = { id: string; packageName: string; name: string; description: string; query: string; enabled: boolean; ehrbaseVersion?: string };
/** Id of an "Eigene AQL" that exists only in this editor until Speichern defines it as a stored query on EHRbase. */
const DRAFT_AQL_ID = '__draft__';
type Range = { min?: number; max?: number; criticalLow?: number; criticalHigh?: number };
type Widget = { id: string; name: string; description: string; aqlFunctionId: string; enabled: boolean; configuration: { display: Display; valueColumn?: string; labelColumn?: string; timeColumn?: string; limit?: number; referenceRange?: Range; packageName?: string; actions?: Partial<WidgetActions> } };
type SectionForm = { id: string; parent_id?: string | null; name: string; version: string; status: string; kind: 'form' | 'composition' };
type WidgetPackage = { id: string; label: string; available: boolean; widgets: Array<{ id: string; title: string; available: boolean; aqlFunction?: { packageName: string; name: string }; aqlFunctionId?: string; columns: { value: string; label?: string; time?: string }; chart: { type: string } }> };
type Editable = Widget | Omit<Widget, 'id'>;
type PatientOption = { id: string; patientId: string; patientNamespace?: string; namespace?: string; ehrId?: string | null; firstName?: string; lastName?: string };
type Role = 'valueColumn' | 'labelColumn' | 'timeColumn';

const ACTIONS: Array<{ id: WidgetAction; label: string; hint: string }> = [
  { id: 'create', label: t('Neu'), hint: t('Legt ein weiteres Dokument an.') },
  { id: 'open', label: t('Öffnen'), hint: t('Zeigt das Dokument der Zeile in genau dieser Version, ohne etwas zu ändern.') },
  { id: 'edit', label: t('Bearbeiten'), hint: t('Öffnet das Dokument der Zeile zum Ändern.') },
  { id: 'take', label: t('Übernehmen'), hint: t('Legt aus dem Dokument der Zeile ein neues in einem anderen Formularteil an. Das Original bleibt unverändert.') },
];
/** The column holding the document's version UID, if the query returns one. */
const uidColumn = (query?: string) => parseAqlSelectColumns(query).find((column) => /\/uid\/value$/.test(column.expression.trim()))?.key;

const DEFAULT_PACKAGE = t('Konfigurierte Widgets');
const DISPLAYS: Array<{ id: Display; label: string; icon: typeof LineChart }> = [
  { id: 'line', label: t('Linie'), icon: LineChart }, { id: 'area', label: t('Fläche'), icon: AreaChart }, { id: 'bar', label: t('Balken'), icon: BarChart3 },
  { id: 'metric', label: t('Kennzahl'), icon: Hash }, { id: 'table', label: t('Tabelle'), icon: Table2 }, { id: 'text', label: 'Text', icon: Type },
  { id: 'matrix', label: 'Matrix', icon: Grid3x3 }, { id: 'timeline', label: t('Zeitleiste'), icon: GanttChartSquare },
];
const ROLES: Array<{ id: Role; label: string; hint: string }> = [
  { id: 'valueColumn', label: t('Wert'), hint: t('Der angezeigte Messwert') },
  { id: 'labelColumn', label: t('Beschriftung'), hint: t('Name/Parameter der Zeile') },
  { id: 'timeColumn', label: t('Zeit'), hint: t('Zeitpunkt für Verlauf und Sortierung') },
];
/** Reference ranges only mean something where a numeric value is drawn against a scale. */
const RANGE_DISPLAYS: Display[] = ['line', 'area', 'bar', 'metric', 'matrix'];

const empty = (packageName?: string): Omit<Widget, 'id'> => ({ name: t('Neues klinisches Widget'), description: '', aqlFunctionId: '', enabled: true, configuration: { display: 'line', limit: 100, ...(packageName ? { packageName } : {}) } });
const snapshot = (editor: Editable) => JSON.stringify(editor);
const qualifiedName = (item: Pick<Aql, 'packageName' | 'name'>) => `${item.packageName}::${item.name}`;
/** Maps a widget's display config to the shape WidgetDataCard (built for
 * Composition data blocks) actually expects - same conversion
 * CompositionBuilder.tsx already does when dropping a widget onto a page. */
function toPreviewBlock(editor: Editable): CompositionDataBlock {
  const display = editor.configuration.display === 'metric' ? 'metric' : editor.configuration.display === 'text' ? 'text' : editor.configuration.display === 'table' ? 'list' : editor.configuration.display === 'matrix' ? 'matrix' : editor.configuration.display === 'timeline' ? 'timeline' : 'trend';
  return {
    id: 'preview', type: 'data', title: editor.name || t('Vorschau'),
    ...('id' in editor ? { widgetId: editor.id } : {}),
    display,
    ...(['line', 'area', 'bar'].includes(editor.configuration.display) ? { chartType: editor.configuration.display as 'line' | 'area' | 'bar' } : {}),
    valueColumn: editor.configuration.valueColumn, labelColumn: editor.configuration.labelColumn, timeColumn: editor.configuration.timeColumn,
    referenceRange: editor.configuration.referenceRange, limit: editor.configuration.limit,
  };
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...options, credentials: 'include', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `Request failed (${response.status})`);
  return body as T;
}

function Step({ number, title, hint, aside, children }: { number: number; title: string; hint?: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="wa-step">
    <header className="wa-step-head"><span className="wa-step-number">{number}</span><div className="wa-step-title"><h2>{title}</h2>{hint && <p>{hint}</p>}</div>{aside && <div className="wa-step-aside">{aside}</div>}</header>
    {children}
  </section>;
}

/** Searchable stored-query picker, grouped by EHRbase namespace. */
function AqlPicker({ items, draft, value, onSelect, onCreateDraft }: { items: Aql[]; draft: Aql | null; value: string; onSelect: (id: string) => void; onCreateDraft: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (root.current && !root.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const selected = value === DRAFT_AQL_ID ? draft : items.find((item) => item.id === value);
  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const byNamespace = new Map<string, Aql[]>();
    for (const item of items) {
      if (needle && !qualifiedName(item).toLowerCase().includes(needle) && !item.description?.toLowerCase().includes(needle)) continue;
      byNamespace.set(item.packageName, [...(byNamespace.get(item.packageName) || []), item]);
    }
    return [...byNamespace.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([namespace, list]) => [namespace, list.sort((a, b) => a.name.localeCompare(b.name))] as const);
  }, [items, needle]);
  const pick = (id: string) => { onSelect(id); setOpen(false); setQuery(''); };
  return <div className="wa-picker" ref={root}>
    <button type="button" className={`wa-picker-trigger${open ? ' is-open' : ''}`} onClick={() => setOpen((current) => !current)} aria-haspopup="listbox" aria-expanded={open}>
      <Database size={16} />
      {selected ? <span className="wa-picker-value"><span className="wa-ns">{selected.packageName}::</span><strong>{selected.name}</strong>{value === DRAFT_AQL_ID && <span className="wa-tag wa-tag-amber">{t('Entwurf')}</span>}</span> : <span className="wa-picker-placeholder">{t('Stored Query von EHRbase wählen…')}</span>}
      <ChevronDown size={16} className="wa-picker-chevron" />
    </button>
    {open && <div className="wa-picker-popover" role="listbox">
      <div className="wa-picker-search"><Search size={15} /><input autoFocus placeholder={t('{count} Stored Queries durchsuchen…', { count: items.length })} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false); }} /></div>
      <div className="wa-picker-list">
        {draft && <div className="wa-picker-group"><div className="wa-picker-group-label">{t('Entwurf')}</div><button type="button" role="option" aria-selected={value === DRAFT_AQL_ID} className={`wa-picker-option${value === DRAFT_AQL_ID ? ' is-selected' : ''}`} onClick={() => pick(DRAFT_AQL_ID)}><span>{draft.name}</span><span className="wa-tag wa-tag-amber">{t('neu')}</span></button></div>}
        {groups.map(([namespace, list]) => <div key={namespace} className="wa-picker-group">
          <div className="wa-picker-group-label">{namespace}</div>
          {list.map((item) => <button type="button" role="option" aria-selected={item.id === value} key={item.id} className={`wa-picker-option${item.id === value ? ' is-selected' : ''}`} onClick={() => pick(item.id)} title={qualifiedName(item)}>
            <span>{item.name}</span>{item.ehrbaseVersion && <span className="wa-version">v{item.ehrbaseVersion}</span>}{item.id === value && <Check size={14} />}
          </button>)}
        </div>)}
        {!groups.length && <div className="wa-picker-empty">{t('Keine Stored Query passt zu „')}{query}{t('“.')}</div>}
      </div>
      <button type="button" className="wa-picker-create" onClick={() => { onCreateDraft(); setOpen(false); setQuery(''); }}><Plus size={15} /> {t('Eigene AQL schreiben')} <small>{t('wird erst beim Speichern auf EHRbase angelegt')}</small></button>
    </div>}
  </div>;
}

export default function WidgetsAdmin() {
  useDocumentTitle('Widgets');
  // ?id=<widget> opens that widget directly (links from the Live-Formulare dashboard).
  const [searchParams] = useSearchParams();
  const requestedWidgetId = searchParams.get('id');
  const [widgets, setWidgets] = useState<Widget[]>([]);
  const [aql, setAql] = useState<Aql[]>([]);
  const [draftAql, setDraftAql] = useState<Aql | null>(null);
  const [originalAql, setOriginalAql] = useState<Aql[]>([]);
  const [packages, setPackages] = useState<WidgetPackage[]>([]);
  const [draftPackages, setDraftPackages] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('watehr_draft_packages') || '[]'); } catch { return []; } });
  const [isCreatingPackage, setIsCreatingPackage] = useState(false);
  const [newPackageName, setNewPackageName] = useState('');
  const [widgetFilter, setWidgetFilter] = useState('');
  const [editor, setEditor] = useState<Editable>(empty());
  const [savedSnapshot, setSavedSnapshot] = useState(() => snapshot(empty()));
  const [showQuery, setShowQuery] = useState(false);
  const [columnFilter, setColumnFilter] = useState('');
  const [aliasEdit, setAliasEdit] = useState<{ index: number; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sectionForms, setSectionForms] = useState<SectionForm[]>([]);
  useEffect(() => { void request<SectionForm[]>('/forms?status=published,archived&summary=true').then((list) => setSectionForms(Array.isArray(list) ? list.filter((form) => form.kind === 'form') : [])).catch(() => {}); }, []);
  const [previewPatients, setPreviewPatients] = useState<PatientOption[]>([]);
  const [previewPatientId, setPreviewPatientId] = useState('');
  const [previewNamespace, setPreviewNamespace] = useState('');
  const [previewEhrId, setPreviewEhrId] = useState('');
  const [previewData, setPreviewData] = useState<WidgetDataState>({});

  const sanitizeName = (str: string, prefix: string) => {
    let sanitized = (str || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!sanitized || !/^[a-z]/.test(sanitized)) sanitized = `${prefix}-${sanitized || 'widget'}`;
    return sanitized;
  };

  useEffect(() => {
    localStorage.setItem('watehr_draft_packages', JSON.stringify(draftPackages));
  }, [draftPackages]);

  const load = async () => {
    try {
      const [widgetResult, aqlResult, packageResult] = await Promise.all([
        request<{ widgets: Widget[] }>('/widgets'), request<{ functions: Aql[] }>('/functions/aql'), request<{ packages: WidgetPackage[] }>('/plugins/widget-packages'),
      ]);
      setWidgets(widgetResult.widgets);
      const activeAqls = aqlResult.functions.filter((item) => item.enabled);
      setAql(activeAqls);
      setOriginalAql(JSON.parse(JSON.stringify(activeAqls))); // Deep copy for comparison
      setPackages(packageResult.packages);
      return widgetResult.widgets;
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Widgets konnten nicht geladen werden.')); return undefined; }
  };
  useEffect(() => {
    void load().then((list) => {
      const requested = requestedWidgetId ? list?.find((widget) => widget.id === requestedWidgetId) : undefined;
      if (requested) { setEditor(requested); setSavedSnapshot(snapshot(requested)); }
    });
  // Only the initial load honours ?id=; later loads keep whatever is being edited.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Preview context: pull the registered patients plus the operator's
  // configured "always test against this patient" EHR-ID (Settings ->
  // EHRbase connection -> Default EHR-ID), then default the picker to
  // whichever patient actually has that EHR-ID - so a widget author sees
  // real data immediately without hunting for the right patient first.
  useEffect(() => {
    void (async () => {
      try {
        const [patients, defaults] = await Promise.all([
          request<PatientOption[]>('/patients'),
          request<{ defaultEhrId: string }>('/config/preview-defaults'),
        ]);
        setPreviewPatients(Array.isArray(patients) ? patients : []);
        const defaultEhrId = defaults.defaultEhrId?.trim();
        const matched = defaultEhrId ? patients.find((item) => item.ehrId === defaultEhrId) : undefined;
        if (matched) {
          setPreviewPatientId(matched.patientId); setPreviewNamespace(matched.patientNamespace || matched.namespace || ''); setPreviewEhrId(matched.ehrId || '');
        } else if (defaultEhrId) {
          setPreviewEhrId(defaultEhrId);
        }
      } catch { /* Preview context is a convenience, not required to use the rest of the page. */ }
    })();
  }, []);
  const runPreview = async (widgetId: string) => {
    if (!previewPatientId.trim()) { setPreviewData({ error: t('Bitte einen Patienten wählen oder eine Patient-ID eingeben.') }); return; }
    setPreviewData({ loading: true });
    try {
      const result = await request<{ rows: Record<string, unknown>[]; actions?: WidgetDataState['actions'] }>(`/widgets/${encodeURIComponent(widgetId)}/query`, {
        method: 'POST',
        body: JSON.stringify({ patientId: previewPatientId.trim(), ...(previewNamespace.trim() ? { patientNamespace: previewNamespace.trim() } : {}), ...(previewEhrId.trim() ? { ehrId: previewEhrId.trim() } : {}) }),
      });
      setPreviewData({ rows: result.rows, ...(result.actions ? { actions: result.actions } : {}) });
    } catch (reason) { setPreviewData({ error: reason instanceof Error ? reason.message : t('Vorschau fehlgeschlagen.') }); }
  };
  const isDraftSelected = editor.aqlFunctionId === DRAFT_AQL_ID && Boolean(draftAql);
  const selectedAql = useMemo(() => (editor.aqlFunctionId === DRAFT_AQL_ID ? draftAql ?? undefined : aql.find((item) => item.id === editor.aqlFunctionId)), [aql, draftAql, editor.aqlFunctionId]);
  const columns: AqlSelectColumn[] = useMemo(() => parseAqlSelectColumns(selectedAql?.query), [selectedAql?.query]);
  const columnKeys = useMemo(() => columns.map((column) => column.key), [columns]);
  // A pending alias edit belongs to the columns of one query - drop it when another AQL is picked.
  // The code view stays open only for a draft, whose query still has to be written.
  useEffect(() => { setAliasEdit(null); setColumnFilter(''); setShowQuery(editor.aqlFunctionId === DRAFT_AQL_ID); }, [editor.aqlFunctionId]);
  const originalSelectedAql = selectedAql && !isDraftSelected ? originalAql.find((item) => item.id === selectedAql.id) : undefined;
  const aqlChanged = Boolean(selectedAql && !isDraftSelected && originalSelectedAql && (selectedAql.query !== originalSelectedAql.query || selectedAql.description !== originalSelectedAql.description));
  const { ask, dialog } = useConfirmation();
  const leave = useGuardedExit();
  const dirty = snapshot(editor) !== savedSnapshot || aqlChanged || isDraftSelected;
  useDraftGuard(dirty, saving, undefined);
  const isSaved = 'id' in editor;
  const missingMappings = ROLES.filter((role) => editor.configuration[role.id] && !columnKeys.includes(editor.configuration[role.id] as string));

  const actions = editor.configuration.actions;
  const rowActions = Boolean(actions?.open || actions?.edit || actions?.take);
  // The widget keeps the version it was set up with; the list shows the published one.
  const lineage = (form?: SectionForm) => form && (form.parent_id || form.id);
  const publishedForms = sectionForms.filter((form) => form.status === 'published').sort((a, b) => a.name.localeCompare(b.name, currentLocale()));
  const publishedOf = (id?: string) => {
    const line = lineage(sectionForms.find((form) => form.id === id));
    return publishedForms.find((form) => line && lineage(form) === line);
  };
  const targetForm = publishedOf(actions?.formId);
  const takeForm = publishedOf(actions?.take?.formId);
  const actionProblem = !actions || !(actions.create || rowActions) ? ''
    : !actions.formId ? t('Bitte wählen, zu welchem Formularteil die Dokumente gehören.')
      : actions.take && !actions.take.formId ? t('Bitte wählen, in welchen Formularteil übernommen wird.')
      : rowActions && !actions.referenceColumn ? t('Zum Öffnen, Bearbeiten und Übernehmen braucht das Widget die Spalte mit der Dokument-UID (c/uid/value).')
        : rowActions && !columnKeys.includes(actions.referenceColumn!) ? t('Dokument-UID: „{referenceColumn}“ gibt es in dieser AQL nicht.', { referenceColumn: actions.referenceColumn }) : '';
  const setActions = (next: Partial<WidgetActions>) => {
    const merged = { ...actions, ...next };
    config({ actions: { ...merged, ...((merged.open || merged.edit || merged.take) && !merged.referenceColumn ? { referenceColumn: uidColumn(selectedAql?.query) } : {}) } });
  };
  /** Another query has other columns, so every column choice starts over. */
  const resetColumns = (query?: string) => ({ valueColumn: undefined, labelColumn: undefined, timeColumn: undefined, ...(actions ? { actions: { ...actions, referenceColumn: rowActions ? uidColumn(query) : undefined } } : {}) });

  /** Edits the query text of whichever AQL is selected - the unsaved draft or a listed stored query. */
  const setSelectedQuery = (query: string) => {
    if (!selectedAql) return;
    if (isDraftSelected) setDraftAql((current) => (current ? { ...current, query } : current));
    else setAql((current) => current.map((item) => (item.id === selectedAql.id ? { ...item, query } : item)));
  };
  const discardAqlChanges = () => {
    if (!originalSelectedAql) return;
    setAql((current) => current.map((item) => (item.id === originalSelectedAql.id ? { ...originalSelectedAql } : item)));
    setNotice(''); setError('');
  };
  const applyAlias = (column: AqlSelectColumn, raw: string) => {
    if (!selectedAql) return;
    const alias = raw.trim();
    if (!alias || alias === column.alias) { setAliasEdit(null); return; }
    try {
      setSelectedQuery(setAqlSelectColumnAlias(selectedAql.query, column.index, alias));
      // Mappings that pointed at the old name follow the column to its new alias.
      const follow = (value?: string) => (value === column.key ? alias : value);
      setEditor((current) => ({ ...current, configuration: { ...current.configuration, valueColumn: follow(current.configuration.valueColumn), labelColumn: follow(current.configuration.labelColumn), timeColumn: follow(current.configuration.timeColumn), ...(current.configuration.actions ? { actions: { ...current.configuration.actions, referenceColumn: follow(current.configuration.actions.referenceColumn) } } : {}) } }));
      setAliasEdit(null);
      setError('');
      setNotice(isDraftSelected ? t('Alias „{alias}“ gesetzt. Die AQL wird beim Speichern als Stored Query angelegt.', { alias }) : t('Alias „{alias}“ gesetzt. Beim Speichern wird eine neue Version von {qualifiedName} auf EHRbase angelegt.', { alias, qualifiedName: qualifiedName(selectedAql) }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Alias konnte nicht gesetzt werden.')); }
  };
  const patch = (next: Partial<Widget>) => setEditor((current) => ({ ...current, ...next }));
  const config = (next: Partial<Widget['configuration']>) => setEditor((current) => ({ ...current, configuration: { ...current.configuration, ...next } }));
  /** One column per role: clicking the active role again clears it. */
  const toggleRole = (role: Role, key: string) => config({ [role]: editor.configuration[role] === key ? undefined : key });
  const setRange = (key: keyof Range, raw: string) => {
    const next = { ...(editor.configuration.referenceRange || {}) };
    if (!raw.trim()) delete next[key]; else next[key] = Number(raw);
    config({ referenceRange: Object.keys(next).length ? next : undefined });
  };
  /** Switching what is being edited must not silently throw away unsaved work. */
  const openEditor = (next: Editable) => {
    if (saving) return;
    const change = () => {
      if (aqlChanged) discardAqlChanges();
      setEditor(next); setSavedSnapshot(snapshot(next)); setError(''); setNotice(''); setPreviewData({}); setShowQuery(false);
    };
    if (dirty && leave) leave(change); else change();
  };
  const createDraftAql = () => {
    // Only a local draft: nothing reaches EHRbase until Speichern.
    const safePkg = sanitizeName(editor.configuration.packageName || 'custom', 'pkg');
    const safeName = sanitizeName(editor.name || 'widget', 'w') + '-' + Date.now().toString().slice(-4);
    setDraftAql({ id: DRAFT_AQL_ID, packageName: safePkg, name: safeName, description: t('Eigene AQL für Widget'), query: 'SELECT e/ehr_id/value AS ehr_id FROM EHR e[ehr_id/value = $ehrId]', enabled: true });
    patch({ aqlFunctionId: DRAFT_AQL_ID, configuration: { ...editor.configuration, ...resetColumns() } });
    setShowQuery(true);
    setNotice(t('Neue AQL als Entwurf angelegt. Sie wird erst beim Speichern als Stored Query auf EHRbase definiert.')); setError('');
  };
  const save = async () => {
    setSaving(true);
    try {
      const widgetId = 'id' in editor ? editor.id : undefined;
      let aqlFunctionId = editor.aqlFunctionId;
      let aqlNotice = '';
      if (isDraftSelected && draftAql) {
        // First (and only) moment an "Eigene AQL" becomes a stored query on EHRbase.
        const created = await request<Aql>('/functions/aql', { method: 'POST', body: JSON.stringify({ packageName: draftAql.packageName, name: draftAql.name, description: draftAql.description, query: draftAql.query, enabled: true }) });
        aqlFunctionId = created.id;
        // From here on it is a real stored query - a retry after a failing widget save must not define it again.
        setDraftAql(null); setAql((current) => [...current, created]); setOriginalAql((current) => [...current, created]);
        setEditor((current) => ({ ...current, aqlFunctionId: created.id }));
        aqlNotice = t(' Stored Query {qualifiedName} auf EHRbase angelegt (v{ehrbaseVersion}).', { qualifiedName: qualifiedName(created), ehrbaseVersion: created.ehrbaseVersion ?? '?' });
      } else if (selectedAql && aqlChanged) {
        const qualified = qualifiedName(selectedAql);
        if (!await ask(t('Neue Version von {qualified} auf EHRbase anlegen?\n\nAlle, die diese Stored Query nutzen, bekommen ab dann die geänderte Version (z. B. neue Spaltennamen).', { qualified }), t('Version anlegen'))) return;
        // Keep the EHRbase name exactly as listed (e.g. "org.example::mappings_base_diagnosis"):
        // it identifies the stored query, and the API refuses any rename of an existing one.
        const updated = await request<Aql>(`/functions/aql/${selectedAql.id}`, { method: 'PUT', body: JSON.stringify(selectedAql) });
        aqlNotice = t(' Neue Version von {qualified} auf EHRbase angelegt (v{ehrbaseVersion}).', { qualified, ehrbaseVersion: updated.ehrbaseVersion ?? '?' });
      }
      const saved = await request<Widget>(`/widgets${widgetId ? `/${widgetId}` : ''}`, { method: widgetId ? 'PUT' : 'POST', body: JSON.stringify({ ...editor, aqlFunctionId }) });
      await load(); setEditor(saved); setSavedSnapshot(snapshot(saved)); setNotice(t('Widget gespeichert.{aqlNotice}', { aqlNotice })); setError('');
      // The point of saving while building a widget is to see it with data - refresh the preview right away.
      if (previewPatientId.trim()) void runPreview(saved.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.')); } finally { setSaving(false); }
  };
  const remove = async () => {
    if (!('id' in editor)) return;
    if (!await ask(t('Widget „{name}“ löschen?', { name: editor.name }), t('Löschen'))) return;
    setSaving(true);
    try { await request(`/widgets/${editor.id}`, { method: 'DELETE' }); await load(); const next = empty(); setEditor(next); setSavedSnapshot(snapshot(next)); setPreviewData({}); setNotice(t('Widget gelöscht.')); } catch (reason) { setError(reason instanceof Error ? reason.message : t('Löschen fehlgeschlagen.')); }
    finally { setSaving(false); }
  };
  const addPackage = () => {
    const name = newPackageName.trim();
    if (name) setDraftPackages((prev) => Array.from(new Set([...prev, name])));
    setNewPackageName(''); setIsCreatingPackage(false);
  };

  const customPackages = useMemo(() => {
    const list = Array.from(new Set([...draftPackages, ...widgets.map((w) => w.configuration.packageName).filter(Boolean)])) as string[];
    return list.length ? list : [DEFAULT_PACKAGE];
  }, [draftPackages, widgets]);
  const pluginPackages = packages.filter((p) => !p.id.startsWith('watehr:custom-widgets'));
  const widgetNeedle = widgetFilter.trim().toLowerCase();
  const visibleColumns = columnFilter.trim() ? columns.filter((column) => `${column.key} ${column.expression}`.toLowerCase().includes(columnFilter.trim().toLowerCase())) : columns;
  const displayIcon = (display: Display) => DISPLAYS.find((item) => item.id === display)?.icon || BarChart3;
  const editorId = 'id' in editor ? editor.id : undefined;

  const previewPanel = (
        <aside className="wa-preview">
          <div className="wa-preview-head"><span className="wa-step-number">5</span><div><h2>{t('Vorschau')}</h2><span>{t('Live-Daten eines Testpatienten')}</span></div></div>
          <label className="wa-field">{t('Test-Patient')}
            <select className="form-input" value={previewPatients.find((item) => item.patientId === previewPatientId)?.id || ''} onChange={(event) => {
              const selected = previewPatients.find((item) => item.id === event.target.value);
              if (selected) { setPreviewPatientId(selected.patientId); setPreviewNamespace(selected.patientNamespace || selected.namespace || ''); setPreviewEhrId(selected.ehrId || ''); }
            }}>
              <option value="">{t('Patient wählen…')}</option>
              {previewPatients.map((item) => <option key={item.id} value={item.id}>{[item.lastName, item.firstName].filter(Boolean).join(', ') || item.patientId} · {item.patientId}</option>)}
            </select>
          </label>
          <details className="wa-preview-advanced">
            <summary>{t('Patient-ID, Namespace oder EHR-ID manuell')}</summary>
            <label className="wa-field">{t('Patient-ID')}<input className="form-input" value={previewPatientId} onChange={(event) => setPreviewPatientId(event.target.value)} /></label>
            <label className="wa-field">Namespace<input className="form-input" value={previewNamespace} onChange={(event) => setPreviewNamespace(event.target.value)} /></label>
            <label className="wa-field">{t('Abweichende EHR-ID')}<input className="form-input" value={previewEhrId} onChange={(event) => setPreviewEhrId(event.target.value)} placeholder={t('nur falls kein lokaler Patient')} /></label>
          </details>
          {editorId
            ? <button className="btn btn-secondary wa-preview-run" onClick={() => void runPreview(editorId)} disabled={previewData.loading}><RefreshCw size={15} className={previewData.loading ? 'wa-spin' : ''} /> {previewData.loading ? t('Lädt…') : dirty ? t('Gespeicherten Stand laden') : t('Vorschau laden')}</button>
            : <div className="wa-empty">{t('Nach dem ersten Speichern erscheint hier die Vorschau mit echten Daten.')}</div>}
          {editorId && dirty && <small className="wa-preview-note">{t('Die Vorschau zeigt den zuletzt gespeicherten Stand.')}</small>}
          {(previewData.rows || previewData.error || previewData.loading) && <div className="wa-preview-card"><WidgetDataCard block={toPreviewBlock(editor)} state={previewData} /></div>}
        </aside>
  );

  return <div className="wa-page">
    {dialog}
    <aside className="wa-sidebar">
      <div className="wa-sidebar-head">
        <div><h1>Widgets</h1><p>{t('Klinische Datenkarten aus EHRbase Stored Queries')}</p></div>
        <button className="btn wa-btn-sm" onClick={() => openEditor(empty(editor.configuration.packageName))}><Plus size={15} /> {t('Neu')}</button>
      </div>
      <label className="wa-search"><Search size={14} /><input placeholder={t('Widgets suchen…')} value={widgetFilter} onChange={(event) => setWidgetFilter(event.target.value)} /></label>
      <div className="wa-sidebar-scroll">
        {customPackages.map((pkg) => {
          const list = widgets.filter((w) => (w.configuration.packageName || DEFAULT_PACKAGE) === pkg && (!widgetNeedle || w.name.toLowerCase().includes(widgetNeedle)));
          return <div key={pkg} className="wa-package">
            <div className="wa-package-head"><span>{pkg}</span><button className="wa-icon-btn" title={t('Widget in „{pkg}“ anlegen', { pkg })} aria-label={t('Widget in {pkg} anlegen', { pkg })} onClick={() => openEditor(empty(pkg === DEFAULT_PACKAGE ? undefined : pkg))}><Plus size={14} /></button></div>
            {list.length === 0 && <div className="wa-package-empty">{widgetNeedle ? t('Kein Treffer') : t('Noch keine Widgets')}</div>}
            {list.map((widget) => { const Icon = displayIcon(widget.configuration.display); return <button key={widget.id} className={`wa-widget-item${widget.id === editorId ? ' is-active' : ''}`} onClick={() => openEditor(widget)}>
              <Icon size={15} /><span className="wa-widget-name">{widget.name}</span>{!widget.enabled && <span className="wa-tag">{t('inaktiv')}</span>}
            </button>; })}
          </div>;
        })}
        {isCreatingPackage
          ? <div className="wa-new-package"><input autoFocus className="form-input" placeholder={t('Paketname')} value={newPackageName} onChange={(e) => setNewPackageName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addPackage(); else if (e.key === 'Escape') setIsCreatingPackage(false); }} /><button className="wa-icon-btn" aria-label={t('Paket anlegen')} onClick={addPackage}><Check size={15} /></button><button className="wa-icon-btn" aria-label={t('Abbrechen')} onClick={() => setIsCreatingPackage(false)}><X size={15} /></button></div>
          : <button className="wa-link-btn" onClick={() => setIsCreatingPackage(true)}><Plus size={14} /> {t('Paket anlegen')}</button>}
        {pluginPackages.length > 0 && <details className="wa-plugin-packages">
          <summary>{t('Plugin-Pakete (')}{pluginPackages.length})</summary>
          {pluginPackages.map((widgetPackage) => <div key={widgetPackage.id} className="wa-package"><div className="wa-package-head"><span>{widgetPackage.label}</span></div>{widgetPackage.widgets.map((widget) => { const linkedAql = widget.aqlFunctionId ? aql.find((item) => item.id === widget.aqlFunctionId) : undefined; const reference = widget.aqlFunction ? `${widget.aqlFunction.packageName}::${widget.aqlFunction.name}` : linkedAql ? qualifiedName(linkedAql) : t('gespeicherte AQL'); return <div key={widget.id} className={`wa-plugin-widget${widget.available ? '' : ' is-unavailable'}`} title={reference}>{widget.title}</div>; })}</div>)}
        </details>}
      </div>
    </aside>

    <div className="wa-workspace">
      <div className="wa-toolbar">
        <div className="wa-toolbar-main">
          <div className="wa-breadcrumb">{editor.configuration.packageName || DEFAULT_PACKAGE}<span className={`wa-status ${!isSaved ? 'is-new' : dirty ? 'is-dirty' : 'is-saved'}`}>{!isSaved ? t('Neu') : dirty ? t('Ungespeicherte Änderungen') : t('Gespeichert')}</span></div>
          <input className="wa-title-input" aria-label={t('Widget-Name')} value={editor.name} placeholder={t('Widget-Name')} onChange={(event) => patch({ name: event.target.value })} />
          <input className="wa-desc-input" aria-label={t('Beschreibung')} value={editor.description} placeholder={t('Beschreibung hinzufügen…')} onChange={(event) => patch({ description: event.target.value })} />
        </div>
        <div className="wa-toolbar-actions">
          <label className="wa-switch" title={t('Nur aktive Widgets stehen in Compositions zur Verfügung')}><input type="checkbox" checked={editor.enabled} onChange={(event) => patch({ enabled: event.target.checked })} /><span className="wa-switch-track" /><span>{t('Aktiv')}</span></label>
          {isSaved && <button className="wa-icon-btn wa-danger" title={t('Widget löschen')} aria-label={t('Widget löschen')} onClick={() => void remove()}><Trash2 size={16} /></button>}
          <button className="btn" disabled={saving || !editor.aqlFunctionId || Boolean(actionProblem) || (isSaved && !dirty)} onClick={() => void save()}><Save size={15} /> {saving ? t('Speichert…') : t('Speichern')}</button>
        </div>
      </div>
      {(error || notice) && <div className={`wa-banner ${error ? 'is-error' : 'is-success'}`} role={error ? 'alert' : 'status'}>{error ? <AlertTriangle size={16} /> : <Check size={16} />}<span>{error || notice}</span><button className="wa-icon-btn" aria-label={t('Meldung schließen')} onClick={() => { setError(''); setNotice(''); }}><X size={14} /></button></div>}

      <div className="wa-columns">
        <div className="wa-steps">
          <Step number={1} title={t('Datenquelle')} hint={t('Stored Query von EHRbase, die das Widget pro Patient ausführt.')}>
            <AqlPicker items={aql} draft={draftAql} value={editor.aqlFunctionId} onCreateDraft={createDraftAql}
              onSelect={(id) => patch({ aqlFunctionId: id, configuration: { ...editor.configuration, ...resetColumns(aql.find((item) => item.id === id)?.query) } })} />
            {selectedAql && <div className="wa-source-meta">
              {isDraftSelected && draftAql
                ? <div className="wa-draft-name"><input aria-label={t('AQL-Namespace')} className="form-input" value={draftAql.packageName} onChange={(event) => setDraftAql({ ...draftAql, packageName: event.target.value.trim() })} /><span>::</span><input aria-label={t('AQL-Name')} className="form-input" value={draftAql.name} onChange={(event) => setDraftAql({ ...draftAql, name: event.target.value.trim() })} /></div>
                : <>{selectedAql.ehrbaseVersion && <span className="wa-tag">v{selectedAql.ehrbaseVersion}</span>}<span className="wa-tag">{columns.length === 1 ? t('1 Spalte') : t('{count} Spalten', { count: columns.length })}</span>{aqlChanged && <span className="wa-tag wa-tag-amber">{t('geändert · Speichern legt neue Version an')}</span>}</>}
              <span className="wa-spacer" />
              {aqlChanged && <button className="wa-link-btn" onClick={discardAqlChanges}><Undo2 size={14} /> {t('Änderungen verwerfen')}</button>}
              <button className="wa-link-btn" onClick={() => setShowQuery((current) => !current)}><Code2 size={14} /> {showQuery ? t('AQL ausblenden') : t('AQL anzeigen')}</button>
            </div>}
            {selectedAql && showQuery && <textarea className="wa-code" spellCheck={false} aria-label="AQL" value={selectedAql.query} onChange={(event) => setSelectedQuery(event.target.value)} />}
          </Step>

          <Step number={2} title={t('Spalten zuordnen')} hint={t('Wähle pro Rolle die passende Ergebnisspalte.')}
            aside={columns.length > 8 && <label className="wa-search wa-search-sm"><Search size={13} /><input placeholder={t('Spalte filtern')} value={columnFilter} onChange={(event) => setColumnFilter(event.target.value)} /></label>}>
            {!selectedAql && <div className="wa-empty">{t('Erst eine Datenquelle wählen – dann erscheinen hier ihre Spalten.')}</div>}
            {selectedAql && !columns.length && <div className="wa-empty is-warning">{t('In dieser AQL wurde keine SELECT-Liste erkannt.')}</div>}
            {columns.length > 0 && <>
              <div className="wa-mapping-summary">{ROLES.map((role) => <div key={role.id} className={`wa-mapping-slot${editor.configuration[role.id] ? ' is-set' : ''}`} title={role.hint}><span>{role.label}</span><code>{editor.configuration[role.id] || '—'}</code></div>)}</div>
              {missingMappings.length > 0 && <div className="wa-empty is-warning"><AlertTriangle size={14} /> {missingMappings.map((role) => `${role.label}: „${editor.configuration[role.id]}“`).join(', ')} {t('gibt es in dieser AQL nicht.')}</div>}
              <div className="wa-column-table" role="table" aria-label={t('AQL-Ergebnisspalten')}>
                {visibleColumns.map((column) => {
                  const editing = aliasEdit?.index === column.index;
                  return <div key={column.index} role="row" className={`wa-column-row${ROLES.some((role) => editor.configuration[role.id] === column.key) ? ' is-mapped' : ''}`}>
                    <div className="wa-column-name" role="cell">
                      {editing
                        ? <input autoFocus className="wa-alias-input" aria-label={t('Alias für Spalte {key}', { key: column.key })} placeholder="alias" value={aliasEdit.value} onChange={(event) => setAliasEdit({ index: column.index, value: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyAlias(column, aliasEdit.value); } else if (event.key === 'Escape') setAliasEdit(null); }} onFocus={(event) => event.target.select()} onBlur={() => setAliasEdit(null)} />
                        : <><code className={column.alias ? 'wa-key' : 'wa-key is-technical'}>{column.key}</code>{!column.alias && <span className="wa-technical-hint" title={t('EHRbase benennt Spalten ohne Alias nach ihrer Position. Ändert sich die SELECT-Liste, verschiebt sich der Name.')}>{t('technisch')}</span>}
                          <button className="wa-icon-btn wa-alias-btn" title={column.alias ? t('Alias ändern') : t('Alias vergeben')} aria-label={t('{value} für {key}', { value: column.alias ? t('Alias ändern') : t('Alias vergeben'), key: column.key })} onClick={() => setAliasEdit({ index: column.index, value: column.alias || '' })}><Pencil size={13} /></button></>}
                    </div>
                    <div className="wa-column-expr" role="cell" title={column.expression}>{column.expression}</div>
                    <div className="wa-roles" role="cell">{ROLES.map((role) => { const active = editor.configuration[role.id] === column.key; return <button key={role.id} className={`wa-role${active ? ' is-active' : ''}`} aria-pressed={active} aria-label={active ? t('{label} entfernen ({key})', { label: role.label, key: column.key }) : t('{key} als {label} verwenden', { key: column.key, label: role.label })} title={active ? t('{label} entfernen', { label: role.label }) : t('Als {label} verwenden', { label: role.label })} onMouseDown={(event) => event.preventDefault()} onClick={() => toggleRole(role.id, column.key)}>{role.label}</button>; })}</div>
                  </div>;
                })}
                {!visibleColumns.length && <div className="wa-empty">{t('Keine Spalte passt zu „')}{columnFilter}{t('“.')}</div>}
              </div>
            </>}
          </Step>

          <Step number={3} title={t('Darstellung')}>
            <div className="wa-display-grid">{DISPLAYS.map(({ id, label, icon: Icon }) => <button key={id} className={`wa-display${editor.configuration.display === id ? ' is-active' : ''}`} aria-pressed={editor.configuration.display === id} onClick={() => config({ display: id })}><Icon size={20} /><span>{label}</span></button>)}</div>
            <div className="wa-settings-row">
              <label className="wa-field wa-field-sm">{t('Max. Zeilen')}<input className="form-input" type="number" min="1" max="1000" value={editor.configuration.limit || 100} onChange={(event) => config({ limit: Number(event.target.value) || 100 })} /></label>
              {RANGE_DISPLAYS.includes(editor.configuration.display) && <div className="wa-range" role="group" aria-label={t('Referenzbereich')}>
                <div className="wa-range-label">{t('Referenzbereich')} <small>optional</small></div>
                <label className="wa-field">{t('Normal von')}<input className="form-input" type="number" value={editor.configuration.referenceRange?.min ?? ''} onChange={(event) => setRange('min', event.target.value)} /></label>
                <label className="wa-field">{t('bis')}<input className="form-input" type="number" value={editor.configuration.referenceRange?.max ?? ''} onChange={(event) => setRange('max', event.target.value)} /></label>
                <label className="wa-field wa-field-critical">{t('Kritisch unter')}<input className="form-input" type="number" value={editor.configuration.referenceRange?.criticalLow ?? ''} onChange={(event) => setRange('criticalLow', event.target.value)} /></label>
                <label className="wa-field wa-field-critical">{t('Kritisch über')}<input className="form-input" type="number" value={editor.configuration.referenceRange?.criticalHigh ?? ''} onChange={(event) => setRange('criticalHigh', event.target.value)} /></label>
              </div>}
            </div>
          </Step>

          <Step number={4} title={t('Aktionen')} hint={t('Optional. Öffnet Dokumente dieses Widgets in dem Formular, in dem es liegt. Neues und Geändertes wird gemeinsam mit dem Formular gespeichert.')}>
            <div className="wa-actions" role="group" aria-label={t('Aktionen')}>
              {ACTIONS.map(({ id, label, hint }) => <label key={id} className="wa-action"><input type="checkbox" checked={Boolean(actions?.[id])} onChange={(event) => setActions(id === 'take' ? { take: event.target.checked ? { formId: '', fields: [] } : undefined } : { [id]: event.target.checked })} /><span><strong>{label}</strong><small>{hint}</small></span></label>)}
            </div>
            {(actions?.create || rowActions) && <div className="wa-settings-row">
              <label className="wa-field wa-field-grow">{t('Formular der Dokumente')}
                <select className="form-input" value={targetForm?.id || ''} onChange={(event) => setActions({ formId: event.target.value || undefined })}>
                  <option value="">{t('Formularteil wählen…')}</option>
                  {publishedForms.map((form) => <option key={form.id} value={form.id}>{form.name} · {form.version}</option>)}
                </select>
              </label>
              {rowActions && <label className="wa-field wa-field-grow">{t('Dokument-UID')}
                <select className="form-input" value={actions?.referenceColumn && columnKeys.includes(actions.referenceColumn) ? actions.referenceColumn : ''} onChange={(event) => setActions({ referenceColumn: event.target.value || undefined })}>
                  <option value="">{t('Spalte wählen…')}</option>
                  {columns.map((column) => <option key={column.index} value={column.key}>{column.key} · {column.expression}</option>)}
                </select>
              </label>}
            </div>}
            {actions?.formId && !targetForm && sectionForms.length > 0 && (actions.create || rowActions) && <div className="wa-empty is-warning"><AlertTriangle size={14} /> {t('Das Formular der Dokumente ist nicht veröffentlicht. Bis dahin sind die Aktionen gesperrt.')}</div>}
            {actions?.take && <WidgetTakeEditor sourceId={targetForm?.id} targetId={takeForm?.id} forms={publishedForms} take={actions.take}
              loadForm={(id) => request<{ canonical_json: CanonicalForm }>(`/forms/${encodeURIComponent(id)}`)} onChange={(take) => setActions({ take })} />}
            {actions?.take?.formId && !takeForm && sectionForms.length > 0 && <div className="wa-empty is-warning"><AlertTriangle size={14} /> {t('Das Formular, in das übernommen wird, ist nicht veröffentlicht. Bis dahin bleibt Übernehmen gesperrt.')}</div>}
            {actionProblem && <div className="wa-empty is-warning"><AlertTriangle size={14} /> {actionProblem}</div>}
          </Step>
          {previewPanel}
        </div>

        {previewPanel}
      </div>
    </div>
  </div>;
}
