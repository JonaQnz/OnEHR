import { useDraftGuard } from '../hooks/useDraftGuard';
import { forwardRef, useId, useImperativeHandle, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { inReadersLanguage } from '../integration/formLanguage';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  History,
  Loader2,
  Save,
  Undo2,
  XCircle,
} from 'lucide-react';
import { currentLocale, collectRuntimeFields, comparableRuntimeValues, FORM_LAUNCH_PROTOCOL_VERSION, summarizeRuntimeValues, isBlockingIssue, type FormDefinitionV1, type FormEmbedEventName, type RuntimeValues, type FormSessionRuntimeContext, type FormSessionLifecycleState, type FormSessionChangeType, type SaveState, type CompositionVersion, t } from 'core';
import FormRuntime, { type FormRuntimeHandle } from '../components/FormRuntime';
import PluginHost from '../components/PluginHost';
import PluginViews from '../components/PluginViews';
import { VersionConflictDialog } from '../components/VersionConflictDialog';
import CompositionHistoryPanel from '../components/CompositionHistoryPanel';
import HistoricalVersionView from '../components/HistoricalVersionView';
import CompositionDiffView from '../components/CompositionDiffView';
import { useDebugMode } from '../hooks/useDebugMode';
import './clinicalRuntime.css';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

const API = API_BASE_URL;

interface SessionRecord {
  id: string;
  formId: string;
  mode: 'create' | 'edit' | 'view' | 'prefill';
  patientId: string;
  patientNamespace?: string;
  ehrId?: string;
  status: 'draft' | 'in_progress' | 'ready' | 'submitted' | 'failed' | 'cancelled';
  values: RuntimeValues;
  runtimeContext: FormSessionRuntimeContext;
  revision: number;
  validation?: ValidationIssue[];
  providerReference?: string;
  draftReference?: string;
  baseVersionUid?: string;
  lifecycleState: FormSessionLifecycleState;
  lifecycleConfirmed: boolean;
  changeType?: FormSessionChangeType;
  changeDescription?: string;
}

interface ProviderResult {
  providerId: string;
  reference?: string;
  metadata?: {
    ehrId?: string;
    templateId?: string;
  };
}

interface FormResponse {
  id: string;
  /** The stable lineage anchor this specific version was published under -
   * see the ownership check in the bootstrap effect below for why this
   * matters: a session's own `formId` is fixed at attach time, but
   * /forms/parent/:id/latest-published can start resolving to a newer
   * sibling version (a different `id`, same `parent_id`) the moment anyone
   * publishes a fresh edit from the Designer - without this, an
   * already-attached session would wrongly look like it "doesn't belong"
   * to its own form the instant that happens. */
  parent_id?: string;
  canonical_json: FormDefinitionV1;
  name: string;
  version: string;
}

interface ValidationIssue {
  severity?: 'info' | 'warning' | 'error';
  code?: string;
  path?: string;
  message: string;
}

class RequestError extends Error {
  code?: string;
  messages?: ValidationIssue[];
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...options,
    credentials: 'include',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new RequestError(body.error || `Request failed (${response.status})`);
    if (typeof body.code === 'string') error.code = body.code;
    if (Array.isArray(body.messages)) error.messages = body.messages;
    throw error;
  }
  return body as T;
}

type Tone = 'neutral' | 'positive' | 'warning' | 'error';

// The Composition host serializes fieldLabelOverrides as a JSON object in
// the `?fieldLabelOverrides=` query param (see formLaunchService.ts). Malformed
// or absent input silently falls back to no overrides rather than breaking
// the embedded form - this is a cosmetic feature, never worth failing render for.
function parseFieldLabelOverrides(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

// Plain clinical-language status - never the raw lifecycle_state/saveState
// codes. Deliberately not a form-field component's concern (state-poor
// components per the architecture principle); this is the editing session's
// own status area.
function clinicalStatusLabel(session: SessionRecord | null, saveState: SaveState): { text: string; tone: Tone } {
  if (!session) return { text: '', tone: 'neutral' };
  if (session.lifecycleState === 'deleted') return { text: t('Dokument zurückgezogen'), tone: 'warning' };
  if (session.mode === 'view') return { text: t('Nur lesen'), tone: 'neutral' };
  if (saveState === 'saving') return { text: t('Speichert…'), tone: 'neutral' };
  if (saveState === 'conflict') return { text: t('Konflikt: Eine neuere Version liegt bereits vor'), tone: 'error' };
  if (saveState === 'error') return { text: t('Speichern fehlgeschlagen'), tone: 'error' };
  if (session.lifecycleState === 'complete' && session.status === 'submitted' && saveState !== 'dirty') return { text: t('Finalisiert'), tone: 'positive' };
  if (saveState === 'dirty') return { text: t('Ungespeicherte Änderungen'), tone: 'warning' };
  if (saveState === 'saved' || session.lifecycleState === 'incomplete') return { text: t('Entwurf gespeichert'), tone: 'neutral' };
  return { text: t('Entwurf'), tone: 'neutral' };
}

const TONE_COLORS: Record<Tone, { bg: string; fg: string; border: string }> = {
  neutral: { bg: 'var(--bg-sidebar, #f1f5f9)', fg: 'var(--text-muted, #475569)', border: 'var(--border, #e2e8f0)' },
  positive: { bg: 'var(--success-light, #d1fae5)', fg: 'var(--success-hover, #059669)', border: '#bbf7d0' },
  warning: { bg: 'var(--warning-light, #fef3c7)', fg: '#92400e', border: '#fde68a' },
  error: { bg: 'var(--danger-light, #fee2e2)', fg: 'var(--danger-hover, #dc2626)', border: '#fecaca' },
};

function ToneIcon({ tone, saveState, size = 15 }: { tone: Tone; saveState: SaveState; size?: number }) {
  if (saveState === 'saving') return <Loader2 size={size} className="lf-spin" />;
  if (tone === 'positive') return <CheckCircle2 size={size} />;
  if (tone === 'error') return <XCircle size={size} />;
  if (tone === 'warning') return <AlertTriangle size={size} />;
  return <FileText size={size} />;
}

function StatusPill({ tone, text, saveState }: { tone: Tone; text: string; saveState: SaveState }) {
  const colors = TONE_COLORS[tone];
  return (
    <span role="status" style={{
      display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: colors.fg,
      fontSize: '0.82rem', fontWeight: 600, whiteSpace: 'nowrap',
    }}>
      <ToneIcon tone={tone} saveState={saveState} size={14} />
      {text}
    </span>
  );
}

function AlertCard({ tone, title, children, actions }: { tone: Tone; title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  const colors = TONE_COLORS[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} style={{
      display: 'flex', gap: '0.75rem', padding: '1rem 1.1rem', marginBottom: '1rem',
      background: colors.bg, color: colors.fg, borderRadius: 10,
      border: `1px solid ${colors.border}`, borderLeft: `4px solid ${colors.fg}`,
    }}>
      <div style={{ paddingTop: '0.1rem', flexShrink: 0 }}><ToneIcon tone={tone} saveState="idle" size={19} /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ display: 'block', fontSize: '0.95rem' }}>{title}</strong>
        {children && <div style={{ marginTop: '0.35rem', fontSize: '0.87rem', lineHeight: 1.5 }}>{children}</div>}
        {actions && <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>{actions}</div>}
      </div>
    </div>
  );
}

function Modal({ children, maxWidth = 440 }: { children: React.ReactNode; maxWidth?: number }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
      <div className="card" style={{ width: '100%', maxWidth, boxShadow: 'var(--shadow-lg, 0 10px 25px -5px rgba(0,0,0,0.2))', margin: 0 }}>
        {children}
      </div>
    </div>
  );
}

export default function LiveForm() {
  const { parentId } = useParams();
  const [params] = useSearchParams();
  return <LiveSession key={parentId + '?' + params.toString()} parentId={parentId} searchParams={params} />;
}

export interface SectionHandle {
  snapshot(): { id: string; revision: number } | null;
  validate(): Promise<void>;
  prepare(): Promise<void>;
  /** withPreset: also store displayed defaults and prefill nobody edited. */
  flush(finalize?: boolean, withPreset?: boolean): Promise<void>;
  refresh(): Promise<void>;
  setField(name: string, value: unknown): boolean;
  /** One line naming the document by its current values. */
  summary(): string;
  /** Lets the user reconcile the section with a document changed elsewhere. */
  resolveConflict(): Promise<void>;
}

interface LiveSessionProps {
  parentId?: string;
  searchParams: URLSearchParams;
  onDirty?: (dirty: boolean) => void;
  /** Without an existing document, leave the section empty and read-only. */
  requiresDocument?: boolean;
  onConflictResolved?: () => void;
}

interface Conflict {
  /** The own input when the comparison was opened. Kept, because new values
   * would reset what the user has decided so far. */
  mine: RuntimeValues;
  values: RuntimeValues;
  base?: RuntimeValues;
  author?: string;
  /** The document version shown; without it the session itself was changed. */
  reference?: string;
  revision: number;
}

// Internal sections share React context with the dashboard. Only the public
// embed route communicates with a parent window.
export const LiveSession = forwardRef<SectionHandle, LiveSessionProps>(function LiveSession({
  parentId, searchParams, onDirty, requiresDocument, onConflictResolved,
}, ref) {
  const inline = Boolean(onDirty);
  const instanceId = useId();
  const [debugMode] = useDebugMode();
  const navigate = useNavigate();

  const [form, setForm] = useState<FormResponse | null>(null);
  useDocumentTitle(form?.name || 'Form', { skip: inline });
  const [session, setSession] = useState<SessionRecord | null>(null);
  // Only an explicit load can replace the editor's inputs. Acknowledging a
  // save updates the revision independently of edits made during the request.
  const [editorSource, setEditorSource] = useState<SessionRecord | null>(null);
  const sessionRef = useRef<SessionRecord | null>(null);
  const acceptSession = (next: SessionRecord) => {
    sessionRef.current = next;
    setSession(next);
  };
  // The CDR answered and has no such document - unlike a failed load.
  const [noExistingData, setNoExistingData] = useState(false);
  const [newerVersion, setNewerVersion] = useState(false);
  const locked = Boolean(requiresDocument && noExistingData);
  /** The document is finalized: from now on the form shows what was stored. Its script goes on running. */
  const showFinal = (stored: SessionRecord) => flushSync(() => {
    setEditorSource((current) => ({ ...stored, ...(current ? { runtimeContext: current.runtimeContext } : {}) }));
    setSubmitted(true);
  });
  const [draftValues, setDraftValues] = useState<RuntimeValues>({});
  // Connection-wide autosave fallback (Configurable Settings roadmap) - a
  // form's own settings.runtime.autosaveEnabled/autosaveDebounceMs win when
  // set; this is only what applies to forms that don't set anything, so a
  // fetch failure just keeps this app's original built-in default (autosave
  // on, 2500ms) rather than blocking the form on a non-essential value.
  const [runtimeDefaults, setRuntimeDefaults] = useState({ autosaveEnabledByDefault: true, autosaveDebounceMsDefault: 2500 });
  useEffect(() => { void request<typeof runtimeDefaults>('/config/runtime-defaults').then(setRuntimeDefaults).catch(() => {}); }, []);

  const isEmbedded = inline || Boolean(searchParams.get('hostOrigin'));
  const hostOrigin = useMemo(() => {
    const requested = searchParams.get('hostOrigin');
    if (!requested) return undefined;
    try { return new URL(requested).origin; } catch { return undefined; }
  }, [searchParams]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [sessionConflict, setSessionConflict] = useState(false);
  const conflictRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const runtimeRef = useRef<FormRuntimeHandle>(null);

  // --- Clinical Editing Layer: dirty tracking + save state (Epic 2) -------
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState('');
  const [lastSavedSignature, setLastSavedSignature] = useState('{}');
  const [validationIssues, setValidationIssues] = useState<ValidationIssue[] | null>(null);
  const savedSignature = useRef('{}');
  const acknowledge = (values: RuntimeValues) => {
    savedSignature.current = JSON.stringify(values);
    setLastSavedSignature(savedSignature.current);
  };
  const [changeType, setChangeType] = useState<FormSessionChangeType>('modification');
  const [changeDescription, setChangeDescription] = useState('');
  function restoreChange(record: SessionRecord) {
    setChangeType(record.changeType ?? 'modification');
    setChangeDescription(record.changeDescription ?? '');
  }
  const editingComplete = session?.mode === 'edit' && session.lifecycleState === 'complete' && !submitted;
  const change = editingComplete ? { changeType, changeDescription: changeDescription.trim() } : {};
  const changeDirty = editingComplete && (changeType !== (session.changeType ?? 'modification')
    || changeDescription.trim() !== (session.changeDescription ?? ''));
  const dirty = !submitted && session?.mode !== 'view' && (changeDirty || JSON.stringify(draftValues) !== lastSavedSignature);

  // FormRuntime adds a new form's default values and required rows to whatever
  // was loaded (see createInitialRuntimeValues). If we baselined dirty-tracking
  // off the raw server payload, those would immediately "differ" from that
  // baseline the moment the page opens, marking a never-touched form dirty and
  // autosaving something nobody entered. Set
  // this to true right before/while (re)loading a session; the next
  // onValuesChange call - FormRuntime's own settled post-merge state, not
  // the raw payload - becomes the real baseline instead.
  const baselinePendingRef = useRef(false);
  // FormRuntime's own onValuesChange effect depends on this callback's
  // identity (not just `values`) - an unmemoized inline function here would
  // hand it a brand-new reference on every LiveForm render, which would
  // re-fire that effect, which calls this, which re-renders LiveForm, which
  // creates yet another new reference... a guaranteed infinite render loop
  // (React's own "Maximum update depth exceeded") that never gives the
  // debounced autosave timer below a quiet moment to actually fire. useCallback
  // with an empty dependency array keeps this one function for the component's
  // whole lifetime - it only touches state setters and a ref, all stable.
  const handleValuesChange = useCallback((next: RuntimeValues) => {
    setDraftValues(next);
    if (baselinePendingRef.current) {
      baselinePendingRef.current = false;
      acknowledge(next);
    }
  }, []);

  // "Aus vorheriger Dokumentation übernehmen" (settings.reuse) - this
  // patient's own previously *submitted* entries of this exact Form
  // Section, offered as a dropdown so a clinician can 1:1 copy an earlier
  // entry into a fresh one instead of retyping it. Reuses the existing
  // GET /form-sessions?patientId=&formId= listing (already scoped to this
  // user by the backend) rather than a dedicated endpoint.
  interface PriorEntry { id: string; label: string; values: RuntimeValues; updatedAt?: string }
  const [priorEntries, setPriorEntries] = useState<PriorEntry[]>([]);
  const [priorSelection, setPriorSelection] = useState('');
  useEffect(() => {
    setPriorEntries([]);
    setPriorSelection('');
    if (!form?.canonical_json.settings?.reuse?.enabled || !session?.patientId) return;
    let cancelled = false;
    // parentFormId (not formId) so a prior entry submitted under an older
    // published version of this same Form Section still shows up here -
    // republishing mints a new Form.id every time, but it's still "the same
    // Form Section" for reuse purposes. Falls back to formId only for the
    // (real but rare) case of a Form somehow missing its own parent_id.
    const lineageId = form.parent_id || form.id;
    const query = new URLSearchParams({ patientId: session.patientId, parentFormId: lineageId });
    if (session.patientNamespace) query.set('patientNamespace', session.patientNamespace);
    request<Array<{ id: string; status: string; values: RuntimeValues; updatedAt?: string }>>(`/form-sessions?${query}`)
      .then((sessions) => {
        if (cancelled) return;
        const summaryFieldIds = form.canonical_json.settings?.reuse?.summaryFieldIds;
        const entries = sessions
          .filter((candidate) => candidate.status === 'submitted' && candidate.id !== session.id)
          .map((candidate) => ({ id: candidate.id, updatedAt: candidate.updatedAt, values: candidate.values, label: summarizeRuntimeValues(form.canonical_json, candidate.values, summaryFieldIds) || t('Eintrag vom {value}', { value: candidate.updatedAt ? new Date(candidate.updatedAt).toLocaleDateString(currentLocale()) : '?' }) }));
        setPriorEntries(entries);
      })
      .catch(() => { if (!cancelled) setPriorEntries([]); });
    return () => { cancelled = true; };
  }, [form?.id, form?.canonical_json.settings?.reuse, session?.patientId, session?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const applyPriorEntry = (entryId: string) => {
    const entry = priorEntries.find((candidate) => candidate.id === entryId);
    setPriorSelection('');
    if (!entry) return;
    runtimeRef.current?.applyValues(entry.values, 'user', true);
  };

  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);

  // Navigation guard: `pendingNav` holds the action to run once the user
  // resolves the "unsaved changes" choice (continue editing / save & leave /
  // discard & leave).
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null);

  // --- Epic 3: Version History, Audit & Semantic Diff ---------------------
  const [historyOpen, setHistoryOpen] = useState(false);
  const [openHistoricalVersion, setOpenHistoricalVersion] = useState<string | null>(null);
  const [compareVersions, setCompareVersions] = useState<{ from: string; to: string } | null>(null);
  // The current version's own audit metadata (composer/committer/
  // contribution/preceding version) - fetched lazily, only when the
  // inspector is actually expanded (§28/§29), not on every page load.
  const [currentVersionDetail, setCurrentVersionDetail] = useState<CompositionVersion | null>(null);
  useEffect(() => { setCurrentVersionDetail(null); }, [session?.providerReference]);

  const publishEmbedEvent = (event: FormEmbedEventName, formId: string, sessionId?: string, message?: string, height?: number, dirtyState?: boolean) => {
    if (inline || window.parent === window) return;
    let targetOrigin = window.location.origin;
    const requestedOrigin = searchParams.get('hostOrigin');
    if (requestedOrigin) {
      try { targetOrigin = new URL(requestedOrigin).origin; } catch { /* use same-origin fallback */ }
    }
    window.parent.postMessage({
      protocolVersion: FORM_LAUNCH_PROTOCOL_VERSION,
      event,
      formId,
      ...(sessionId ? { sessionId } : {}),
      ...(searchParams.get('launchId') ? { launchId: searchParams.get('launchId') } : {}),
      ...(message ? { message } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(dirtyState !== undefined ? { dirty: dirtyState } : {}),
    }, targetOrigin);
  };

  // Guards the session-bootstrap effect below against running twice for the
  // same launch - React 18 StrictMode deliberately double-invokes effects in
  // dev (mount -> cleanup -> mount), and this effect's async body has no
  // cancellation, so without this guard a single page load could fire two
  // independent `POST /form-sessions` calls back-to-back before either has
  // committed, defeating even the server's own reuse check and creating two
  // disconnected sessions for one visit.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const bootstrapKeyRef = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!parentId) return;
    const bootstrapKey = `${loadAttempt}:${parentId}?${searchParams.toString()}`;
    if (bootstrapKeyRef.current === bootstrapKey) return;
    bootstrapKeyRef.current = bootstrapKey;
    setError('');
    setLoading(true);

    const exactVersion = searchParams.get('exactVersion') === 'true';
    const launchSessionId = searchParams.get('sessionId');

    // A resumed session is tied to its original schema, even after republishing.
    const formPromise = launchSessionId
      ? request<SessionRecord>(`/form-sessions/${encodeURIComponent(launchSessionId)}`)
          .then(async current => ({
            current,
            formData: await request<FormResponse>(`/forms/${encodeURIComponent(current.formId)}`),
          }))
      : (exactVersion
          ? request<FormResponse>(`/forms/${encodeURIComponent(parentId)}`)
          : request<FormResponse>(`/forms/parent/${encodeURIComponent(parentId)}/latest-published`)
              .catch(() => request<FormResponse>(`/forms/${encodeURIComponent(parentId)}`)))
          .then((formData) => ({ formData, current: undefined as SessionRecord | undefined }));

    formPromise
      .then(async ({ formData, current }) => {
        if (!mounted.current) return;
        if (!current && !isEmbedded && formData.canonical_json.extensions?.['watehr.composition']) {
          navigate(`/compositions/${encodeURIComponent(formData.id)}?${searchParams}`, { replace: true });
          return;
        }
        setForm(inReadersLanguage(formData));

        const openSession = (record: SessionRecord) => {
          const patient = searchParams.get('patientId');
          if (patient && patient !== record.patientId && patient !== record.ehrId && launchSessionId) {
            throw new Error(t('Der Entwurf gehört zu einer anderen Patientenakte.'));
          }
          baselinePendingRef.current = true;
          acceptSession(record);
          restoreChange(record);
          setNoExistingData((record.mode === 'edit' || record.mode === 'view') && record.revision > 0
            && !record.providerReference && !record.draftReference && record.status !== 'submitted');
          setEditorSource(record);
          setDraftValues(record.values || {});
          acknowledge(record.values || {});
          setSubmitted(record.status === 'submitted');
          publishEmbedEvent('loaded', formData.id, record.id);
        };
        if (current) {
          openSession(current);
          return;
        }

        // Legacy direct-launch compatibility. New hosts use /form-launches.
        const patientId = searchParams.get('patientId') || searchParams.get('ehrId');
        const reference = searchParams.get('reference');
        const mode = searchParams.get('mode') || formData.canonical_json?.settings?.runtime?.defaultMode || 'create';

        if (patientId) {
          try {
            // The server itself now resumes this user's own still-open
            // edit/prefill session for the same form+patient(+composition)
            // instead of creating a disconnected duplicate - see
            // createFormSession()'s reuse lookup. No client-side pre-check
            // needed (and a client-side one racing this same decision would
            // only reintroduce the duplicate-session bug this replaces).
            const forceNew = searchParams.get('forceNew') === 'true';
            const compositionSessionId = searchParams.get('compositionSessionId');
            const blockId = searchParams.get('blockId');
            let current = await request<SessionRecord>('/form-sessions', {
              method: 'POST',
              body: JSON.stringify({
                formId: formData.id,
                patientId,
                patientNamespace: searchParams.get('patientNamespace') || undefined,
                mode,
                forceNew,
                ...(compositionSessionId && blockId ? { compositionContext: { compositionSessionId, blockId } } : {}),
                ...(reference ? { providerReference: reference } : {})
              }),
            });
            // revision 0 = genuinely fresh (never loaded/saved) - only then
            // is it safe to pull the provider's current data. A resumed
            // session (revision > 0) already has real values; reloading here
            // would silently overwrite whatever the user last saved.
            if (mode !== 'create' && current.revision === 0) {
              const submissionProviderId = formData.canonical_json?.settings?.submission?.providerId || 'ehrbase';
              const loadResult = await request<{ session: SessionRecord; provider?: { metadata?: { newerVersion?: boolean } } }>(`/form-sessions/${current.id}/provider/load`, {
                method: 'POST',
                body: JSON.stringify({ providerId: submissionProviderId })
              });
              current = loadResult.session;
              if (mounted.current) setNewerVersion(Boolean(loadResult.provider?.metadata?.newerVersion));
            }

            if (!mounted.current) return;
            openSession(current);
            // Refresh must resume this exact draft, even for create/forceNew.
            if (!isEmbedded && window.location.pathname.startsWith('/live/')) {
              const url = new URL(window.location.href);
              url.searchParams.set('sessionId', current.id);
              url.searchParams.set('patientId', current.patientId);
              url.searchParams.delete('forceNew');
              window.history.replaceState(window.history.state, '', url);
            }
          } catch (e: any) {
            publishEmbedEvent('error', formData.id, undefined, e.message || t('Session konnte nicht gestartet werden.'));
            setError(e.message || t('Session konnte nicht gestartet werden.'));
          }
        }
      })
      .catch((e: any) => {
        publishEmbedEvent('error', parentId, undefined, e.message || t('Live Formular nicht gefunden oder nicht veröffentlicht.'));
        setError(e.message || t('Live Formular nicht gefunden oder nicht veröffentlicht.'));
      })
      .finally(() => setLoading(false));
  }, [parentId, searchParams, loadAttempt]);

  /** Names the field where the message does not do so itself. */
  const issueText = ({ path, message }: ValidationIssue) => {
    const id = path?.split('.').pop()?.replace(/\[\d+\]/g, '');
    const label = id && form ? collectRuntimeFields(form.canonical_json).find((field) => field.id === id)?.label : undefined;
    return label && !message.includes(label) ? `${label}: ${message}` : message;
  };

  const submitting = useRef(false);
  const handleSubmit = async (values: RuntimeValues, external = false) => {
    if (isEmbedded && !external) return false as const;
    if (!session || submitting.current || submitted || session.mode === 'view' || conflictRef.current || session.lifecycleState === 'deleted') return false as const;
    submitting.current = true;
    setBusy(true);
    setValidationIssues(null);
    setActionError('');
    try {
      if (pendingSave.current && !await pendingSave.current) return false as const;
      if (!runtimeRef.current) throw new Error(t('Formular ist noch nicht bereit.'));
      if (external) await runtimeRef.current.check(true);
      const beforeSave = await runtimeRef.current.runLifecycle('beforeSave');
      if (beforeSave?.cancelled) throw new Error(beforeSave.message || t('Das Speichern wurde vom Form Script abgebrochen.'));
      const valuesToSave = runtimeRef.current?.getValues() || values;
      // Save draft
      const saved = await request<SessionRecord>(`/form-sessions/${session.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ values: valuesToSave, ...change, expectedRevision: sessionRef.current?.revision })
      });
      acceptSession(saved);
      acknowledge(valuesToSave);
      runtimeRef.current?.applyValues(saved.values || valuesToSave, 'script', true);
      await runtimeRef.current?.runLifecycle('afterSave');

      // Finalize: editing an already-`complete` composition is a
      // modification/amendment (real openEHR change_type), never a silent
      // overwrite - a fresh draft's first finalize has no change_type.
      const submissionProviderId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
      const isModifyingComplete = session.lifecycleState === 'complete' && session.mode === 'edit';
      const result = await request<{ session: SessionRecord; provider: ProviderResult }>(`/form-sessions/${saved.id}/provider/submit`, {
        method: 'POST',
        body: JSON.stringify({
          providerId: submissionProviderId,
          validatedRevision: saved.revision,
          ...(isModifyingComplete ? { changeType, changeDescription: changeDescription.trim() || undefined } : {}),
        }),
      });

      acceptSession(result.session);
      setDraftValues(result.session.values || values);
      acknowledge(result.session.values || values);
      setSaveState('saved');
      showFinal({ ...result.session, values: result.session.values || values });

      if (form) publishEmbedEvent('submitted', form.id, session.id);
      if (external) await runtimeRef.current?.runLifecycle('afterSubmit');
    } catch (error) {
      reportFailure(error, t('Finalisieren fehlgeschlagen.'));
      // Validation can advance the revision even when submission failed.
      if (!conflictRef.current) await refreshMetadata().catch(() => undefined);
      return false as const;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const pendingSave = useRef<Promise<boolean> | null>(null);
  const currentValues = () => runtimeRef.current?.getValues() || draftValues;

  function reportFailure(reason: unknown, fallback: string) {
    const failure = reason instanceof RequestError ? reason : undefined;
    const message = reason instanceof Error ? reason.message : fallback;
    const stale = failure?.code === 'SESSION_REVISION_CONFLICT';
    setSessionConflict(stale);
    conflictRef.current = stale || failure?.code === 'COMPOSITION_VERSION_CONFLICT';
    setSaveState(conflictRef.current ? 'conflict' : 'error');
    setValidationIssues(failure?.messages || null);
    setActionError(message);
    if (form && session) publishEmbedEvent('error', form.id, session.id, message);
  }

  async function refreshMetadata() {
    const previous = sessionRef.current;
    if (!previous) throw new Error(t('Formular ist noch nicht bereit.'));
    const fresh = await request<SessionRecord>(`/form-sessions/${encodeURIComponent(previous.id)}`);
    if (sessionRef.current !== previous) return;
    if (fresh.status !== 'submitted' && (JSON.stringify(fresh.values) !== JSON.stringify(previous.values)
      || fresh.changeType !== previous.changeType || fresh.changeDescription !== previous.changeDescription)) {
      const conflict = new RequestError(t('Der Entwurf wurde inzwischen geändert.'));
      conflict.code = 'SESSION_REVISION_CONFLICT';
      reportFailure(conflict, conflict.message);
      throw conflict;
    }
    acceptSession(fresh);
    if (fresh.status === 'submitted') {
      showFinal(fresh);
      setActionError('');
      setSaveState('saved');
    }
  }

  async function saveDraftNow(intent: 'auto' | 'manual' | 'flush' = 'auto', force = false): Promise<boolean> {
    if (pendingSave.current && !await pendingSave.current) return false;
    const current = sessionRef.current;
    if (!current || submitting.current || conflictRef.current) return false;
    if (submitted || current.mode === 'view' || current.lifecycleState === 'deleted') return true;
    const values = currentValues();
    if (intent !== 'manual' && !force && !changeDirty && JSON.stringify(values) === savedSignature.current) return true;
    if (pendingSave.current) return pendingSave.current;
    setSaveState('saving');
    setActionError('');
    setValidationIssues(null);
    const providerId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
    // A group action stages edits locally. Only the composition transaction
    // should write to the provider when the user clicks "Alle finalisieren".
    // A correction must retain its completed source until explicit submission.
    const stage = inline || editingComplete || intent === 'flush';
    const operation = request<SessionRecord>(`/form-sessions/${current.id}${stage ? '' : '/provider/draft'}`, {
      method: stage ? 'PATCH' : 'POST',
      body: JSON.stringify({ ...(stage ? change : { providerId }), values, expectedRevision: current.revision }),
    }).then(updated => {
      acceptSession(updated);
      acknowledge(values);
      setSavedAt(new Date().toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' }));
      setSaveState(JSON.stringify(currentValues()) === savedSignature.current ? 'saved' : 'dirty');
      return true;
    }).catch((reason: unknown) => {
      reportFailure(reason, t('Entwurf konnte nicht gespeichert werden.'));
      return false;
    }).finally(() => { pendingSave.current = null; });
    pendingSave.current = operation;
    return operation;
  }

  async function flush(finalize = false, withPreset = false) {
    if (!runtimeRef.current) throw new Error(t('Formular ist noch nicht bereit.'));
    // A finished document takes no more input. What it shows may differ from
    // what was typed: the server or a plugin has the last word on saving.
    if (submitted || sessionRef.current?.status === 'submitted' || sessionRef.current?.mode === 'view') return;
    const previousRevision = sessionRef.current?.revision;
    // Preset values never count as unsaved input, so the server does not know
    // them yet. An existing document must not gain them without an edit.
    const preset = withPreset && sessionRef.current?.mode !== 'edit'
      && JSON.stringify(currentValues()) !== JSON.stringify(sessionRef.current?.values || {});
    if (!await saveDraftNow('flush', preset) || JSON.stringify(currentValues()) !== savedSignature.current) {
      throw new Error(t('Offene Änderungen konnten nicht gespeichert werden.'));
    }
    if (finalize && sessionRef.current?.revision !== previousRevision) {
      await runtimeRef.current.runLifecycle('afterSave');
    }
  }

  async function checkSection(finalize: boolean) {
    if (sessionRef.current?.status === 'submitted') return;
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error(t('Formular ist noch nicht bereit.'));
    await runtime.check(finalize);
    if (!finalize) return;
    const event = await runtime.runLifecycle('beforeSave');
    if (event.cancelled) throw new Error(event.message || t('Speichern wurde abgebrochen.'));
  }

  async function refresh() {
    const previous = sessionRef.current?.status;
    await refreshMetadata();
    if (previous !== 'submitted' && sessionRef.current?.status === 'submitted') {
      await runtimeRef.current?.runLifecycle('afterSubmit');
    }
    setValidationIssues(sessionRef.current?.validation || null);
  }

  function setField(name: string, value: unknown) {
    if (!form || !runtimeRef.current || submitted || locked || session?.mode === 'view' || session?.lifecycleState === 'deleted') return false;
    const field = collectRuntimeFields(form.canonical_json).find(item => item.id === name);
    if (!field || field.repeatableGroupId) return false;
    runtimeRef.current.applyValues({ [name]: value as RuntimeValues[string] }, 'script', true);
    return true;
  }

  useImperativeHandle(ref, () => ({
    snapshot: () => sessionRef.current,
    flush, refresh, setField,
    summary: () => (form ? summarizeRuntimeValues(form.canonical_json, currentValues(), form.canonical_json.settings?.reuse?.summaryFieldIds) : ''),
    validate: () => checkSection(false),
    prepare: () => checkSection(true),
    resolveConflict: openConflict,
  }));

  useEffect(() => {
    if (inline) return;
    const handleMessage = async (event: MessageEvent) => {
      if (event.source !== window.parent || window.parent === window || event.origin !== (hostOrigin || window.location.origin)) return;
      if (isEmbedded && event.data?.type === 'FORM_COMMAND' && event.data.protocolVersion === FORM_LAUNCH_PROTOCOL_VERSION) {
        const port = event.ports[0];
        if (!port) return;
        try {
          if (event.data.command === 'refresh') await refresh();
          else if (event.data.command === 'flush') await flush();
          else throw new Error(t('Unbekannte Aktion.'));
          port.postMessage({ ok: true });
        } catch (reason) {
          port.postMessage({ ok: false, message: reason instanceof Error ? reason.message : t('Formularfehler') });
        } finally { port.close(); }
      }
      if (event.data?.type === 'EXTERNAL_FORM_SUBMIT') void handleSubmit(currentValues(), true);
      if (!submitted && session?.mode !== 'view' && event.data?.type === 'COMPOSITION_SET_FIELD' && typeof event.data.fieldName === 'string') {
        setField(event.data.fieldName, event.data.value);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  });

  // The form's own settings.runtime.autosaveEnabled/autosaveDebounceMs win
  // when set; unset defers to the connection-wide default fetched above.
  // The manual "Entwurf speichern" button (saveDraftNow, called directly)
  // is unaffected either way - this only governs the debounced timer below.
  const runtimeSettings = form?.canonical_json?.settings?.runtime;
  const autosaveEnabled = runtimeSettings?.autosaveEnabled ?? runtimeDefaults.autosaveEnabledByDefault;
  const autosaveDebounceMs = runtimeSettings?.autosaveDebounceMs ?? runtimeDefaults.autosaveDebounceMsDefault;

  useEffect(() => {
    if (!session || submitted || busy || saveState === 'conflict' || session.mode === 'view' || session.lifecycleState === 'deleted' || !dirty) return;
    setSaveState((s) => (s === 'saving' ? s : 'dirty'));
    if (!autosaveEnabled) return;
    // Debounced whole-form save: EHRbase commits a brand-new immutable
    // VERSION on every write, so this waits for a pause in editing rather
    // than pushing on every keystroke or field blur.
    const timer = setTimeout(() => { saveDraftNow(); }, autosaveDebounceMs);
    return () => clearTimeout(timer);
  }, [draftValues, changeType, changeDescription, saveState === 'conflict', session?.id, session?.mode, session?.lifecycleState, submitted, busy, dirty, autosaveEnabled, autosaveDebounceMs]); // eslint-disable-line react-hooks/exhaustive-deps -- saveDraftNow reads the latest revision and values via refs

  const routerGuard = useDraftGuard(!inline && dirty, !inline && (busy || saveState === 'saving'), flush);

  // Tells an embedding host (e.g. CompositionRuntime, which aggregates
  // several forms as one clinical Vorgang) about this form's own dirty
  // state, so the host's own "leave the page" guard can account for it too -
  // an iframe's beforeunload only ever protects that iframe's own document,
  // never a parent SPA route change.
  useEffect(() => {
    if (!isEmbedded || !form || !session) return;
    if (onDirty) return onDirty(dirty);
    publishEmbedEvent('dirty', form.id, session.id, undefined, undefined, dirty);
  }, [isEmbedded, form?.id, session?.id, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const guardedNavigate = (go: () => void) => {
    if (routerGuard || !dirty) { go(); return; }
    setPendingNav(() => go);
  };

  const withdrawNow = async () => {
    if (!session || withdrawing) return;
    setWithdrawing(true);
    try {
      const providerId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
      const result = await request<{ session: SessionRecord }>(`/form-sessions/${session.id}/provider/withdraw`, {
        method: 'POST',
        body: JSON.stringify({ providerId, reason: withdrawReason.trim() || undefined }),
      });
      acceptSession(result.session);
      setWithdrawOpen(false);
      setWithdrawReason('');
    } catch (e: any) {
      setActionError(e.message || t('Zurückziehen fehlgeschlagen.'));
    } finally {
      setWithdrawing(false);
    }
  };

  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [conflictError, setConflictError] = useState('');

  function adopt(next: SessionRecord) {
    baselinePendingRef.current = true;
    acceptSession(next);
    acknowledge(next.values || {});
    setEditorSource(next);
    setSubmitted(next.status === 'submitted');
    conflictRef.current = false;
    setSessionConflict(false);
    setSaveState('idle');
    setActionError('');
    setValidationIssues(null);
  }

  /** Fetches what the own input has to be compared with. */
  async function openConflict() {
    const current = sessionRef.current;
    if (!current || conflictBusy) return;
    setConflictBusy(true);
    setConflictError('');
    try {
      const path = `/form-sessions/${encodeURIComponent(current.id)}`;
      const fresh = await request<SessionRecord>(path);
      // Finished elsewhere: nothing left to decide here.
      if (fresh.status === 'submitted') return adopt(fresh);
      const saved = JSON.parse(savedSignature.current) as RuntimeValues;
      const signature = (values: RuntimeValues) => JSON.stringify(comparableRuntimeValues(values));
      // A refused save already moved the draft's revision on. Only a draft
      // with other content was really edited in another window.
      if (sessionConflict || signature(fresh.values || {}) !== signature(saved)) {
        setConflict({ mine: currentValues(), values: fresh.values || {}, base: saved, revision: fresh.revision });
      } else {
        const providerId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
        const found = await request<{ reference: string; values: RuntimeValues; baseValues?: RuntimeValues; author?: string }>(
          `${path}/provider/current?providerId=${encodeURIComponent(providerId)}`);
        setConflict({ mine: currentValues(), values: found.values, base: found.baseValues, author: found.author, reference: found.reference, revision: fresh.revision });
      }
    } catch (reason) {
      setConflict(null);
      conflictRef.current = true;
      setSaveState('conflict');
      setActionError(reason instanceof Error ? reason.message : t('Der aktuelle Stand konnte nicht geladen werden.'));
    } finally { setConflictBusy(false); }
  }

  async function applyConflict(values: RuntimeValues) {
    const current = sessionRef.current;
    if (!conflict || !current || conflictBusy) return;
    setConflictBusy(true);
    setConflictError('');
    try {
      const providerId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
      const next = conflict.reference
        ? await request<SessionRecord>(`/form-sessions/${encodeURIComponent(current.id)}/provider/rebase`, {
            method: 'POST', body: JSON.stringify({ providerId, reference: conflict.reference, values, expectedRevision: conflict.revision }),
          })
        : await request<SessionRecord>(`/form-sessions/${encodeURIComponent(current.id)}`, {
            method: 'PATCH', body: JSON.stringify({ ...change, values, expectedRevision: conflict.revision }),
          });
      adopt(next);
      setConflict(null);
      onConflictResolved?.();
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      setConflictBusy(false);
      // Changed yet again: compare with the newest state, keep the input.
      if (code === 'COMPOSITION_VERSION_CONFLICT' || code === 'SESSION_REVISION_CONFLICT') await openConflict();
      setConflictError(reason instanceof Error ? reason.message : t('Übernehmen fehlgeschlagen.'));
    } finally { setConflictBusy(false); }
  }

  const reloadLatestVersion = async () => {
    if (!session) return;
    try {
      const providerId = form?.canonical_json?.settings?.submission?.providerId || 'ehrbase';
      const path = `/form-sessions/${session.id}`;
      const latest = sessionConflict
        ? await request<SessionRecord>(path)
        : (await request<{ session: SessionRecord }>(`${path}/provider/load`, {
            method: 'POST', body: JSON.stringify({ providerId }),
          })).session;
      restoreChange(latest);
      adopt(latest);
      onConflictResolved?.();
    } catch (e: any) {
      setActionError(e.message || t('Neue Version konnte nicht geladen werden.'));
      setValidationIssues(null);
    }
  };

  useEffect(() => {
    if (!isEmbedded || !form || !session) return;
    if (inline) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        publishEmbedEvent('resize', form.id, session.id, undefined, entry.contentRect.height);
      }
    });
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [isEmbedded, form?.id, session?.id]);

  const pageStyle = isEmbedded
    ? { width: '100%', background: 'var(--bg-card, white)', boxSizing: 'border-box' as const }
    : { width: '100%', minHeight: '100vh', background: 'var(--bg-body, #f8fafc)', padding: '1.5rem 1rem', boxSizing: 'border-box' as const, fontFamily: 'var(--font-family, sans-serif)' };

  if (loading) {
    return (
      <div style={{ ...pageStyle, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.6rem', color: 'var(--text-muted, #64748b)' }}>
        <Loader2 size={18} className="lf-spin" /> {t('Lade Live Formular…')}
        <style>{'.lf-spin{animation:lf-spin 0.9s linear infinite}@keyframes lf-spin{to{transform:rotate(360deg)}}'}</style>
      </div>
    );
  }
  if (error) {
    return (
      <div style={pageStyle}>
        <div className="card" style={{ maxWidth: 560, margin: '2rem auto', display: 'flex', gap: '0.75rem', color: 'var(--danger, #ef4444)' }}>
          <XCircle size={20} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
          <span role="alert">{error}</span>
          {searchParams.get('sessionId') && (
            <button type="button" className="btn btn-secondary" onClick={() => setLoadAttempt(value => value + 1)}>
              {t('Erneut laden')}
            </button>
          )}
        </div>
      </div>
    );
  }
  if (!form) {
    return (
      <div style={pageStyle}>
        <div className="card" style={{ maxWidth: 560, margin: '2rem auto', textAlign: 'center', color: 'var(--text-muted, #64748b)' }}>
          {t('Formular nicht gefunden.')}
        </div>
      </div>
    );
  }

  const status = clinicalStatusLabel(session, saveState);
  const isModifyingComplete = editingComplete;
  const isWithdrawn = session?.lifecycleState === 'deleted';
  const editsExisting = session?.mode === 'edit' && Boolean(session.providerReference || session.draftReference);

  return (
    <div style={pageStyle}>
      <style>{'.lf-spin{animation:lf-spin 0.9s linear infinite}@keyframes lf-spin{to{transform:rotate(360deg)}} .lf-radio{display:flex;align-items:center;gap:0.5rem;padding:0.6rem 0.75rem;border:1px solid var(--border,#e2e8f0);border-radius:8px;cursor:pointer;font-size:0.88rem;flex:1;min-width:220px}.lf-radio:has(input:checked){border-color:var(--primary,#4f46e5);background:var(--primary-light,#e0e7ff)}'}</style>
      {!session ? (
        <div className="card" style={{ maxWidth: '640px', margin: '2rem auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem' }}>
            <FileText size={22} color="var(--primary, #4f46e5)" />
            <h1 style={{ margin: 0, fontSize: '1.3rem' }}>{form.name}</h1>
          </div>
          <p style={{ color: 'var(--text-muted, #64748b)', lineHeight: 1.6 }}>
            {t('Bitte übergeben Sie eine')} <code>patientId</code> {t('oder')} <code>ehrId</code> {t('per URL-Parameter, um das Formular zu starten.')}
            <br/><br/>
            {t('Beispiel:')} <code>?ehrId=838d21b7-781e-450f-9f7a-8dd2d1234567</code>
          </p>
        </div>
      ) : (
        <div className={isEmbedded ? 'clinical-embed' : 'clinical-document'}>
          {!isEmbedded && (
            <header className="clinical-heading">
              <div>
                {searchParams.get('returnUrl')?.startsWith('/') && !searchParams.get('returnUrl')?.startsWith('//') && (
                  <button className="clinical-back" onClick={() => guardedNavigate(() => navigate(searchParams.get('returnUrl')!))}>
                    <ArrowLeft size={15} /> {t('Zurück zur Übersicht')}
                  </button>
                )}
                <h1>{form.name}</h1>
                <span>Patient {session.patientId}</span>
              </div>
              <button className="btn btn-secondary" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
                <History size={15} /> {t('Verlauf')}
              </button>
            </header>
          )}
          {actionError && !validationIssues?.length && saveState !== 'conflict' && (
            <AlertCard tone="error" title={actionError} />
          )}
          {!isEmbedded && historyOpen && (
            <div className="card">
              <div style={{ fontWeight: 700, marginBottom: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <History size={16} /> {t('Dokumenthistorie')}
              </div>
              <CompositionHistoryPanel
                sessionId={session.id}
                refreshKey={session.revision}
                onOpenVersion={setOpenHistoricalVersion}
                onCompare={(from, to) => setCompareVersions({ from, to })}
              />
            </div>
          )}

          {saveState === 'conflict' && (
            <AlertCard
              tone="error"
              title={t('Diese Dokumentation wurde inzwischen von anderer Stelle geändert.')}
              actions={<>
                <button className="btn btn-primary" disabled={conflictBusy} onClick={() => void openConflict()}>{t('Änderungen vergleichen')}</button>
                <button className="btn btn-danger" disabled={conflictBusy} onClick={reloadLatestVersion}>{t('Lokale Änderungen verwerfen und neu laden')}</button>
              </>}
            >
              {actionError} {t('Ihre Eingaben bleiben erhalten.')}
            </AlertCard>
          )}

          {validationIssues && validationIssues.length > 0 && (() => {
            const blocking = validationIssues.filter(isBlockingIssue);
            const warnings = (count: number) => (count === 1 ? t('1 Hinweis') : t('{count} Hinweise', { count }));
            // The card's own tone reflects the worst issue present - a pure
            // warning list (nothing actually blocking) reads as "warning",
            // any real blocker escalates the whole card to "error".
            const tone: Tone = blocking.length > 0 ? 'error' : 'warning';
            const title = blocking.length > 0
              ? t('{count} Fehler im Formular{value}', { count: blocking.length, value: validationIssues.length > blocking.length ? t(' und {warnings}', { warnings: warnings(validationIssues.length - blocking.length) }) : '' })
              : warnings(validationIssues.length);
            return (
              <AlertCard tone={tone} title={title}>
                <ul style={{ margin: '0.25rem 0 0 1.1rem', padding: 0 }}>
                  {validationIssues.map((issue, index) => (
                    <li key={index} style={{ color: !isBlockingIssue(issue) ? '#b45309' : undefined }}>
                      {issueText(issue)}
                    </li>
                  ))}
                </ul>
              </AlertCard>
            );
          })()}

          {isWithdrawn && (
            <AlertCard tone="warning" title={t('Dieses Dokument wurde zurückgezogen.')} />
          )}

          {noExistingData && !submitted && (
            <AlertCard tone="neutral" title={t('Für dieses Formular sind noch keine Daten vorhanden.')} />
          )}

          {newerVersion && !submitted && (
            <AlertCard tone="warning" title={t('Dieses Dokument wurde inzwischen geändert. Angezeigt wird der aktuelle Stand.')} />
          )}

          {conflict && (
            <VersionConflictDialog
              form={form.canonical_json}
              existing={editsExisting}
              mine={conflict.mine}
              current={conflict.values}
              base={conflict.base}
              author={conflict.author}
              busy={conflictBusy}
              error={conflictError}
              onApply={(values) => void applyConflict(values)}
              onCancel={() => { setConflict(null); if (conflict.reference) { conflictRef.current = true; setSaveState('conflict'); } }}
            />
          )}

          {isModifyingComplete && (
            <fieldset disabled={busy} className="card">
              <div className="form-label" style={{ marginBottom: '0.6rem' }}>{t('Art der Änderung')}</div>
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                <label className="lf-radio">
                  <input type="radio" name={instanceId + '-changeType'} checked={changeType === 'modification'} onChange={() => setChangeType('modification')} />
                  {t('Routinemäßige Aktualisierung')}
                </label>
                <label className="lf-radio">
                  <input type="radio" name={instanceId + '-changeType'} checked={changeType === 'amendment'} onChange={() => setChangeType('amendment')} />
                  {t('Korrektur eines Dokumentationsfehlers')}
                </label>
              </div>
              <input
                className="form-input"
                type="text"
                placeholder={t('Grund der Änderung (optional)')}
                value={changeDescription}
                onChange={(event) => setChangeDescription(event.target.value)}
                style={{ marginTop: '0.75rem' }}
              />
            </fieldset>
          )}

          <div className="clinical-fields">
            {priorEntries.length > 0 && !submitted && session.mode !== 'view' && !isWithdrawn && (
              <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
                <label htmlFor={instanceId + '-reuse-prior'} style={{ fontSize: '.85rem', fontWeight: 600, color: 'var(--text-muted, #64748b)', whiteSpace: 'nowrap' }}>{t('Aus vorheriger Dokumentation übernehmen')}</label>
                <select id={instanceId + '-reuse-prior'} className="form-input" style={{ flex: 1, minWidth: 220 }} value={priorSelection} onChange={(event) => applyPriorEntry(event.target.value)}>
                  <option value="">{t('Eintrag auswählen…')}</option>
                  {priorEntries.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </select>
              </div>
            )}
            <FormRuntime
              ref={runtimeRef}
              definition={form.canonical_json}
              initialValues={editorSource?.values}
              stored={submitted || locked || session.mode === 'view' || isWithdrawn ? 'final' : editsExisting ? 'open' : undefined}
              patientId={session.patientId}
              ehrId={session.ehrId}
              encounterId={searchParams.get('encounterId') || undefined}
              sessionId={session.id}
              hiddenFieldIds={(searchParams.get('hiddenFieldIds') || '').split(',').map((id) => id.trim()).filter(Boolean)}
              fieldLabelOverrides={parseFieldLabelOverrides(searchParams.get('fieldLabelOverrides'))}
              runtimeContext={editorSource?.runtimeContext}
              readOnly={busy || submitted || locked || session.mode === 'view' || isWithdrawn}
              busy={busy}
              formElementId={instanceId}
              showSubmit={false}
              showHeader={false}
              chromeless
              onValuesChange={handleValuesChange}
              onSubmit={handleSubmit}
              mode={session.mode || 'create'}
            />
          </div>
          <PluginHost
            slot="runtime"
            title={t('Aktionen')}
            disabled={busy || isWithdrawn}
            locked={submitted || session.mode === 'view'}
            context={{
              formId: form.id,
              sessionId: session.id,
              form: form.canonical_json as unknown as Record<string, unknown>,
              data: draftValues as unknown as Record<string, unknown>,
            }}
            onResult={(res) => {
               if (res.data) runtimeRef.current?.applyValues(res.data as RuntimeValues, 'script', true);
            }}
          />
          <PluginViews
            slot="session"
            locked={isWithdrawn || submitted || session.mode === 'view'}
            onFormValues={(values) => runtimeRef.current?.applyValues(values as RuntimeValues, 'script', true)}
            context={{
              formId: form.id,
              sessionId: session.id,
              form: form.canonical_json as unknown as Record<string, unknown>,
              data: draftValues as unknown as Record<string, unknown>,
            }}
          />

          {!isEmbedded && !isWithdrawn && (
            <footer className="clinical-actions">
              <StatusPill tone={status.tone} text={saveState === 'saved' && savedAt && !submitted ? t('Gespeichert um {savedAt}', { savedAt }) : status.text} saveState={saveState} />
              {!submitted && session.mode !== 'view' && (
                <>
                  <button className="btn btn-secondary" disabled={busy || saveState === 'saving' || saveState === 'conflict'} onClick={() => void saveDraftNow('manual')}>
                    <Save size={15} /> {t('Entwurf speichern')}
                  </button>
                  <button className="btn btn-primary" type="submit" form={instanceId} disabled={busy || saveState === 'conflict'}>
                    {busy ? t('Speichert…') : isModifyingComplete ? t('Änderung finalisieren') : t('Finalisieren')}
                  </button>
                </>
              )}
            </footer>
          )}
          {!isEmbedded && session.lifecycleState === 'complete' && session.mode !== 'view' && !isWithdrawn && (
            <div style={{ marginTop: '1rem', textAlign: 'right' }}>
              <button className="btn btn-danger" onClick={() => setWithdrawOpen(true)}>
                <Undo2 size={15} /> {t('Dokument zurückziehen')}
              </button>
            </div>
          )}

          {!isEmbedded && debugMode && (
            <details
              className="card"
              style={{ marginTop: '1rem', fontFamily: 'monospace', fontSize: '0.75rem', color: 'var(--text-muted, #64748b)' }}
              onToggle={(event) => {
                // Lazy, on-demand only (§28/§29) - the current version's own
                // audit metadata (composer/committer/contribution/preceding
                // version) is fetched only once the inspector is actually
                // expanded, never on every page load.
                if ((event.target as HTMLDetailsElement).open && !currentVersionDetail && session.providerReference) {
                  request<{ version: CompositionVersion }>(`/form-sessions/${session.id}/provider/history/${encodeURIComponent(session.providerReference)}`)
                    .then((result) => setCurrentVersionDetail(result.version))
                    .catch(() => { /* best-effort - the rest of the inspector still works without this */ });
                }
              }}
            >
              <summary style={{ cursor: 'pointer', fontFamily: 'var(--font-family, sans-serif)', fontWeight: 600, color: 'var(--text-main, #0f172a)' }}>{t('Clinical Editing (Entwickler-Inspektor)')}</summary>
              <div style={{ marginTop: '0.75rem', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '0.3rem 1rem' }}>
                <span>Composition UID</span><span style={{ overflowWrap: 'anywhere' }}>{session.providerReference || '—'}</span>
                <span>Version UID (Base)</span><span style={{ overflowWrap: 'anywhere' }}>{session.baseVersionUid || '—'}</span>
                <span>Draft Reference</span><span style={{ overflowWrap: 'anywhere' }}>{session.draftReference || '—'}</span>
                <span>Lifecycle State</span><span>{session.lifecycleState}{!session.lifecycleConfirmed ? t(' (nicht vom CDR bestätigt)') : ''}</span>
                <span>Editing Mode</span><span>{session.mode}</span>
                <span>Dirty</span><span>{String(dirty)}</span>
                <span>Save State</span><span>{saveState}</span>
                <span>Change Type</span><span>{session.changeType || '—'}</span>
                <span>Historical Version</span><span>false</span>
                <span>Preceding Version UID</span><span style={{ overflowWrap: 'anywhere' }}>{currentVersionDetail?.precedingVersionUid || '—'}</span>
                <span>Committer</span><span>{currentVersionDetail?.committer?.name || '—'}</span>
                <span>Composer</span><span>{currentVersionDetail?.composer?.name || '—'}</span>
                <span>Contribution UID</span><span style={{ overflowWrap: 'anywhere' }}>{currentVersionDetail?.contributionUid || '—'}</span>
                <span>Commit Timestamp</span><span>{currentVersionDetail?.committedAt || '—'}</span>
              </div>
            </details>
          )}
        </div>
      )}

      {pendingNav && (
        <Modal>
          <h3 style={{ marginTop: 0 }}>{t('Ungespeicherte Änderungen')}</h3>
          <p style={{ color: 'var(--text-muted, #475569)' }}>{t('Sie haben nicht gespeicherte Änderungen an diesem Formular. Wie möchten Sie fortfahren?')}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
            <button className="btn btn-secondary" onClick={() => setPendingNav(null)}>{t('Weiter bearbeiten')}</button>
            <button
              className="btn"
              disabled={saveState === 'saving' || busy}
              onClick={async () => {
                if (await saveDraftNow() && JSON.stringify(currentValues()) === savedSignature.current) pendingNav();
                setPendingNav(null);
              }}
            >
              <Save size={15} /> {t('Entwurf speichern und verlassen')}
            </button>
            <button className="btn btn-danger" onClick={() => { const go = pendingNav; setPendingNav(null); go?.(); }}>
              {t('Änderungen verwerfen und verlassen')}
            </button>
          </div>
        </Modal>
      )}

      {openHistoricalVersion && session && (
        <HistoricalVersionView
          sessionId={session.id}
          versionUid={openHistoricalVersion}
          definition={form.canonical_json}
          patientId={session.patientId}
          ehrId={session.ehrId}
          onClose={() => setOpenHistoricalVersion(null)}
        />
      )}

      {compareVersions && session && (
        <CompositionDiffView
          sessionId={session.id}
          fromVersionUid={compareVersions.from}
          toVersionUid={compareVersions.to}
          onClose={() => setCompareVersions(null)}
        />
      )}

      {withdrawOpen && (
        <Modal>
          <h3 style={{ marginTop: 0 }}>{t('Dokument zurückziehen')}</h3>
          <p style={{ color: 'var(--text-muted, #475569)' }}>{t('Das Dokument wird als zurückgezogen markiert. Die bisherige Version bleibt im Verlauf erhalten, gilt aber nicht mehr als aktuell.')}</p>
          <input
            className="form-input"
            type="text"
            placeholder={t('Grund (optional)')}
            value={withdrawReason}
            onChange={(event) => setWithdrawReason(event.target.value)}
            style={{ marginBottom: '1rem' }}
          />
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => setWithdrawOpen(false)} disabled={withdrawing}>{t('Abbrechen')}</button>
            <button className="btn btn-danger" onClick={withdrawNow} disabled={withdrawing} style={{ background: 'var(--danger, #ef4444)', color: '#fff' }}>
              {withdrawing ? <Loader2 size={15} className="lf-spin" /> : <Undo2 size={15} />}
              {withdrawing ? t('Wird zurückgezogen…') : t('Zurückziehen')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
});
