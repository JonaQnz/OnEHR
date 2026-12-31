import { useDraftGuard, useGuardedExit } from '../hooks/useDraftGuard';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ListChecks, FileText, LayoutGrid, Loader2, Maximize2, Minimize2, Plus, Rows3, RefreshCw, Save, X } from 'lucide-react';
import { COMPOSITION_SCRIPTING_EXTENSION_KEY, getCompositionDefinition, isReadOnlySection, sectionBehavior, normalizeCompositionScript, summarizeRuntimeValues, type CompositionBlock, type CompositionDataBlock, type CompositionDefinition, type CompositionPage, type DocumentCandidate, type FormDefinitionV1, type RuntimeValues, type WidgetAction, t } from 'core';
import './clinicalRuntime.css';
import { focusFirstInvalid } from '../components/FieldBody';
import { FormLaunchError, launchEmbeddedForm } from '../integration/formLaunch';
import { DocumentChoice } from '../components/DocumentChoice';
import { LiveSession, type SectionHandle } from './LiveForm';
import { CompositionPageLayout } from '../components/layout/CompositionPageLayout';
import { ClinicalStack, ClinicalTabs } from '../components/layout/ClinicalLayout';
import { CompositionScriptClient } from '../scripting/runtime/CompositionScriptClient';
import { SaveOverviewDialog, type SaveOverviewItem } from '../components/SaveOverviewDialog';
import { WidgetDataCard, type WidgetDataState } from '../components/WidgetDataCard';
import { TechnicalDetails } from '../components/TechnicalDetails';
import { useDebugMode } from '../hooks/useDebugMode';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from '../App';
import { activateCompositionDataCacheScope, compositionSessionScope, loadCachedBlockData, saveCachedBlockData } from '../integration/compositionDataCache';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { inReadersLanguage } from '../integration/formLanguage';

const API = API_BASE_URL;
export type Mode = 'create' | 'edit' | 'view' | 'prefill';
type ViewMode = 'tabs' | 'stacked';
type FormRecord = { id: string; name: string; canonical_json: FormDefinitionV1 };
type Launch = { sessionId?: string; error?: string; loading?: boolean; candidates?: DocumentCandidate[] };
type FormBlock = Extract<CompositionBlock, { type: 'form' }>;
type Child = { revision?: number; blockId: string; sessionId?: string; formId: string; status: string; valid?: boolean; issues?: Array<{ path: string; code: string; message: string }>; manualAdd?: boolean; instanceIndex?: number; optional?: boolean; saveDefaults?: boolean; readOnly?: boolean; whenMissing?: 'create' | 'none'; mode?: Mode; reference?: string; source?: string; plan?: SectionPlan };
// What the server will do with a section when saving - see savePlan.ts.
type SectionPlan = { state: string; operation: 'creation' | 'modification' | 'amendment' | 'skip' | 'blocked'; message?: string };
/** Document id of a version UID or reference; the version itself may differ. */
const documentOf = (reference?: string) => reference?.split('/').pop()?.split('::')[0];
const versionOf = (reference?: string) => reference?.split('::')[2];
const planLabels: Record<string, string> = { creation: t('Neu'), modification: t('Geändert'), amendment: t('Korrigiert'), unchanged: t('Unverändert'), empty: t('Nicht ausgefüllt'), taken: t('Übernommen') };
type CompositionSession = { id: string; revision?: number; compositionFormId: string; patientId: string; patientNamespace?: string; ehrId?: string; mode: Mode; status: string; childSessions: Record<string, string>; childSessionGroups: Record<string, string[]>; children: Child[]; progress: { total: number; started: number; ready: number; submitted: number } };
type DataState = WidgetDataState;
type PatientOption = { id: string; patientId: string; patientNamespace?: string; namespace?: string; ehrId?: string | null; firstName?: string; lastName?: string };
// Epic 4: one grouped save across the composition's child forms, via a real
// openEHR CONTRIBUTION - see clinicalTransactionService.ts. Deliberately
// never called "Contribution" in this UI (that term stays for developer/
// audit surfaces per the spec); this is just "Alle Änderungen speichern".
type ClinicalTransactionOp = { id: string; formSessionId: string; blockId?: string; type: string; status: string; resultVersionUid?: string; errorMessage?: string };
// atomic: true = landed as one real Contribution; false = the non-atomic
// sequential fallback ran instead (Composition requireAtomicCommit: false);
// absent while still committing. status 'partial' means the fallback ran
// and some, but not all, operations succeeded - never treated as success.
type ClinicalTransaction = { id: string; status: string; contributionUid?: string; atomic?: boolean; operations: ClinicalTransactionOp[]; skipped?: Array<{ blockId: string }>; errorCode?: string; errorMessage?: string };
class RequestError extends Error { messages?: Array<{ severity?: string; code?: string; path?: string; sessionId?: string; message: string }>; }
// Everything that identifies one data-widget fetch's clinical scope. A
// response may only touch UI/cache while it still matches the scope of the
// currently rendered patient/namespace context - changing patient,
// namespace, EHR id or the authenticated session invalidates it.
type DataRequestScope = { sessionScope: string; formId: string; patientId: string; namespace: string; ehrId: string; encounterId: string };
function sameDataRequestScope(a: DataRequestScope, b: DataRequestScope): boolean {
  return a.sessionScope === b.sessionScope && a.formId === b.formId && a.patientId === b.patientId && a.namespace === b.namespace && a.ehrId === b.ehrId && a.encounterId === b.encounterId;
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...options, credentials: 'include', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new RequestError(body.error || body.message || `Request failed (${response.status})`);
    if (Array.isArray(body.messages)) err.messages = body.messages;
    throw err;
  }
  return body as T;
}

const sectionLabels: Record<string, string> = {
  not_started: t('Noch offen'),
  draft: t('Entwurf'),
  in_progress: t('In Bearbeitung'),
  ready: t('Geprüft'),
  submitted: t('Abgeschlossen'),
  skipped: t('Nichts zu speichern'),
  failed: t('Fehler'),
  cancelled: t('Abgebrochen'),
};

// Every bit of context this component needs is passed in as a prop - this
// component reads neither `useParams` nor `useSearchParams`, so it can be
// mounted directly as embedded content inside another page (e.g. the
// Klinisches-Cockpit tab in PatientDetail) without picking up that host's
// own route/query string (e.g. `/patients/:id`, which is not a composition
// form id). The standalone `/compositions/:id` route supplies these props
// through CompositionRuntimeRoute, which owns the URL reads.
export interface CompositionRuntimeProps {
  formId?: string;
  sessionId?: string;
  initialBlockId?: string;
  initialChildSessionId?: string;
  initialPatientId?: string;
  initialNamespace?: string;
  initialEhrId?: string;
  /** The case this form was opened for. Only valid for the initial patient. */
  initialEncounterId?: string;
  initialMode?: Mode;
  embedded?: boolean;
  onClose?: () => void;
  returnUrl?: string;
  forceNew?: boolean;
}

export default function CompositionRuntime(props: CompositionRuntimeProps = {}) {
  const navigate = useNavigate();
  const id = props.formId;
  // Only used to scope the client-side composition-data cache per user (see
  // compositionDataCache.ts) - a shared browser profile used by more than
  // one clinician must never surface one user's cached clinical data to
  // another.
  const auth = useAuth();
  const sessionScope = compositionSessionScope(auth);
  const [debugMode] = useDebugMode();
  const [record, setRecord] = useState<FormRecord | null>(null); const [composition, setComposition] = useState<CompositionDefinition | null>(null); const [session, setSession] = useState<CompositionSession | null>(null);
  useDocumentTitle(record?.name || t('Form-Vorgang'), { skip: props.embedded });
  const [pageIndex, setPageIndex] = useState(0); const [patientId, setPatientId] = useState(props.initialPatientId ?? ''); const [namespace, setNamespace] = useState(props.initialNamespace ?? ''); const [ehrId, setEhrId] = useState(props.initialEhrId ?? ''); const [mode, setMode] = useState<Mode>(props.initialMode ?? 'create');
  const [launches, setLaunches] = useState<Record<string, Launch>>({}); const [data, setData] = useState<Record<string, DataState>>({}); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [checking, setChecking] = useState(false);
  const [patients, setPatients] = useState<PatientOption[]>([]);
  const [hiddenPageIds, setHiddenPageIds] = useState<Set<string>>(() => new Set()); const [hiddenBlockIds, setHiddenBlockIds] = useState<Set<string>>(() => new Set()); const scriptClient = useRef<CompositionScriptClient | null>(null);
  const [viewMode, setViewModeState] = useState<ViewMode>('tabs');
  // Patient/EHR context handed in via the URL (the real "live" launch case,
  // same signal LiveForm.tsx already treats as pre-supplied) hides the
  // manual patient-picker entirely - captured once at mount, not
  // re-evaluated as the user later edits patientId/ehrId by hand below.
  const [suppliedContext] = useState(() => Boolean(props.initialPatientId?.trim() && props.initialEhrId?.trim()));
  const [committing, setCommitting] = useState(false);
  const [transactionError, setTransactionError] = useState('');
  // A stable id for this save attempt - reused across retries of the SAME
  // attempt so a duplicate click/timeout-retry can never produce a second
  // Contribution (prepareClinicalTransaction is idempotent on this id), but
  // regenerated once a save actually succeeds or the session itself resets,
  // so a genuinely new save is never mistaken for a retry of an old one.
  const transactionClientId = useRef<string>(crypto.randomUUID());
  const dataRequestEpoch = useRef(0);
  const dataRequestSeq = useRef<Record<string, number>>({});
  const currentDataScope = useRef<DataRequestScope>({ sessionScope: '', formId: '', patientId: '', namespace: '', ehrId: '', encounterId: '' });
  const sections = useRef(new Map<string, SectionHandle>());
  const returnUrl = useMemo(() => {
    const requested = props.returnUrl;
    return requested && requested.startsWith('/') && !requested.startsWith('//') ? requested : '/';
  }, [props.returnUrl]);
  // Set when this runtime is embedded inline as a tab of PatientDetail
  // (rather than visited as its own page) - drops the page-level chrome
  // ("Zurück zur Patientenakte", outer padding/max-width) that would
  // otherwise be redundant nested inside a host page that already has its
  // own back navigation and layout.
  const embedded = props.embedded === true;
  // Each repeatable instance owns a separate unsaved state.
  const [showSections, setShowSections] = useState(false);
  const [dirtyBlocks, setDirtyBlocks] = useState<Set<string>>(() => new Set());
  const anyDirty = dirtyBlocks.size > 0;
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null);
  const guardedExit = useGuardedExit();
  const guardedNavigate = (go: () => void) => {
    if (guardedExit) { guardedExit(go); return; }
    if (!anyDirty) { go(); return; }
    setPendingNav(() => go);
  };
  useEffect(() => {
    if (!id) return;
    let active = true;
    void request<FormRecord>(`/forms/${encodeURIComponent(id)}`).then(stored => {
      if (!active) return;
      const form = inReadersLanguage(stored);
      const value = getCompositionDefinition(form.canonical_json.extensions);
      if (!value) throw new Error(t('Dieses Formular ist keine Composition.'));
      const target = value.pages.findIndex(page => page.blocks.some(block => block.id === props.initialBlockId));
      setPageIndex(Math.max(0, target));
      setRecord(form);
      setComposition(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : t('Composition konnte nicht geladen werden.'));
    });
    return () => { active = false; };
  }, [id, props.initialBlockId]);
  useEffect(() => { void request<PatientOption[]>('/patients').then((items) => setPatients(Array.isArray(items) ? items : [])).catch(() => setPatients([])); }, []);
  // Author default from the Composition itself, overridden by whatever this
  // browser last chose for this specific Composition - a display preference,
  // not clinical data, so localStorage (not the session) is the right home.
  useEffect(() => {
    if (!id || !composition) return;
    const stored = localStorage.getItem(`compositionViewMode:${id}`);
    setViewModeState(stored === 'stacked' || stored === 'tabs' ? stored : (composition.viewMode || 'tabs'));
  }, [id, composition]);
  const setViewMode = (next: ViewMode) => { setViewModeState(next); if (id) localStorage.setItem(`compositionViewMode:${id}`, next); };

  // Compact/full toggle per Form Section block - "hin und her switchen"
  // between the full embedded editor and a dense one-line read summary, so
  // a page with several instances of the same Form Section (e.g. Haupt- +
  // mehrere Nebendiagnosen) doesn't force scrolling through every field of
  // every one just to see which is which. A per-browser display
  // preference, like viewMode - not clinical data, so localStorage (keyed
  // per Composition) is the right home, not the session.
  const [compactBlocks, setCompactBlocksState] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!id) return;
    try {
      const compact = new Set<string>(JSON.parse(localStorage.getItem(`compositionCompactBlocks:${id}`) || '[]'));
      if (props.initialBlockId) compact.delete(props.initialBlockId);
      setCompactBlocksState(compact);
    } catch { setCompactBlocksState(new Set()); }
  }, [id, props.initialBlockId]);
  const focusedPart = useRef(false);
  const focusPart = (node: HTMLDivElement | null) => {
    if (!node || focusedPart.current) return;
    focusedPart.current = true;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'center' });
  };
  const toggleCompact = (blockId: string) => {
    setCompactBlocksState((current) => {
      const next = new Set(current);
      next.has(blockId) ? next.delete(blockId) : next.add(blockId);
      if (id) localStorage.setItem(`compositionCompactBlocks:${id}`, JSON.stringify(Array.from(next)));
      return next;
    });
  };
  // The compact summary needs two things the host doesn't normally
  // have: the child Form Section's own definition (for field labels/
  // summaryFieldIds) and the child session's current values (the editor
  // owns those, not this page) - both fetched lazily, only for blocks
  // actually switched to compact, and refreshed whenever the composition
  // session changes (a save/load/submit in the editor) so the summary never
  // shows stale values.
  // Documents opened from a widget only to be read. They are not part of the
  // form: nothing is checked or saved for them.
  const [viewing, setViewing] = useState<Record<string, { sessionId: string; formId: string; reference: string }>>({});
  // Opened for editing although the widget still listed an older version.
  const [outdated, setOutdated] = useState<Set<string>>(() => new Set());
  const [focusKey, setFocusKey] = useState('');
  const [review, setReview] = useState<SaveOverviewItem[] | null>(null);
  const [childForms, setChildForms] = useState<Record<string, FormRecord>>({});
  const [childValues, setChildValues] = useState<Record<string, RuntimeValues>>({});
  useEffect(() => {
    if (!session || !composition || compactBlocks.size === 0) return;
    const formBlocks = composition.pages.flatMap((candidate) => candidate.blocks).filter((block): block is Extract<CompositionBlock, { type: 'form' }> => block.type === 'form');
    compactBlocks.forEach((blockId) => {
      const block = formBlocks.find((candidate) => candidate.id === blockId);
      const childSessionId = session.childSessions[blockId];
      if (!block || !childSessionId) return;
      if (!childForms[block.formId]) void request<FormRecord>(`/forms/${encodeURIComponent(block.formId)}`).then((record) => setChildForms((current) => ({ ...current, [block.formId]: inReadersLanguage(record) }))).catch(() => {});
      void request<{ values: RuntimeValues }>(`/form-sessions/${encodeURIComponent(childSessionId)}`).then((record) => setChildValues((current) => ({ ...current, [blockId]: record.values || {} }))).catch(() => {});
    });
  }, [compactBlocks, session, composition]); // eslint-disable-line react-hooks/exhaustive-deps

  const page = composition?.pages[pageIndex]; const contextReady = patientId.trim().length > 0 && ehrId.trim().length > 0;
  const encounterId = patientId.trim() === props.initialPatientId?.trim() ? props.initialEncounterId?.trim() || '' : '';
  currentDataScope.current = { sessionScope, formId: record?.id || '', patientId: patientId.trim(), namespace: namespace.trim(), ehrId: ehrId.trim(), encounterId };
  const reset = () => { ensureSessionInFlight.current = null; dataRequestEpoch.current += 1; dataRequestSeq.current = {}; setSession(null); setLaunches({}); setData({}); setNotice(''); setViewing({}); setOutdated(new Set()); setDirtyBlocks(new Set()); setTransactionError(''); transactionClientId.current = crypto.randomUUID(); sections.current.clear(); };
  const refreshSequence = useRef(0);
  const refreshSession = async (sessionId = session?.id) => {
    if (!sessionId) return;
    const epoch = dataRequestEpoch.current;
    const sequence = ++refreshSequence.current;
    const next = await request<CompositionSession>(`/composition-sessions/${encodeURIComponent(sessionId)}`);
    if (epoch === dataRequestEpoch.current && sequence === refreshSequence.current) setSession(next);
    return next;
  };
  // Dedupes concurrent ensureSession() calls for the same (record, patient,
  // mode, ...) identity against one shared in-flight request, keyed so a
  // later call for a genuinely different identity still starts its own.
  // Without this, two near-simultaneous callers - most reliably React
  // StrictMode's deliberate double-invocation of this component's mount
  // effect (every dev-mode Composition load), but just as reachable from a
  // real double-click or fast back-and-forth navigation - both read the
  // same stale `session === null` React state before either POST resolves,
  // so both proceed to POST /composition-sessions and each gets back a
  // genuinely separate, real composition session from the server; only the
  // later setSession() wins in the UI, leaving the other one silently
  // orphaned in the database. Confirmed live (2026-09-02): two
  // "Diagnose (Basis) – Einzelformular" composition sessions were created
  // 2ms apart from a single page load.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const ensureSessionInFlight = useRef<{ key: string; promise: Promise<CompositionSession | undefined> } | null>(null);
  const ensureSession = async (): Promise<CompositionSession | undefined> => {
    if (!record || !contextReady) return undefined;
    if (session && session.patientId === patientId.trim() && session.mode === mode) return session;
    const forceNew = props.forceNew === true;
    const key = [record.id, patientId.trim(), namespace.trim(), ehrId.trim(), mode, forceNew].join('|');
    if (ensureSessionInFlight.current?.key === key) return ensureSessionInFlight.current.promise;
    const opening = props.sessionId
      ? request<CompositionSession>(`/composition-sessions/${encodeURIComponent(props.sessionId)}`)
      : request<CompositionSession>('/composition-sessions', {
          method: 'POST',
          body: JSON.stringify({ compositionFormId: record.id, patientId: patientId.trim(),
            patientNamespace: namespace.trim() || undefined, ehrId: ehrId.trim() || undefined, mode, forceNew }),
        });
    const promise = opening.then(next => {
        if (!mounted.current || ensureSessionInFlight.current?.key !== key) return undefined;
        if (props.sessionId && (next.compositionFormId !== record.id || next.patientId !== patientId.trim()
          || next.mode !== mode || (next.ehrId && next.ehrId !== ehrId.trim())
          || (next.patientNamespace || '') !== namespace.trim())) {
          throw new Error(t('Der Entwurf gehört zu einem anderen Formular oder Patientenkontext.'));
        }
        if (!props.sessionId && suppliedContext && !embedded && window.location.pathname.startsWith('/compositions/')) {
          const url = new URL(window.location.href);
          url.searchParams.set('sessionId', next.id);
          url.searchParams.delete('forceNew');
          if (next.patientNamespace) url.searchParams.set('patientNamespace', next.patientNamespace);
          window.history.replaceState(window.history.state, '', url);
        }
        setSession(next);
        return next;
      })
      .finally(() => { if (ensureSessionInFlight.current?.key === key) ensureSessionInFlight.current = null; });
    ensureSessionInFlight.current = { key, promise };
    return promise;
  };
  // `force` is still the explicit "Aktualisieren"-style refresh (e.g. the
  // Medikationssicherheit page's onPageVisibility-triggered data.refresh()):
  // it bypasses the in-memory cache and fetches everything fresh. Every
  // other load may paint instantly from the volatile cache first, but the
  // request itself always asks for the full result - no `since` cursor any
  // more - and its response replaces the block's rows completely instead of
  // merging a delta. That deliberately transfers more rows, and in return a
  // corrected value with an unchanged timestamp becomes visible and rows
  // removed server-side disappear.
  const refreshData = (onlyBlockId?: string, force = false) => {
    if (!record || !composition || !contextReady) return;
    // Only the currently authenticated session may read/write the cache; a
    // switch invalidates everything cached for the previous identity.
    activateCompositionDataCacheScope(sessionScope);
    const blocks = composition.pages.flatMap((candidate) => candidate.blocks).filter((block): block is CompositionDataBlock => block.type === 'data' && (!onlyBlockId || block.id === onlyBlockId));
    const requestScope: DataRequestScope = { sessionScope, formId: record.id, patientId: patientId.trim(), namespace: namespace.trim(), ehrId: ehrId.trim(), encounterId };
    for (const block of blocks) {
      if (!force && (data[block.id]?.loading || data[block.id]?.rows)) continue;
      const cacheContext = { ...requestScope, blockId: block.id, namespace: requestScope.namespace || undefined, ehrId: requestScope.ehrId || undefined, encounterId: requestScope.encounterId || undefined };
      const cached = force ? undefined : loadCachedBlockData(cacheContext);
      const requestId = { epoch: dataRequestEpoch.current, seq: (dataRequestSeq.current[block.id] ?? 0) + 1 };
      dataRequestSeq.current[block.id] = requestId.seq;
      setData((current) => ({ ...current, [block.id]: cached ? { rows: cached.rows } : { loading: true } }));
      void request<{ rows: Record<string, unknown>[]; actions?: WidgetDataState['actions'] }>(`/forms/${encodeURIComponent(record.id)}/composition-data`, { method: 'POST', body: JSON.stringify({ blockId: block.id, patient: { id: requestScope.patientId, ...(requestScope.namespace ? { namespace: requestScope.namespace } : {}) }, ehrId: requestScope.ehrId || undefined, encounterId: requestScope.encounterId || undefined }) })
        .then((result) => {
          // A late response from before a patient/namespace/session switch
          // (or superseded by a newer request for this block) must never
          // repopulate either the UI or the cache.
          if (dataRequestEpoch.current !== requestId.epoch || dataRequestSeq.current[block.id] !== requestId.seq || !sameDataRequestScope(currentDataScope.current, requestScope)) return;
          const rows = result.rows;
          saveCachedBlockData(cacheContext, { rows });
          // A form that is only viewed offers looking, nothing else.
          const actions = result.actions && { ...result.actions, ...(mode === 'view' ? { create: false, edit: false } : {}) };
          setData((current) => ({ ...current, [block.id]: { rows, ...(actions ? { actions } : {}) } }));
        })
        .catch((reason) => {
          if (dataRequestEpoch.current !== requestId.epoch || dataRequestSeq.current[block.id] !== requestId.seq || !sameDataRequestScope(currentDataScope.current, requestScope)) return;
          setData((current) => ({ ...current, [block.id]: { error: reason instanceof Error ? reason.message : t('Daten konnten nicht geladen werden.'), rows: cached?.rows } }));
        });
    }
  };
  // Launches every form block in the given set that isn't already started.
  // Tabs mode calls this with just the active page's blocks; stacked mode
  // calls it with every (non-hidden) page's blocks, since everything is
  // visible - and already-started blocks are skipped, so switching between
  // modes never re-launches or loses an in-progress editor.
  const launching = useRef(new Set<string>());
  const launchBlock = (block: FormBlock, parent: CompositionSession, launchId: string, reference?: string, forceNew?: boolean) => {
    const { mode: blockMode, load, onMultiple } = sectionBehavior(block, mode);
    // compositionContext proves to the server this Form Section launch is a
    // legitimate block of an already-started Composition session, not a
    // standalone launch - Form Sections can't be launched on their own for a
    // patient (see formSessionService's assertFormSectionLaunchAllowed).
    return launchEmbeddedForm({
      formId: block.formId, patient: { id: patientId.trim(), ...(namespace.trim() ? { namespace: namespace.trim() } : {}) },
      mode: blockMode, load, ...(onMultiple === 'ask' ? { onMultiple } : {}),
      ...(reference ? { providerReference: reference } : {}), ...(reference || forceNew ? { forceNew: true } : {}),
      hiddenFieldIds: block.hiddenFieldIds, fieldLabelOverrides: block.fieldLabelOverrides,
      launchId, compositionContext: { compositionSessionId: parent.id, blockId: block.id },
    });
  };
  // `chosen`: the document the user picked for these blocks. `restart`: drop
  // the attached session and start over, e.g. to pick another document.
  const startBlocks = async (blocks: CompositionBlock[], { chosen, restart }: { chosen?: string; restart?: boolean } = {}) => {
    if (!contextReady || !record) return;
    const epoch = dataRequestEpoch.current;
    const allBlocks = composition?.pages.flatMap(candidate => candidate.blocks) || [];
    if (allBlocks.length && !allBlocks.some(block => block.type === 'form')) {
      refreshData();
      return;
    }
    try {
      const parent = await ensureSession(); if (!parent) return;
      // Each block's launch+attach is independent of every other block's -
      // they each target their own slot on the same parent composition
      // session, and the backend already handles concurrent attaches
      // safely (optimistic concurrency with a retry-once on conflict, see
      // attachCompositionChild). Launching them in parallel instead of one
      // at a time turns a page's load time from N sequential round-trips
      // into roughly one - this used to be the dominant cost on
      // Compositions with several blocks per page (e.g. Polytrauma -
      // Intensivstation's 5-block "Organfunktion & Labor" tab).
      await Promise.all(blocks.map(async (block) => {
        if (block.type !== 'form' || !block.formId) return;
        if (block.manualAdd) {
          // manualAdd blocks are never auto-created - only the "+" button
          // (addManualInstance) attaches a new instance. On (re)load,
          // resume-mount every instance that already exists so a page
          // revisit doesn't lose previously added Diagnose/Befund entries.
          (parent.childSessionGroups?.[block.id] || []).forEach((instanceSessionId) => {
            const key = `${block.id}:${instanceSessionId}`;
            if (launches[key]?.sessionId || launches[key]?.loading) return;
            setLaunches(current => ({ ...current, [key]: { sessionId: instanceSessionId } }));
          });
          return;
        }
        const launchKey = `${parent.id}:${block.id}`;
        const again = Boolean(chosen || restart);
        const known = launches[block.id];
        if ((!again && (known?.sessionId || known?.candidates)) || known?.loading || launching.current.has(launchKey)) return;
        const childSessionId = parent.childSessions[block.id];
        // What is only shown must be current, not from when the form was started.
        const refresh = isReadOnlySection(block, mode) && parent.status !== 'submitted';
        if (childSessionId && !again && !refresh) {
          setLaunches(current => ({ ...current, [block.id]: { sessionId: childSessionId } }));
          return;
        }
        launching.current.add(launchKey);
        setLaunches((current) => ({ ...current, [block.id]: { loading: true } }));
        try {
          const launch = await launchBlock(block, parent, `${parent.id}:${block.id}`, chosen, restart);
          if (epoch !== dataRequestEpoch.current) return;
          // Not applying this call's own returned session snapshot here:
          // when several blocks attach concurrently, whichever PUT resolves
          // last on the client doesn't necessarily reflect every other
          // block's attachment yet (each response is a snapshot as of its
          // own server-side commit) - setSession(attached) here would risk
          // clobbering a sibling block's just-attached state with a stale
          // one. A single refreshSession() after all blocks have settled
          // (below) is the correct, race-free source of truth.
          await request<CompositionSession>(`/composition-sessions/${encodeURIComponent(parent.id)}/blocks/${encodeURIComponent(block.id)}`, { method: 'PUT', body: JSON.stringify({ childSessionId: launch.session.id }) });
          if (epoch !== dataRequestEpoch.current) return;
          setLaunches((current) => ({ ...current, [block.id]: { sessionId: launch.session.id } }));
        } catch (reason) {
          if (epoch !== dataRequestEpoch.current) return;
          const candidates = reason instanceof FormLaunchError ? reason.candidates : undefined;
          const error = reason instanceof Error ? reason.message : t('Formular konnte nicht gestartet werden.');
          setLaunches(current => ({ ...current, [block.id]: candidates ? { candidates } : { error } }));
        } finally { launching.current.delete(launchKey); }
      }));
      if (epoch !== dataRequestEpoch.current) return;
      await refreshSession(parent.id);
      refreshData();
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('Form-Vorgang konnte nicht gestartet werden.')); }
  };
  const startVisible = () => startBlocks(viewMode === 'stacked' ? (composition?.pages || []).filter((candidate) => !hiddenPageIds.has(candidate.id)).flatMap((candidate) => candidate.blocks) : (page?.blocks || []));
  // "+ <Titel> hinzufügen" - creates one more independent instance of a
  // manualAdd block. Mirrors startBlocks' own fresh-launch branch (same
  // launchEmbeddedForm call) but attaches via POST .../instances, which
  // appends rather than overwrites, so previously added instances are
  // never disturbed.
  const [addingInstance, setAddingInstance] = useState<Record<string, boolean>>({});
  const addManualInstance = async (block: FormBlock, chosen?: string) => {
    if (!contextReady || !record || addingInstance[block.id]) return;
    setAddingInstance((current) => ({ ...current, [block.id]: true }));
    try {
      const parent = await ensureSession(); if (!parent) return;
      const launch = await launchBlock(block, parent, `${parent.id}:${block.id}:${crypto.randomUUID()}`, chosen);
      await request<CompositionSession>(`/composition-sessions/${encodeURIComponent(parent.id)}/blocks/${encodeURIComponent(block.id)}/instances`, { method: 'POST', body: JSON.stringify({ childSessionId: launch.session.id }) });
      setLaunches(({ [`${block.id}:new`]: _choice, ...current }) => ({ ...current, [`${block.id}:${launch.session.id}`]: { sessionId: launch.session.id } }));
      await refreshSession(parent.id);
    } catch (reason) {
      const candidates = reason instanceof FormLaunchError ? reason.candidates : undefined;
      if (candidates) setLaunches((current) => ({ ...current, [`${block.id}:new`]: { candidates } }));
      else setNotice(reason instanceof Error ? reason.message : t('Ein weiterer Eintrag konnte nicht hinzugefügt werden.'));
    } finally {
      setAddingInstance((current) => ({ ...current, [block.id]: false }));
    }
  };
  // Open, edit or create a document listed by a widget. What is edited or
  // created joins the form like any other added section and is saved with it.
  const runWidgetAction = async (block: CompositionDataBlock, action: WidgetAction, reference?: string) => {
    const actions = data[block.id]?.actions;
    if (!actions || actions.unavailable || !contextReady || processing || addingInstance[block.id]) return;
    const closeView = () => setViewing(({ [block.id]: _closed, ...current }) => current);
    const show = (key: string, blockId: string) => { closeView(); revealBlock(blockId); setFocusKey(key); };
    const already = action === 'edit' && session?.children.find(child => child.mode === 'edit' && child.status !== 'submitted' && child.reference && documentOf(child.reference) === documentOf(reference));
    if (already) { show(instanceKey(already), already.blockId); return; }
    const epoch = dataRequestEpoch.current;
    setNotice('');
    setAddingInstance((current) => ({ ...current, [block.id]: true }));
    try {
      const parent = await ensureSession(); if (!parent) return;
      const launch = await launchEmbeddedForm({
        patient: { id: patientId.trim(), ...(namespace.trim() ? { namespace: namespace.trim() } : {}) }, forceNew: true,
        // The server reads the document itself and applies the widget's mapping.
        ...(action === 'take' ? { formId: actions.take!.formId, mode: 'create' as const, load: 'never' as const, takeFrom: reference, ...(encounterId ? { encounterId } : {}) }
          : { formId: actions.formId, mode: action === 'open' ? 'view' : action, load: action === 'create' ? 'never' : 'provider', ...(reference ? { providerReference: reference } : {}) }),
        launchId: `${parent.id}:${block.id}:${crypto.randomUUID()}`, compositionContext: { compositionSessionId: parent.id, blockId: block.id },
      });
      if (epoch !== dataRequestEpoch.current) return;
      if (action === 'open') {
        setViewing((current) => ({ ...current, [block.id]: { sessionId: launch.session.id, formId: actions.formId, reference: reference! } }));
        setFocusKey(`${block.id}:view`);
        return;
      }
      await request<CompositionSession>(`/composition-sessions/${encodeURIComponent(parent.id)}/blocks/${encodeURIComponent(block.id)}/instances`, { method: 'POST', body: JSON.stringify({ childSessionId: launch.session.id }) });
      if (epoch !== dataRequestEpoch.current) return;
      const opened = launch.session.providerReference;
      if (action === 'edit' && opened && versionOf(opened) !== versionOf(reference)) setOutdated((current) => new Set(current).add(launch.session.id));
      await refreshSession(parent.id);
      show(`${block.id}:${launch.session.id}`, block.id);
    } catch (reason) {
      if (epoch !== dataRequestEpoch.current) return;
      setNotice(reason instanceof Error ? reason.message : t('Das Dokument konnte nicht geöffnet werden.'));
      if (reason instanceof FormLaunchError && reason.code === 'SOURCE_OUTDATED') refreshData(block.id, true);
    } finally {
      setAddingInstance((current) => ({ ...current, [block.id]: false }));
    }
  };
  useEffect(() => {
    if (!focusKey) return;
    const node = Array.from(editingArea.current?.querySelectorAll<HTMLElement>('[data-section]') || []).find(item => item.dataset.section === focusKey);
    if (!node) return;
    setFocusKey('');
    node.focus({ preventScroll: true });
    // With its heading, and clear of the page's fixed header.
    const card = node.closest<HTMLElement>('section') || node;
    card.style.scrollMarginTop = '80px';
    card.scrollIntoView?.({ block: 'start' });
  }, [focusKey, session, viewing]);
  // A form of widgets alone starts its session only once a widget can add documents.
  const needsSession = mode !== 'view' && !session && Boolean(composition) && !composition?.pages.some(item => item.blocks.some(block => block.type === 'form'))
    && Object.values(data).some(item => item.actions?.create || item.actions?.edit || item.actions?.take);
  useEffect(() => {
    if (needsSession) void ensureSession().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t('Form-Vorgang konnte nicht gestartet werden.')));
  }, [needsSession]); // eslint-disable-line react-hooks/exhaustive-deps
  const [removingInstance, setRemovingInstance] = useState<Record<string, boolean>>({});
  const removeManualInstance = async (blockId: string, childSessionId: string) => {
    if (!session || removingInstance[childSessionId]) return;
    setRemovingInstance((current) => ({ ...current, [childSessionId]: true }));
    try {
      await request<CompositionSession>(`/composition-sessions/${encodeURIComponent(session.id)}/blocks/${encodeURIComponent(blockId)}/instances/${encodeURIComponent(childSessionId)}`, { method: 'DELETE' });
      setLaunches((current) => { const next = { ...current }; delete next[`${blockId}:${childSessionId}`]; return next; });
      setDirtyBlocks(current => {
        const next = new Set(current);
        next.delete(`${blockId}:${childSessionId}`);
        return next;
      });
      await refreshSession();
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : t('Eintrag konnte nicht entfernt werden.'));
    } finally {
      setRemovingInstance((current) => ({ ...current, [childSessionId]: false }));
    }
  };
  useEffect(() => { void startVisible(); }, [pageIndex, composition, patientId, namespace, ehrId, mode, viewMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!record || !composition || !contextReady) return;
    const script = normalizeCompositionScript(record.canonical_json.extensions?.[COMPOSITION_SCRIPTING_EXTENSION_KEY], composition);
    if (!script.compiled) return;
    setHiddenPageIds(new Set()); setHiddenBlockIds(new Set());
    const status = { currentPage: composition.pages[pageIndex]?.id || composition.pages[0].id, completedBlocks: session?.children.filter((child) => child.status === 'submitted').map((child) => child.blockId) || [], pendingBlocks: session?.children.filter((child) => child.status !== 'submitted').map((child) => child.blockId) || [], state: (session?.status === 'submitted' ? 'submitted' : session ? 'in_progress' : 'draft') as 'draft' | 'in_progress' | 'completed' | 'submitted' };
    const client = new CompositionScriptClient({ compiled: script.compiled, pageIds: composition.pages.map((candidate) => candidate.id), blockIds: composition.pages.flatMap((candidate) => candidate.blocks.map((block) => block.id)), dataBlockIds: composition.pages.flatMap((candidate) => candidate.blocks.filter((block) => block.type === 'data').map((block) => block.id)), status, onPageVisibility: (blockId, visible) => setHiddenPageIds((current) => { const next = new Set(current); visible ? next.delete(blockId) : next.add(blockId); return next; }), onBlockVisibility: (blockId, visible) => setHiddenBlockIds((current) => { const next = new Set(current); visible ? next.delete(blockId) : next.add(blockId); return next; }), onRefreshData: (blockId) => refreshData(blockId, true), onDataLoading: (blockId, loading) => setData((current) => ({ ...current, [blockId]: { ...current[blockId], loading } })), onNavigate: (target) => void switchView(() => setPageIndex(composition.pages.findIndex((candidate) => candidate.id === target))), onNext: () => void switchView(() => setPageIndex((current) => Math.min(composition.pages.length - 1, current + 1))), onPrevious: () => void switchView(() => setPageIndex((current) => Math.max(0, current - 1))), onError: setNotice,
      onSetFormField: (blockId, fieldName, value) => {
        if (!sections.current.get(blockId)?.setField(fieldName, value)) {
          setNotice(t('Skript konnte das Feld {blockId}.{fieldName} nicht eindeutig erreichen oder bearbeiten.', { blockId, fieldName }));
        }
      },
    });
    scriptClient.current = client; return () => { client.destroy(); if (scriptClient.current === client) scriptClient.current = null; };
  }, [record, composition, contextReady, patientId, namespace, ehrId, mode]); // script gets a fresh, scoped patient context
  useEffect(() => { if (!composition || !page) return; scriptClient.current?.updateStatus({ currentPage: page.id, completedBlocks: session?.children.filter((child) => child.status === 'submitted').map((child) => child.blockId) || [], pendingBlocks: session?.children.filter((child) => child.status !== 'submitted').map((child) => child.blockId) || [], state: (session?.status === 'submitted' ? 'submitted' : session ? 'in_progress' : 'draft') }); }, [composition, page, session]);
  const updateDirty = (key: string, dirty: boolean) => {
    if (dirty) {
      setNotice('');
      // New input outdates the last plan and reopens a section left out by it.
      setSession(current => (current?.children.some(child => (child.plan || child.status === 'skipped') && instanceKey(child) === key)
        ? { ...current, children: current.children.map(child => (instanceKey(child) === key
          ? { ...child, plan: undefined, status: child.status === 'skipped' ? 'in_progress' : child.status } : child)) }
        : current));
    }
    setDirtyBlocks(current => {
      if (current.has(key) === dirty) return current;
      const next = new Set(current);
      if (dirty) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const sectionName = (child: Child) => {
    const block = composition?.pages.flatMap(page => page.blocks).find(item => item.id === child.blockId);
    const title = block?.title || childForms[child.formId]?.name || t('Formularteil');
    return child.instanceIndex ? `${title} #${child.instanceIndex}` : title;
  };
  // With several parts on the page a message has to say which one it means.
  const withSection = ({ path, message }: { path?: string; message: string }) => {
    const children = session?.children || [];
    const child = children.length > 1 ? children.find(item => item.blockId === path) : undefined;
    return child ? `${sectionName(child)}: ${message}` : message;
  };
  const instanceKey = (child: Child) => child.sessionId && (child.manualAdd || session?.childSessionGroups?.[child.blockId]?.includes(child.sessionId))
    ? `${child.blockId}:${child.sessionId}` : child.blockId;

  const expectedRevisions = () => Object.fromEntries([...sections.current.values()].flatMap(section => {
    const snapshot = section.snapshot();
    return snapshot ? [[snapshot.id, snapshot.revision]] : [];
  }));

  const revealBlock = (blockId?: string) => {
    const index = composition?.pages.findIndex(item => item.blocks.some(block => block.id === blockId));
    if (!blockId || !composition || index === undefined || index < 0) return;
    const target = composition.pages[index];
    const without = (id: string) => (current: Set<string>) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    };
    setPageIndex(index);
    setHiddenPageIds(without(target.id));
    setHiddenBlockIds(without(blockId));
    setCompactBlocksState(without(blockId));
    const details = editingArea.current?.querySelectorAll('details[data-page-id]');
    details?.forEach(element => {
      if (element.getAttribute('data-page-id') === target.id) element.setAttribute('open', '');
    });
  };

  const formBlocks = composition?.pages.flatMap(item => item.blocks).filter((block): block is FormBlock => block.type === 'form') || [];
  const dataBlockIds = new Set(composition?.pages.flatMap(item => item.blocks).filter(block => block.type === 'data').map(block => block.id));
  const widgetChildren = session?.children.filter(child => child.sessionId && dataBlockIds.has(child.blockId)) || [];
  const startConflict = (sessionIds: Array<string | undefined>) => {
    const child = session?.children.find(item => item.sessionId && sessionIds.includes(item.sessionId));
    if (child) void sections.current.get(instanceKey(child))?.resolveConflict();
  };

  const runSections = async (command: 'flush' | 'refresh' | 'validate' | 'prepare', finalize = false, withPreset = false, skip = new Set<string>()) => {
    const results = await Promise.allSettled(Array.from(sections.current).filter(([key]) => !skip.has(key)).map(async ([key, section]) => {
      try {
        const child = session?.children.find(item => instanceKey(item) === key);
        if (command === 'flush') await section.flush(finalize, withPreset && (!child?.optional || child.saveDefaults === true));
        else await section[command]();
      } catch (reason) {
        const child = session?.children.find(item => instanceKey(item) === key);
        const title = child ? sectionName(child) : t('Formularteil');
        throw Object.assign(new Error(`${title}: ${reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.')}`), { blockId: child?.blockId });
      }
    }));
    for (const result of results) {
      if (result.status === 'rejected') {
        revealBlock(result.reason.blockId);
        throw result.reason;
      }
    }
  };
  const editingArea = useRef<HTMLDivElement>(null);
  // The section could not take the focus while everything was locked for the check.
  useEffect(() => { if (transactionError) focusFirstInvalid(editingArea.current); }, [transactionError]);
  const processing = checking || committing;

  // Persist every mounted instance before the server reads its session.
  // Validation itself advances child revisions, including on invalid forms.
  const withDrafts = async <T,>(action: () => Promise<T>, refresh: boolean, finalize = false) => {
    const area = editingArea.current;
    if (!area || area.inert) throw new Error(t('Vorgang läuft bereits.'));
    area.inert = true;
    try {
      const unavailable = Object.keys(launches).find(key => (launches[key]?.loading || launches[key]?.error)
        && !session?.children.some(child => child.readOnly && instanceKey(child) === key));
      if (refresh && unavailable) {
        revealBlock(session?.children.find(child => instanceKey(child) === unavailable)?.blockId ?? unavailable);
        throw new Error(t('Zuerst alle Formularteile laden.'));
      }
      if (refresh) {
        // Sections without anything to save need neither opening nor checking.
        const nothingToSave = new Set<string>();
        if (session && (mode === 'edit' || widgetChildren.length > 0 || formBlocks.some(block => block.optional || block.mode))) {
          await runSections('flush', false, true);
          const plan = await request<{ children: Child[] }>(`/composition-sessions/${encodeURIComponent(session.id)}/save-plan`);
          for (const child of plan.children) if (child.plan?.operation === 'skip') nothingToSave.add(instanceKey(child));
        }
        const missing = session?.children.find(child => child.status !== 'submitted' && !nothingToSave.has(instanceKey(child))
          && (!child.sessionId || sections.current.get(instanceKey(child))?.snapshot()?.id !== child.sessionId));
        if (missing) {
          revealBlock(missing.blockId);
          throw new Error(`${sectionName(missing)}: ${launches[instanceKey(missing)]?.candidates ? t('Bitte zuerst ein Dokument auswählen.') : t('Bitte den Formularteil zuerst öffnen und prüfen.')}`);
        }
        await runSections(finalize ? 'prepare' : 'validate', false, false, nothingToSave);
      }
      await runSections('flush', finalize, refresh);
      try {
        return await action();
      } finally {
        if (refresh) await runSections('refresh');
      }
    } finally {
      area.inert = false;
    }
  };

  const routerGuard = useDraftGuard(anyDirty, processing, () => withDrafts(async () => {}, false));

  const switchView = async (change: () => void) => {
    if (editingArea.current?.inert) return;
    if (!sections.current.size) { change(); return; }
    setChecking(true);
    setTransactionError('');
    try {
      await withDrafts(async () => change(), false);
    } catch (reason) {
      setTransactionError(reason instanceof Error ? reason.message : t('Entwurf konnte nicht gespeichert werden.'));
    } finally { setChecking(false); }
  };

  const validateAll = async () => {
    if (!session || processing) return;
    setChecking(true);
    setNotice('');
    setTransactionError('');
    let conflicts: Array<string | undefined> = [];
    try {
      await withDrafts(async () => {
        const result = await request<{ session: CompositionSession; valid: boolean }>(
          `/composition-sessions/${encodeURIComponent(session.id)}/validate`, { method: 'POST', body: JSON.stringify({ expectedRevisions: expectedRevisions() }) });
        setSession(result.session);
        if (result.valid) setNotice(t('Alle Formulare sind gültig.'));
        else {
          conflicts = result.session.children.filter(child => child.plan?.state === 'conflict').map(child => child.sessionId);
          const blocked = result.session.children.find(child => (child.plan ? child.plan.operation === 'blocked' : child.valid === false || !child.sessionId));
          revealBlock(blocked?.blockId);
          setTransactionError(blocked?.plan?.message && blocked.plan.state !== 'invalid'
            ? `${sectionName(blocked)}: ${blocked.plan.message}` : t('Bitte fehlende oder ungültige Angaben prüfen.'));
        }
      }, true);
    } catch (reason) {
      setTransactionError(reason instanceof Error ? reason.message : t('Gesamtprüfung fehlgeschlagen.'));
    } finally { setChecking(false); }
    startConflict(conflicts);
  };

  const commitTransaction = async (): Promise<boolean> => {
    if (!session || processing) return false;
    setNotice('');
    setTransactionError('');
    setCommitting(true);
    try {
      const committed = await withDrafts(async () => {
        const prepared = await request<ClinicalTransaction>(
          `/composition-sessions/${encodeURIComponent(session.id)}/transaction`, {
            method: 'POST',
            body: JSON.stringify({ description: record?.name, expectedRevisions: expectedRevisions(), clientRequestId: transactionClientId.current }),
          });
        const result = await request<ClinicalTransaction>(
          `/composition-sessions/transaction/${encodeURIComponent(prepared.id)}/commit`, { method: 'POST' });
        await refreshSession();
        return result;
      }, true, true);
      if (committed.status === 'committed') {
        refreshData(undefined, true);
        // This attempt genuinely succeeded - a future save is a new
        // attempt, not a retry of this one.
        transactionClientId.current = crypto.randomUUID();
        const saved = committed.operations.length;
        const left = committed.skipped?.length || 0;
        setNotice(saved === 0 ? t('Es gab nichts zu speichern. Alle Dokumente sind unverändert.')
          : t('{value} gespeichert.{value2}{value3}', { value: saved === 1 ? t('1 Dokument wurde') : t('{saved} Dokumente wurden gemeinsam', { saved }), value2: committed.atomic === false && saved > 1 ? t(' (nacheinander, nicht als eine gemeinsame Contribution)') : '', value3: left ? t(' {value} ohne neue Angaben.', { value: left === 1 ? t('1 Formularteil') : t('{left} Formularteile', { left }) }) : '' }));
        return true;
      }
      // 'partial' (non-atomic fallback: some operations failed) or 'failed'
      // - never reported as success. Keep the same clientRequestId so a
      // retry re-prepares fresh operations for whatever didn't succeed
      // (prepareClinicalTransaction clears a partial/failed transaction
      // under the same id rather than reusing it untouched).
      const committedCount = committed.operations.filter((op) => op.status === 'committed').length;
      setTransactionError(committed.status === 'partial'
        ? t('Nur {committedCount}/{count} Dokumente konnten gespeichert werden. Erneut speichern versucht die restlichen.', { committedCount, count: committed.operations.length })
        : (committed.errorMessage || t('Keines der Dokumente konnte gespeichert werden.')));
      return false;
    } catch (reason) {
      const err = reason instanceof RequestError ? reason : undefined;
      revealBlock(err?.messages?.[0]?.path);
      startConflict(err?.messages?.filter((item) => item.code === 'COMPOSITION_VERSION_CONFLICT').map((item) => item.sessionId) || []);
      setTransactionError(err?.messages?.length ? err.messages.map(withSection).join(' · ') : (reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.')));
      return false;
    } finally {
      setCommitting(false);
    }
  };
  // Documents opened from widgets are easily overlooked, so the user sees
  // first what will be saved. Without them, saving works as before.
  const finalizeAll = async () => {
    const area = editingArea.current;
    if (!session || processing || !area || area.inert) return;
    if (!widgetChildren.some(child => child.status !== 'submitted')) { await commitTransaction(); return; }
    setNotice('');
    setTransactionError('');
    setChecking(true);
    area.inert = true;
    let children: Child[];
    try {
      await runSections('flush', false, true);
      children = (await request<{ children: Child[] }>(`/composition-sessions/${encodeURIComponent(session.id)}/save-plan`)).children;
    } catch (reason) {
      setTransactionError(reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.'));
      return;
    } finally {
      area.inert = false;
      setChecking(false);
    }
    // Saving explains what is wrong and leads there; an overview would not help.
    if (children.some(child => child.plan?.operation === 'blocked')) { await commitTransaction(); return; }
    setReview(children.filter(child => child.status !== 'submitted').map(child => {
      const operation = child.plan?.operation;
      return {
        key: instanceKey(child), section: sectionName(child), summary: sections.current.get(instanceKey(child))?.summary(),
        saved: !child.readOnly && operation !== 'skip',
        label: child.readOnly ? t('Nur Anzeige') : planLabels[(operation === 'skip' ? child.plan?.state : operation === 'creation' && child.source ? 'taken' : operation) || ''] || (operation === 'skip' ? sectionLabels.skipped : t('Wird gespeichert')),
      };
    }));
  };
  if (error && (!record || !composition)) return <div style={{ padding: '2rem', color: 'var(--danger)' }}>{error}</div>;
  if (!record || !composition || !page) return <div style={{ padding: '2rem', color: 'var(--text-muted)' }}>{t('Form wird geladen…')}</div>;
  const complete = session?.progress.total === session?.progress.submitted && (session?.progress.total || 0) > 0;

  const visibleChildren = session?.children.filter(child => !hiddenBlockIds.has(child.blockId)
    && composition.pages.some(item => !hiddenPageIds.has(item.id) && item.blocks.some(block => block.id === child.blockId))) || [];
  const needsAttention = (child: Child) => child.plan?.operation === 'blocked' || child.valid === false || child.status === 'failed' || Boolean(launches[instanceKey(child)]?.error);
  const issueCount = visibleChildren.filter(needsAttention).length;
  const sectionStatus = (child: Child) => {
    if (needsAttention(child)) return t('Bitte prüfen');
    if (child.readOnly) return t('Nur Anzeige');
    if (launches[instanceKey(child)]?.candidates) return t('Dokument auswählen');
    if (dirtyBlocks.has(instanceKey(child))) return t('Ungespeichert');
    if (child.plan?.operation === 'skip') return planLabels[child.plan.state] || sectionLabels.skipped;
    if ((child.optional || child.whenMissing === 'none') && child.status === 'not_started') return 'Optional';
    return sectionLabels[child.status] || t('Offen');
  };

  const pickAnother = (block: FormBlock) => {
    if (window.confirm(t('Ein anderes Dokument wählen? Nicht finalisierte Eingaben in diesem Formularteil werden verworfen.'))) {
      updateDirty(block.id, false);
      void startBlocks([block], { restart: true });
    }
  };

  type SectionView = Pick<FormBlock, 'id' | 'formId'> & Partial<FormBlock>;
  const renderSection = (block: SectionView, key: string, sessionId = launches[key]?.sessionId) => {
    if (!session || !sessionId) return null;
    const params = new URLSearchParams({ sessionId, patientId: session.patientId });
    if (block.hiddenFieldIds?.length) params.set('hiddenFieldIds', block.hiddenFieldIds.join(','));
    if (block.fieldLabelOverrides) params.set('fieldLabelOverrides', JSON.stringify(block.fieldLabelOverrides));
    return (
      <div className={block.displayMode === 'fixed' ? 'clinical-fixed-section' : undefined}
        tabIndex={-1} data-section={key}
        ref={props.initialBlockId === block.id && props.initialChildSessionId === sessionId ? focusPart : undefined}>
        <LiveSession key={sessionId} parentId={block.formId} searchParams={params}
          onDirty={dirty => updateDirty(key, dirty)}
          requiresDocument={block.whenMissing === 'none'}
          onConflictResolved={() => { setTransactionError(''); void refreshSession(); }}
          ref={handle => {
            if (handle) sections.current.set(key, handle);
            else sections.current.delete(key);
          }}
        />
      </div>
    );
  };

  const closeInstance = (child: Child) => {
    if (window.confirm(t('Diesen Eintrag schließen? Nicht finalisierte Eingaben darin werden verworfen.'))) void removeManualInstance(child.blockId, child.sessionId!);
  };
  const documentHead = (title: string, aside: ReactNode) => (
    <div style={{ padding: '.6rem .85rem', display: 'flex', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap', borderBottom: '1px solid var(--border)' }}>
      <FileText size={16} color="var(--primary)" />
      <strong style={{ fontSize: '.85rem' }}>{title}</strong>
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '.4rem' }}>{aside}</span>
    </div>
  );
  const renderWidget = (block: CompositionDataBlock) => {
    const actions = data[block.id]?.actions;
    const shown = viewing[block.id];
    const small = { fontSize: '.78rem', padding: '.3rem .6rem' };
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '.75rem', minWidth: 0 }}>
        <WidgetDataCard block={block} state={data[block.id]} busy={processing || addingInstance[block.id]}
          onPick={(row) => scriptClient.current?.pickData(block.id, row)}
          isTaken={(reference) => widgetChildren.some(child => child.source && documentOf(child.source) === documentOf(reference))}
          onAction={(action, reference) => void runWidgetAction(block, action, reference)} />
        {shown && session && (
          <section className="card" style={{ padding: 0, overflow: 'hidden' }} data-section={`${block.id}:view`} tabIndex={-1} aria-label={t('Geöffnetes Dokument')}>
            {documentHead(t('Nur Anzeige{value}', { value: versionOf(shown.reference) ? ` · Version ${versionOf(shown.reference)}` : '' }), <>
              {actions?.edit && <button type="button" className="btn btn-secondary" style={small} disabled={processing || addingInstance[block.id]} onClick={() => void runWidgetAction(block, 'edit', shown.reference)}>{t('Bearbeiten')}</button>}
              <button type="button" className="btn btn-secondary" style={small} onClick={() => setViewing(({ [block.id]: _closed, ...current }) => current)}>{t('Schließen')}</button>
            </>)}
            <LiveSession key={shown.sessionId} parentId={shown.formId} onDirty={() => {}}
              searchParams={new URLSearchParams({ sessionId: shown.sessionId, patientId: session.patientId })} />
          </section>
        )}
        {widgetChildren.filter(child => child.blockId === block.id).map(child => {
          const removable = child.status !== 'submitted' && mode !== 'view';
          return (
            <section key={child.sessionId} className="card" style={{ padding: 0, overflow: 'hidden' }}>
              {documentHead(`${child.source ? t('Übernommen') : child.mode === 'edit' ? t('Dokument bearbeiten') : t('Neuer Eintrag')} #${child.instanceIndex ?? 1}${child.source && versionOf(child.source) ? t(' · aus Version {versionOf}', { versionOf: versionOf(child.source) }) : ''}`,
                removable ? <button type="button" className="btn btn-secondary" style={small} disabled={processing || removingInstance[child.sessionId!]} onClick={() => closeInstance(child)}>{t('Schließen')}</button>
                  : child.status === 'submitted' && <span style={{ fontSize: '.8rem', color: 'var(--text-muted)' }}>{sectionLabels.submitted}</span>)}
              {outdated.has(child.sessionId!) && <p role="status" style={{ margin: 0, padding: '.6rem .85rem', background: '#fffbeb', color: '#92400e', fontSize: '.85rem' }}>{t('Das Dokument wurde inzwischen geändert. Geöffnet ist der aktuelle Stand.')}</p>}
              {renderSection({ id: block.id, formId: child.formId }, instanceKey(child), child.sessionId)}
            </section>
          );
        })}
      </div>
    );
  };

  const renderBlock = (block: CompositionBlock, width: number) => {
    const isCompact = block.type === 'form' && compactBlocks.has(block.id);
    const compactForm = block.type === 'form' ? childForms[block.formId] : undefined;
    const compactValues = block.type === 'form' ? childValues[block.id] : undefined;
    const compactSummary = compactForm && compactValues
      ? summarizeRuntimeValues(compactForm.canonical_json, compactValues, compactForm.canonical_json.settings?.reuse?.summaryFieldIds)
      : '';
    if (block.type === 'form' && block.manualAdd) {
      const instances = session?.children.filter((child) => child.blockId === block.id && child.sessionId) || [];
      const outstandingRequired = block.requireAtLeastOne && instances.length === 0;
      return (
        <div key={block.id} hidden={hiddenBlockIds.has(block.id)} style={{ gridColumn: `span ${width}` }}>
          <section className="card" style={{ padding: '.85rem 1rem', display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem' }}>
              <FileText size={17} color="var(--primary)" />
              <strong>{block.title || t('Formular')}</strong>
              <span style={{ color: 'var(--text-muted)', fontSize: '.78rem' }}>{instances.length === 0 ? t('Noch kein Eintrag') : instances.length === 1 ? t('ein Eintrag') : t('{count} Einträge', { count: instances.length })}{outstandingRequired && <span style={{ color: 'var(--danger)', marginLeft: '.4rem' }}>{t('· mindestens 1 erforderlich')}</span>}</span>
            </div>
            {instances.map((child, index) => {
              const key = `${block.id}:${child.sessionId}`;
              const removable = child.status !== 'submitted' && mode !== 'view';
              return (
                <div key={child.sessionId} className="card" style={{ padding: 0, overflow: 'hidden', borderColor: 'var(--border)' }}>
                  <div style={{ padding: '.6rem .85rem', display: 'flex', alignItems: 'center', gap: '.5rem', borderBottom: '1px solid var(--border)' }}>
                    <strong style={{ fontSize: '.85rem' }}>{block.title || t('Eintrag')} #{child.instanceIndex ?? index + 1}</strong>
                    <button type="button" title={removable ? t('Eintrag entfernen') : t('Bereits abgesendete Einträge können nicht entfernt werden')} disabled={!removable || removingInstance[child.sessionId!]} onClick={() => void removeManualInstance(block.id, child.sessionId!)} style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', border: '1px solid var(--border)', borderRadius: 6, background: 'transparent', color: removable ? 'var(--danger)' : 'var(--text-muted)', cursor: removable ? 'pointer' : 'not-allowed', padding: '.3rem', opacity: removable ? 1 : .5 }}>
                      <X size={14} />
                    </button>
                  </div>
                  {launches[key]?.loading && <div style={{ padding: '2rem', color: 'var(--text-muted)', textAlign: 'center' }}>{t('Formular wird vorbereitet…')}</div>}
                  {launches[key]?.error && <div style={{ padding: '1rem', color: 'var(--danger)' }}>{launches[key].error}</div>}
                  {renderSection(block, key)}
                </div>
              );
            })}
            {launches[`${block.id}:new`]?.candidates && <DocumentChoice candidates={launches[`${block.id}:new`].candidates!} onPick={(chosen) => void addManualInstance(block, chosen)} />}
            <button type="button" className="btn btn-secondary" style={{ alignSelf: 'flex-start' }} disabled={mode === 'view' || addingInstance[block.id]} onClick={() => void addManualInstance(block)}>
              {addingInstance[block.id] ? <Loader2 size={15} className="lf-spin" /> : <Plus size={15} />} {block.title || t('Eintrag')} {t('hinzufügen')}
            </button>
          </section>
        </div>
      );
    }
    return (
    <div key={block.id} hidden={hiddenBlockIds.has(block.id)} style={{ gridColumn: `span ${width}` }}>
      {block.type === 'form' ? (
        <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '.85rem 1rem', display: 'flex', alignItems: 'center', gap: '.5rem', borderBottom: '1px solid var(--border)' }}>
            <FileText size={17} color="var(--primary)" />
            <strong>{block.title || t('Formular')}</strong>
            {isReadOnlySection(block, mode) && <span style={{ color: 'var(--text-muted)', fontSize: '.78rem' }}>{t('Nur Anzeige')}</span>}
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '.6rem' }}>
              {launches[block.id]?.sessionId && sectionBehavior(block, mode).onMultiple === 'ask' && session?.children.some(child => child.blockId === block.id && child.status !== 'submitted') && (
                <button type="button" className="btn btn-secondary" disabled={processing} style={{ fontSize: '.78rem', padding: '.3rem .6rem' }} onClick={() => pickAnother(block)}>{t('Anderes Dokument')}</button>
              )}
              <button type="button" onClick={() => toggleCompact(block.id)} title={isCompact ? t('Vollständig anzeigen') : t('Kompakt anzeigen')} style={{ display: 'flex', alignItems: 'center', border: '1px solid var(--border)', borderRadius: 6, background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', padding: '.3rem' }}>
                {isCompact ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
              </button>
            </div>
          </div>
          {isCompact && (
            <div style={{ padding: '1rem 1.1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
              <span style={{ color: compactSummary ? 'var(--text-body, inherit)' : 'var(--text-muted)', fontSize: '.95rem', lineHeight: 1.5 }}>{compactSummary || (compactForm ? t('Noch keine Angaben.') : t('Lädt…'))}</span>
              <button type="button" className="btn btn-secondary" style={{ flexShrink: 0, fontSize: '.8rem', padding: '.4rem .8rem' }} onClick={() => toggleCompact(block.id)}>{t('Bearbeiten')}</button>
            </div>
          )}
          {/* Kept mounted (only visually hidden) rather than unmounted while
              compact - the editor's own unsaved edits would otherwise be
              lost the instant someone toggles to compact mid-edit. */}
          <div style={{ display: isCompact ? 'none' : 'block' }}>
            {launches[block.id]?.loading && <div style={{ padding: '2rem', color: 'var(--text-muted)', textAlign: 'center' }}>{t('Formular wird vorbereitet…')}</div>}
            {launches[block.id]?.error && <div role="alert" style={{ padding: '1rem', color: 'var(--danger)' }}>
              {launches[block.id].error}
              <button type="button" className="btn btn-secondary" onClick={() => void startBlocks([block])}>{t('Erneut laden')}</button>
            </div>}
            {launches[block.id]?.candidates && <DocumentChoice candidates={launches[block.id].candidates!} onPick={(chosen) => void startBlocks([block], { chosen })} />}
            {renderSection(block, block.id)}
          </div>
        </section>
      ) : block.type === 'data' ? (
        renderWidget(block)
      ) : (
        <section className="card"><strong>{block.title}</strong><p style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{block.content}</p></section>
      )}
    </div>
    );
  };
  const renderPageGrid = (target: CompositionPage) => {
    const mounted = target.blocks.filter(block => {
      if ((viewMode === 'stacked' || target.id === page.id) && !hiddenPageIds.has(target.id) && !hiddenBlockIds.has(block.id)) return true;
      // Keep editors alive while navigating or hiding a block. Never launch an unopened page here.
      if (block.type === 'data') return widgetChildren.some(child => child.blockId === block.id);
      return block.type === 'form' && (launches[block.id] || session?.children.some(child => child.blockId === block.id && launches[instanceKey(child)]));
    });
    return <CompositionPageLayout page={{ ...target, blocks: mounted }} renderBlock={renderBlock} />;
  };

  const canSave = Boolean(session && session.progress.total > 0 && mode !== 'view' && !complete);
  // After saving, a log like "Trinkprotokoll" is usually due again for the same patient.
  const patient = suppliedContext && !embedded ? patients.find(item =>
    item.patientId === patientId && item.ehrId === ehrId &&
    (!namespace || (item.patientNamespace || item.namespace) === namespace)) : undefined;
  const patientName = [patient?.firstName, patient?.lastName].filter(Boolean).join(' ');
  const savedHere = !canSave && Boolean(notice) && suppliedContext && !embedded && mode === 'create';
  const fillInAgain = () => navigate(`/compositions/${encodeURIComponent(record.id)}?${new URLSearchParams({
    patientId, ...(namespace ? { patientNamespace: namespace } : {}), ehrId, ...(encounterId ? { encounterId } : {}), returnUrl, forceNew: 'true' })}`);
  return <div className="clinical-composition" style={{ maxWidth: embedded ? '100%' : 1280, margin: '0 auto', padding: embedded ? 0 : '1.5rem' }}>
    {!embedded && <a href={returnUrl} onClick={(event) => { event.preventDefault(); if (routerGuard) navigate(returnUrl); else guardedNavigate(() => navigate(returnUrl)); }} style={{ display: 'inline-flex', gap: '.4rem', alignItems: 'center', color: 'var(--text-muted)', textDecoration: 'none', marginBottom: '1rem', cursor: 'pointer' }}><ArrowLeft size={16} /> {t('Zurück zur Patientenakte')}</a>}
    <header className="clinical-heading">
      <div className="clinical-title">
        <h1>{record.name}</h1>
        {suppliedContext && !embedded && <span>{patientName ? `${patientName} · ${patientId}` : `Patient ${patientId}`}</span>}
      </div>
      {visibleChildren.length > 0 && (
        <button type="button" className="section-toggle" aria-expanded={showSections}
          onClick={() => setShowSections(open => !open)}>
          <ListChecks size={17} />
          {visibleChildren.length === 1 ? t('1 Formularteil') : t('{count} Formularteile', { count: visibleChildren.length })}
          {issueCount > 0 && <span className="section-issues">{issueCount} {t('prüfen')}</span>}
          <ChevronDown size={16} aria-hidden />
        </button>
      )}
      {props.onClose && <button className="btn btn-secondary" disabled={processing} onClick={() => guardedNavigate(() => props.onClose?.())}>{t('Schließen')}</button>}
      {composition.pages.length > 1 && (
      <div role="group" aria-label={t('Ansicht')} style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
        <button type="button" onClick={() => void switchView(() => setViewMode('tabs'))} title={t('Eine Seite nach der anderen, per Tab')} style={{ display: 'flex', alignItems: 'center', gap: '.4rem', padding: '.5rem .8rem', border: 0, cursor: 'pointer', background: viewMode === 'tabs' ? 'var(--primary-light)' : 'var(--bg-card)', color: viewMode === 'tabs' ? 'var(--primary)' : 'var(--text-muted)', fontWeight: 600, fontSize: '.82rem' }}><LayoutGrid size={15} /> Tabs</button>
        <button type="button" onClick={() => void switchView(() => setViewMode('stacked'))} title={t('Alle Seiten untereinander')} style={{ display: 'flex', alignItems: 'center', gap: '.4rem', padding: '.5rem .8rem', border: 0, borderLeft: '1px solid var(--border)', cursor: 'pointer', background: viewMode === 'stacked' ? 'var(--primary-light)' : 'var(--bg-card)', color: viewMode === 'stacked' ? 'var(--primary)' : 'var(--text-muted)', fontWeight: 600, fontSize: '.82rem' }}><Rows3 size={15} /> {t('Gestapelt')}</button>
      </div>
      )}
      {showSections && visibleChildren.length > 0 && (
        <ul className="section-overview" aria-label={t('Status der Formularteile')}>
          {visibleChildren.map(child => {
            const key = instanceKey(child);
            const pageTitle = composition.pages.find(item => item.blocks.some(block => block.id === child.blockId))?.title;
            return (
              <li key={key}>
                <span>
                  {composition.pages.length > 1 && <small>{pageTitle}</small>}
                  {sectionName(child)}
                </span>
                <span className={needsAttention(child) ? 'section-issues' : undefined}>
                  {child.status === 'submitted' && <CheckCircle2 size={15} />}
                  {sectionStatus(child)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </header>
    {!suppliedContext && (
      <div className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: '.75rem', alignItems: 'end', marginBottom: '1rem' }}><label className="form-label">Patient<select className="form-input" value={patients.find((item) => item.patientId === patientId)?.id || ''} onChange={(event) => { const selected = patients.find((item) => item.id === event.target.value); if (selected) { setPatientId(selected.patientId); setNamespace(selected.patientNamespace || selected.namespace || ''); setEhrId(selected.ehrId || ''); } else { setPatientId(''); setNamespace(''); setEhrId(''); } reset(); }}><option value="">{t('Patient auswählen…')}</option>{patients.map((item) => <option key={item.id} value={item.id}>{[item.lastName, item.firstName].filter(Boolean).join(', ') || item.patientId} · {item.patientId}</option>)}</select><input className="form-input" style={{ marginTop: '.4rem' }} value={patientId} onChange={(event) => { setPatientId(event.target.value); reset(); }} placeholder={t('Patient-ID / EHR-ID')} /></label><label className="form-label">Namespace<input className="form-input" value={namespace} onChange={(event) => { setNamespace(event.target.value); reset(); }} /></label><label className="form-label">{t('EHR-ID (optional)')}<input className="form-input" value={ehrId} onChange={(event) => { setEhrId(event.target.value); reset(); }} /></label><label className="form-label">{t('Modus')}<select className="form-input" value={mode} onChange={(event) => { setMode(event.target.value as Mode); reset(); }}><option value="create">{t('Neu')}</option><option value="edit">{t('Bearbeiten')}</option><option value="prefill">{t('Vorausfüllen')}</option><option value="view">{t('Ansehen')}</option></select></label><button className="btn" onClick={() => void startVisible()} disabled={!contextReady}><RefreshCw size={16} /> {t('Öffnen')}</button></div>
    )}
    {error && <p role="alert">
      {error} <button type="button" className="btn btn-secondary" onClick={() => {
        setError('');
        void startVisible();
      }}>{t('Erneut laden')}</button>
    </p>}
    <div ref={editingArea} className="clinical-content">
    {!contextReady ? (
      <div className="card" style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>{t('Wähle einen Patienten mit EHR-ID. Erst dann werden Formulare und klinische Daten als fortsetzbarer Vorgang geladen.')}</div>
    ) : viewMode === 'stacked' ? (
      <ClinicalStack sections={composition.pages.map((candidate) => ({ id: candidate.id, hidden: hiddenPageIds.has(candidate.id), title: candidate.title, description: candidate.description, content: renderPageGrid(candidate) }))} />
    ) : (
      <>
        {composition.pages.length > 1 && <ClinicalTabs tabs={composition.pages.filter((candidate) => !hiddenPageIds.has(candidate.id)).map((candidate) => ({ id: candidate.id, label: candidate.title }))} activeId={page.id} onSelect={(pageId) => void switchView(() => setPageIndex(composition.pages.findIndex(candidate => candidate.id === pageId)))} />}
        {page.description && <p style={{ color: 'var(--text-muted)', margin: '0 0 1rem' }}>{page.description}</p>}
        {composition.pages.map(candidate => (
          <div key={candidate.id} hidden={candidate.id !== page.id || hiddenPageIds.has(candidate.id)}>
            {renderPageGrid(candidate)}
          </div>
        ))}
      </>
    )}
    </div>
    {/* The bar stays in sight, so what became of a click is said there and not below it. */}
    {(canSave || transactionError || notice) && (
      <footer className="clinical-actions">
        <div className="clinical-outcome">
          {transactionError && <p role="alert">{transactionError}</p>}
          {notice && <p role="status">{notice}</p>}
          {canSave && !transactionError && !notice && <span role="status">{anyDirty ? t('Ungespeicherte Änderungen') : ''}</span>}
        </div>
        {canSave && <>
          <button className="btn btn-secondary" onClick={() => void validateAll()} disabled={processing}>
            <CheckCircle2 size={16} /> {checking ? t('Prüft…') : t('Alle prüfen')}
          </button>
          <button className="btn btn-primary" onClick={() => void finalizeAll()} disabled={processing}>
            {committing ? <Loader2 size={16} /> : <Save size={16} />} {committing ? t('Speichert…') : t('Alle finalisieren')}
          </button>
        </>}
        {savedHere && <>
          <button type="button" className="btn btn-secondary" onClick={fillInAgain}><Plus size={16} /> {t('Erneut ausfüllen')}</button>
          <button type="button" className="btn btn-primary" onClick={() => navigate(returnUrl)}>{returnUrl.startsWith('/patients/') ? t('Zur Patientenakte') : t('Fertig')}</button>
        </>}
      </footer>
    )}
    {session && debugMode && !embedded && auth.permissions.includes('system.configure') && (
      <TechnicalDetails key={session.id} sessionId={session.id} encounterId={encounterId || undefined}
        refreshKey={`${session.revision}:${session.children.map(child => child.revision).join()}:${committing}`}
        sectionName={(id) => { const child = session.children.find(item => item.sessionId === id); return child && sectionName(child); }} />
    )}
    {review && <SaveOverviewDialog items={review} onCancel={() => setReview(null)} onConfirm={() => { setReview(null); void commitTransaction(); }} />}
    {pendingNav && (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
        <div style={{ background: 'var(--bg-card)', borderRadius: 10, padding: '1.5rem', maxWidth: 420, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.2)' }}>
          <h3 style={{ marginTop: 0 }}>{t('Ungespeicherte Änderungen')}</h3>
          <p>{t('Wie möchten Sie mit den offenen Änderungen umgehen?')}</p>
          {transactionError && <p style={{ color: 'var(--danger)', display: 'flex', alignItems: 'flex-start', gap: '.35rem', fontSize: '.85rem' }}><AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} /> {transactionError}</p>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem', marginTop: '1rem' }}>
            <button className="btn btn-secondary" onClick={() => setPendingNav(null)}>{t('Weiter bearbeiten')}</button>
            <button className="btn btn-primary" disabled={processing} onClick={() => void switchView(() => {
              setPendingNav(null);
              pendingNav();
            })}>{t('Entwürfe speichern und verlassen')}</button>
            <button className="btn" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }} onClick={() => { const go = pendingNav; setPendingNav(null); go?.(); }}>{t('Änderungen verwerfen und verlassen')}</button>
          </div>
        </div>
      </div>
    )}
  </div>;
}
