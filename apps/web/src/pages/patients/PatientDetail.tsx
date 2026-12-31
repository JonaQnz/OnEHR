import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import '../clinicalRuntime.css';
import { API_BASE_URL } from '../../integration/apiBaseUrl';
import { inReadersLanguage } from '../../integration/formLanguage';
import {
  Activity,
  ArrowLeft,
  Bug,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  ExternalLink,
  FileText,
  FolderArchive,
  History,
  Plus,
} from 'lucide-react';
import { currentLocale, getCompositionDefinition, type FormRuntimeMode, type JsonValue, t } from 'core';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useDebugMode } from '../../hooks/useDebugMode';
import { FollowUpSteps } from '../../components/FollowUpSteps';
import { useAuth } from '../../App';
import StoredForm, { versionsHere, type StoredForms } from './StoredForm';
import { selectCockpitForm, type CockpitLineSetting } from './cockpitForm';
import { templateName } from '../mappings/titles';

// Code-split like every other routed page (see App.tsx's own React.lazy
// calls) - PatientDetail is visited far more often than a patient actually
// having a published Klinisches Cockpit, so this shouldn't inflate every
// patient page's bundle regardless of whether the tab ends up used.
const CompositionRuntime = lazy(() => import('../CompositionRuntime'));

const API = API_BASE_URL;

interface PatientRecord {
  id: string;
  patientId: string;
  namespace?: string;
  patientNamespace?: string;
  firstName: string;
  lastName: string;
  birthDate?: string | null;
  gender?: string | null;
  ehrId?: string | null;
  origin?: 'native' | 'imported';
  hasPersonArchetype?: boolean;
  createdAt: string;
}

interface FormLayoutElement {
  id?: string;
  label?: string;
  name?: string;
  options?: Array<{ value: string; text: string }>;
  children?: FormLayoutElement[];
}

interface StoredForm {
  id: string;
  parent_id?: string | null;
  form_uid?: string | null;
  content_checksum?: string | null;
  name: string;
  storedName?: string;
  version: string;
  status: string;
  createdAt: string;
  canonical_json?: {
    layout?: FormLayoutElement;
    sourceTemplates?: Array<{ id?: string }>;
    extensions?: Record<string, unknown>;
  };
}

type SessionStatus = 'draft' | 'in_progress' | 'ready' | 'submitted' | 'failed' | 'cancelled';

interface CompositionSessionRecord {
  id: string;
  compositionFormId: string;
  compositionVersion: string;
  children?: { sessionId?: string; blockId: string; formId: string; instanceIndex?: number }[];
  patientId: string;
  patientNamespace?: string;
  ehrId?: string;
  mode: FormRuntimeMode;
  status: SessionStatus;
  progress: { total: number; started: number; ready: number; submitted: number };
  createdAt: string;
  updatedAt: string;
}

interface FormSessionRecord {
  id: string;
  formId: string;
  formVersion: string;
  patientId: string;
  patientNamespace?: string;
  ehrId?: string;
  status: SessionStatus;
  values: Record<string, unknown>;
  revision: number;
  providerId?: string;
  providerReference?: string;
  createdAt: string;
  updatedAt: string;
}

// Mirrors IntegrationCallLog (apps/api/prisma/schema.prisma) - raw capture
// of every outbound FHIR/openEHR write, kept for later download/curation
// into a Bruno collection. Only shown here in the "Debug" tab (see
// useDebugMode) since a real request/response body is not something a
// clinician needs to see day to day.
interface IntegrationCallLogRow {
  id: string;
  protocol: 'fhir' | 'openehr';
  resourceType: string;
  operation: string;
  method: string;
  url: string;
  statusCode: number | null;
  success: boolean;
  errorMessage: string | null;
  ehrId: string | null;
  patientId: string | null;
  fhirPatientId: string | null;
  createdAt: string;
}

interface IntegrationCallLogFull extends IntegrationCallLogRow {
  requestBody: unknown;
  responseBody: unknown;
}

function downloadJson(data: unknown, filename: string) {
  if (data === null || data === undefined) return;
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

// Downloads whatever binary the API sends back (used for the Bruno .zip
// export - JSON.stringify isn't applicable there) and saves it under the
// filename the server proposed via Content-Disposition, falling back to a
// generic name if that header is missing.
async function downloadFile(url: string, fallbackFilename: string): Promise<void> {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || body.message || t('Download fehlgeschlagen ({status})', { status: response.status }));
  }
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : fallbackFilename;
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

interface FieldDescriptor {
  label: string;
  options: Map<string, string>;
}

type PatientTab = 'cockpit' | 'documents' | 'overview' | 'data' | 'versions' | 'kis' | 'clinicalCompositions' | 'debug';

// 'cockpit' is prepended separately in the render (only when a "Klinisches
// Cockpit" Form is actually published for this instance) rather than listed
// here statically, so installs without that Form see the tab bar exactly as
// before.
const TABS: Array<{ id: PatientTab; label: string }> = [
  { id: 'documents', label: t('Formulare und Dokumente') },
  { id: 'overview', label: t('Übersicht') },
  { id: 'data', label: t('Daten') },
  { id: 'versions', label: t('Versionen') },
  { id: 'clinicalCompositions', label: t('Klinische Compositions') },
  { id: 'kis', label: t('KIS-Arbeitsplatz') },
];

interface KisWorkflow {
  id: string;
  title: string;
  detail: string;
  /** Name of the template without the prefix of its publisher and without its version. */
  template: string;
  mode: FormRuntimeMode;
}

const KIS_WORKFLOWS: KisWorkflow[] = [
  { id: 'service-request', title: t('Laborauftrag'), detail: t('Neuen Auftrag für das Labor anlegen.'), template: 'ServiceRequest', mode: 'create' },
  { id: 'specimen', title: t('Probe erfassen'), detail: t('Neue Probe im Kontext eines Auftrags dokumentieren.'), template: 'Specimen', mode: 'create' },
  { id: 'observation-lab', title: t('Laborwerte übernehmen'), detail: t('Vorhandene Laborwerte laden und ergänzen.'), template: 'ObservationLab', mode: 'prefill' },
  { id: 'diagnostic-report', title: t('Laborbefund'), detail: t('Neuen diagnostischen Laborbericht dokumentieren.'), template: 'DiagnosticReportLab', mode: 'create' },
  { id: 'diagnosis', title: t('Diagnose'), detail: t('Bestehende Diagnose laden und versioniert bearbeiten.'), template: 'Diagnosis', mode: 'edit' },
  { id: 'procedure', title: t('Prozedur'), detail: t('Neue Prozedur dokumentieren.'), template: 'Procedure', mode: 'create' },
  { id: 'medication-administration', title: t('Medikamentengabe'), detail: t('Neue Medikamentengabe erfassen.'), template: 'MedicationAdministration', mode: 'create' },
  { id: 'medication-statement', title: t('Medikationsplan'), detail: t('Bestehenden Medikationsplan laden und versionieren.'), template: 'MedicationStatement', mode: 'edit' },
  { id: 'person', title: t('Stammdaten'), detail: t('Personendaten aus der bestehenden Composition bearbeiten.'), template: 'Person', mode: 'edit' },
];

const STATUS_LABELS: Record<SessionStatus, string> = {
  draft: t('Entwurf'),
  in_progress: t('In Bearbeitung'),
  ready: t('Bereit'),
  submitted: t('Abgesendet'),
  failed: t('Fehlgeschlagen'),
  cancelled: t('Abgebrochen'),
};

const STATUS_COLORS: Record<SessionStatus, { background: string; color: string; border: string }> = {
  draft: { background: '#f8fafc', color: '#475569', border: '#cbd5e1' },
  in_progress: { background: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  ready: { background: '#fefce8', color: '#854d0e', border: '#fde68a' },
  submitted: { background: '#f0fdf4', color: '#15803d', border: '#bbf7d0' },
  failed: { background: '#fef2f2', color: '#b91c1c', border: '#fecaca' },
  cancelled: { background: '#f8fafc', color: '#64748b', border: '#cbd5e1' },
};

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    credentials: 'include',
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || body.message || t('Anfrage fehlgeschlagen ({status})', { status: response.status }));
  }
  return body as T;
}

function formatDateTime(value?: string): string {
  if (!value) return '–';
  return new Intl.DateTimeFormat(currentLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function isCompositionForm(form: StoredForm): boolean {
  return Boolean(form.canonical_json?.extensions?.['watehr.composition']);
}

function sessionQuery(patient: PatientRecord) {
  const params = new URLSearchParams({ patientId: patient.patientId });
  const namespace = patient.patientNamespace || patient.namespace;
  if (namespace) params.set('patientNamespace', namespace);
  return params;
}

function compositionUrl(item: CompositionSessionRecord, patient: PatientRecord, returnUrl: string, part?: { blockId: string; id: string }) {
  const params = new URLSearchParams({
    patientId: patient.patientId,
    patientNamespace: item.patientNamespace || patient.namespace || '',
    ehrId: item.ehrId || patient.ehrId || '',
    sessionId: item.id,
    mode: item.mode,
    returnUrl,
  });
  if (part) {
    params.set('blockId', part.blockId);
    params.set('childSessionId', part.id);
  }
  return `/compositions/${encodeURIComponent(item.compositionFormId)}?${params}`;
}

function patientFormUrl(form: StoredForm, patient: PatientRecord, returnUrl: string): string {
  const params = new URLSearchParams({ patientId: patient.patientId, forceNew: 'true', returnUrl });
  if (patient.namespace) params.set('patientNamespace', patient.namespace);
  if (patient.ehrId) params.set('ehrId', patient.ehrId);
  return `/compositions/${encodeURIComponent(form.id)}?${params}`;
}

function collectFieldDescriptors(
  element: FormLayoutElement | undefined,
  target = new Map<string, FieldDescriptor>(),
): Map<string, FieldDescriptor> {
  if (!element) return target;
  if (element.id) {
    target.set(element.id, {
      label: element.label || element.name || element.id,
      options: new Map((element.options || []).map((option) => [option.value, option.text])),
    });
  }
  for (const child of element.children || []) collectFieldDescriptors(child, target);
  return target;
}

function displayValue(value: unknown, descriptor?: FieldDescriptor): string {
  if (value === null || value === undefined || value === '') return '–';
  if (typeof value === 'boolean') return value ? t('Ja') : t('Nein');
  if (typeof value === 'string') return descriptor?.options.get(value) || value;
  if (typeof value === 'number') return new Intl.NumberFormat(currentLocale()).format(value);
  if (Array.isArray(value)) {
    return value.map((item) => displayValue(item, descriptor)).join(', ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.magnitude !== undefined) {
      return `${displayValue(record.magnitude)}${record.unit ? ` ${String(record.unit)}` : ''}`;
    }
    return JSON.stringify(value);
  }
  return String(value);
}

function statusBadge(status: SessionStatus) {
  const colors = STATUS_COLORS[status];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '0.2rem 0.55rem',
        borderRadius: '999px',
        border: `1px solid ${colors.border}`,
        background: colors.background,
        color: colors.color,
        fontSize: '0.75rem',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

function EmptyState({ icon, title, detail }: { icon: React.ReactNode; title: string; detail?: string }) {
  return (
    <div style={{ padding: '4rem 2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
      <div style={{ opacity: 0.55, marginBottom: '1rem' }}>{icon}</div>
      <strong style={{ display: 'block', color: 'var(--text-main)', marginBottom: detail ? '0.35rem' : 0 }}>
        {title}
      </strong>
      {detail && <span style={{ fontSize: '0.9rem' }}>{detail}</span>}
    </div>
  );
}

export default function PatientDetail() {
  const { id } = useParams();
  // Same permission the standalone /compositions/:id route enforces via
  // <Protected permission="form.execute">. Checked here (not by wrapping
  // the embedded CompositionRuntime in <Protected>) so a user without it
  // simply never sees the Cockpit tab, instead of the tab rendering and
  // <Protected>'s <Navigate> then yanking the whole app to "/".
  const canExecuteForms = useAuth().permissions.includes('form.execute');
  // Same permission that gates the underlying /admin/ehrbase/call-logs
  // endpoints server-side - a user without it would just get a 403, so the
  // tab is hidden rather than shown-and-failing.
  const canConfigureSystem = useAuth().permissions.includes('system.configure');
  const [debugMode] = useDebugMode();
  const showDebugTab = canConfigureSystem && debugMode;
  const [patient, setPatient] = useState<PatientRecord | null>(null);
  useDocumentTitle(patient ? [patient.lastName, patient.firstName].filter(Boolean).join(', ') || patient.patientId : 'Patient');
  const [forms, setForms] = useState<StoredForm[]>([]);
  const [sessions, setSessions] = useState<FormSessionRecord[]>([]);
  const [compositionSessions, setCompositionSessions] = useState<CompositionSessionRecord[]>([]);
  const [clinicalCompositions, setClinicalCompositions] = useState<any[]>([]);
  const [repositoryError, setRepositoryError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showFormModal, setShowFormModal] = useState(false);
  const [activeTab, setActiveTab] = useState<PatientTab>('documents');
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [selectedDataSessionId, setSelectedDataSessionId] = useState('');
  const [workflowForm, setWorkflowForm] = useState<{ id: string; mode: FormRuntimeMode } | null>(null);
  const [callLogs, setCallLogs] = useState<IntegrationCallLogRow[]>([]);
  const [callLogsLoading, setCallLogsLoading] = useState(false);
  const [callLogsError, setCallLogsError] = useState('');
  const [expandedCallLogId, setExpandedCallLogId] = useState<string | null>(null);
  const [expandedCallLogDetail, setExpandedCallLogDetail] = useState<IntegrationCallLogFull | null>(null);
  const [expandedCallLogLoading, setExpandedCallLogLoading] = useState(false);
  const [exportingBruno, setExportingBruno] = useState<'patient' | 'all' | null>(null);
  const [exportError, setExportError] = useState('');
  const [ehrStatus, setEhrStatus] = useState<{ isQueryable: boolean; isModifiable: boolean } | null>(null);
  const [ehrStatusLoading, setEhrStatusLoading] = useState(false);
  const [ehrStatusError, setEhrStatusError] = useState('');
  const [ehrStatusSaving, setEhrStatusSaving] = useState<'isQueryable' | 'isModifiable' | null>(null);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setWorkflowForm(null);

    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const patientData = await request<PatientRecord>(
          `/patients/${encodeURIComponent(id)}`,
          controller.signal,
        );
        const query = sessionQuery(patientData);
        const [formData, sessionData, compSessionData, compSessionData2] = await Promise.all([
          request<StoredForm[]>('/forms', controller.signal),
          request<FormSessionRecord[]>(
            `/form-sessions?${query}`,
            controller.signal,
          ),
          request<CompositionSessionRecord[]>(
            `/composition-sessions?${query}`,
            controller.signal,
          ),
          request<any[]>(
            `/patients/${encodeURIComponent(id)}/compositions`,
            controller.signal,
          ).catch((reason: Error) => { if (reason.name === 'AbortError') throw reason; return reason; }),
        ]);
        setPatient({ ...patientData, namespace: patientData.patientNamespace || patientData.namespace });
        setForms(formData.map((form) => ({ ...inReadersLanguage(form), storedName: form.name })));
        setSessions(sessionData);
        setCompositionSessions(compSessionData);
        // Without the repository the record still opens: drafts and sessions are stored in onEHR itself.
        setRepositoryError(compSessionData2 instanceof Error ? compSessionData2.message : '');
        setClinicalCompositions(compSessionData2 instanceof Error ? [] : compSessionData2);
        const firstWithData = sessionData.find((session) => Object.keys(session.values || {}).length > 0);
        setSelectedDataSessionId(firstWithData?.id || '');
      } catch (reason) {
        if ((reason as Error).name !== 'AbortError') {
          setError(reason instanceof Error ? reason.message : t('Patientenakte konnte nicht geladen werden.'));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void load();
    return () => controller.abort();
  }, [id]);

  // The filled-in forms in EHRbase, also those another installation saved. Apart
  // from the rest, so that a slow EHRbase does not hold up the record.
  const [storedForms, setStoredForms] = useState<StoredForms>();
  const loadStoredForms = useCallback(async (patientId: string, signal: AbortSignal) => {
    const found = await request<StoredForms>(`/patients/${encodeURIComponent(patientId)}/form-instances`, signal).catch(() => undefined);
    if (signal.aborted) return;
    setStoredForms((known) => (Array.isArray(found?.instances) ? found : { instances: known?.instances ?? [], unreadable: known?.unreadable ?? 0, current: false }));
  }, []);
  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    setStoredForms(undefined);
    void loadStoredForms(id, controller.signal);
    return () => controller.abort();
  }, [id, loadStoredForms]);

  // Loaded lazily (only once the Debug tab is actually opened, not on every
  // patient page visit) - these are raw request/response bodies, not
  // something worth fetching unless a debugger asked to see them.
  useEffect(() => {
    if (activeTab !== 'debug' || !showDebugTab || !patient) return undefined;
    const controller = new AbortController();
    setCallLogsLoading(true);
    setCallLogsError('');
    const params = new URLSearchParams({ limit: '100' });
    if (patient.ehrId) params.set('ehrId', patient.ehrId);
    params.set('patientId', patient.patientId);
    request<{ logs: IntegrationCallLogRow[] }>(`/admin/ehrbase/call-logs?${params.toString()}`, controller.signal)
      .then((data) => setCallLogs(data.logs))
      .catch((reason) => {
        if ((reason as Error).name !== 'AbortError') {
          setCallLogsError(reason instanceof Error ? reason.message : t('Aufrufprotokolle konnten nicht geladen werden.'));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setCallLogsLoading(false); });
    return () => controller.abort();
  }, [activeTab, showDebugTab, patient]);

  // Debug mode can be switched off (from the sidebar) while its tab is
  // still active - snap back to the default tab rather than leaving an
  // active-but-now-hidden tab showing a blank panel.
  useEffect(() => {
    if (activeTab === 'debug' && !showDebugTab) setActiveTab('documents');
  }, [activeTab, showDebugTab]);

  // EHR_STATUS flags (is_queryable/is_modifiable) - same lazy-load-on-tab-
  // open pattern as the Debug tab's call logs above, admin-gated the same
  // way. EHR-wide, not per Form-Session - see ehrStatusService.ts.
  useEffect(() => {
    if (activeTab !== 'overview' || !canConfigureSystem || !patient?.ehrId) return undefined;
    const controller = new AbortController();
    setEhrStatusLoading(true);
    setEhrStatusError('');
    request<{ isQueryable: boolean; isModifiable: boolean }>(`/patients/${patient.id}/ehr-status`, controller.signal)
      .then(setEhrStatus)
      .catch((reason) => {
        if ((reason as Error).name !== 'AbortError') {
          setEhrStatusError(reason instanceof Error ? reason.message : t('EHR-Status konnte nicht geladen werden.'));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setEhrStatusLoading(false); });
    return () => controller.abort();
  }, [activeTab, canConfigureSystem, patient?.id, patient?.ehrId]);

  const updateEhrStatusFlag = async (flag: 'isQueryable' | 'isModifiable', value: boolean) => {
    if (!patient) return;
    if (flag === 'isModifiable' && !value) {
      const confirmed = window.confirm(t('Akte wirklich sperren? Damit können keine neuen Formulare/Compositions mehr für diesen Patienten abgesendet werden, bis sie wieder entsperrt wird.'));
      if (!confirmed) return;
    }
    setEhrStatusSaving(flag);
    setEhrStatusError('');
    try {
      const response = await fetch(`${API}/patients/${patient.id}/ehr-status`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [flag]: value }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || body.message || t('Anfrage fehlgeschlagen ({status})', { status: response.status }));
      setEhrStatus(body);
    } catch (error) {
      setEhrStatusError(error instanceof Error ? error.message : t('EHR-Status konnte nicht gespeichert werden.'));
    } finally {
      setEhrStatusSaving(null);
    }
  };

  const exportBrunoFolder = async (scope: 'patient' | 'all') => {
    if (!patient) return;
    setExportingBruno(scope);
    setExportError('');
    try {
      const params = new URLSearchParams();
      if (scope === 'patient') {
        if (patient.ehrId) params.set('ehrId', patient.ehrId);
        params.set('patientId', patient.patientId);
        params.set('folderName', `${patient.firstName} ${patient.lastName}`.trim() || patient.patientId);
      } else {
        params.set('folderName', t('Alle FHIR-openEHR-Aufrufe'));
      }
      await downloadFile(`${API}/admin/ehrbase/call-logs/export/bruno?${params.toString()}`, 'bruno-export.zip');
    } catch (reason) {
      setExportError(reason instanceof Error ? reason.message : t('Bruno-Export fehlgeschlagen.'));
    } finally {
      setExportingBruno(null);
    }
  };

  const toggleCallLog = (logId: string) => {
    if (expandedCallLogId === logId) {
      setExpandedCallLogId(null);
      setExpandedCallLogDetail(null);
      return;
    }
    setExpandedCallLogId(logId);
    setExpandedCallLogDetail(null);
    setExpandedCallLogLoading(true);
    request<IntegrationCallLogFull>(`/admin/ehrbase/call-logs/${encodeURIComponent(logId)}`)
      .then(setExpandedCallLogDetail)
      .catch((reason) => setCallLogsError(reason instanceof Error ? reason.message : t('Details konnten nicht geladen werden.')))
      .finally(() => setExpandedCallLogLoading(false));
  };

  const formsById = useMemo(
    () => new Map(forms.map((form) => [form.id, form])),
    [forms],
  );

  const allSessions = useMemo(() => {
    // A form definition may occur in multiple documents or on its own.
    // Only group the exact instances attached to this patient's compositions.
    const byId = new Map(sessions.map(row => [row.id, row]));
    const attached = new Set<string>();
    const documents = compositionSessions.map(parent => {
      let updatedAt = parent.updatedAt;
      const parts = (parent.children || []).flatMap(child => {
        const row = child.sessionId && byId.get(child.sessionId);
        if (!row || row.patientId !== parent.patientId || (row.patientNamespace || '') !== (parent.patientNamespace || '')) return [];
        attached.add(row.id);
        if (Date.parse(row.updatedAt) > Date.parse(updatedAt)) updatedAt = row.updatedAt;
        return [{ ...row, blockId: child.blockId, instanceIndex: child.instanceIndex }];
      });
      return { ...parent, type: 'composition' as const, parts, updatedAt,
        title: formsById.get(parent.compositionFormId)?.name || t('Zusammengesetztes Formular') };
    });
    // A section changed later has a new session, which takes the place of the old one in its form.
    const documentOf = (row: FormSessionRecord) => row.status === 'submitted' ? row.providerReference?.split('/').pop()?.split('::')[0] : undefined;
    const inForms = new Set([...attached].map(rowId => documentOf(byId.get(rowId)!)));
    const replaced = (row: FormSessionRecord) => Boolean(documentOf(row)) && inForms.has(documentOf(row));
    // What this installation filled in itself is there already, with the same ID.
    const here = new Set(compositionSessions.map(row => row.id));
    return [
      ...(storedForms?.instances || []).filter(form => !here.has(form.id)).map(form => ({
        type: 'stored' as const, id: form.id, form, title: versionsHere(forms, form).exact?.name || form.formName,
        status: 'submitted' as const, updatedAt: form.savedAt,
      })),
      ...sessions.filter(row => !attached.has(row.id) && !replaced(row)).map(row => ({
        ...row, type: 'form' as const, title: formsById.get(row.formId)?.name || t('Unbekanntes Formular'),
      })),
      ...documents,
    ].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }, [sessions, compositionSessions, formsById, storedForms, forms]);

  const publishedForms = useMemo(() => {
    const grouped = new Map<string, StoredForm>();
    for (const form of forms) {
      if (form.status !== 'published') continue;
      const groupId = form.parent_id || form.id;
      const current = grouped.get(groupId);
      if (!current || new Date(current.createdAt).getTime() < new Date(form.createdAt).getTime()) {
        grouped.set(groupId, form);
      }
    }
    return [...grouped.values()].sort((left, right) => left.name.localeCompare(right.name, currentLocale()));
  }, [forms]);

  // Only Forms (Compositions) can be started directly for a patient - a
  // bare Form Section has nowhere to hang shared/general data or widgets,
  // and the backend now rejects launching one standalone anyway (see
  // formSessionService's assertFormSectionLaunchAllowed). Form Sections
  // still show up everywhere else (session lists, template lookups) via
  // the unfiltered publishedForms/formsById - only the "start something
  // new for this patient" picker is restricted.
  const launchableForms = useMemo(
    () => publishedForms.filter(isCompositionForm),
    [publishedForms],
  );

  // Klinisches Cockpit is bound as the fixed per-patient start page - but
  // integrated as the default tab of this same page (embedded inline),
  // not a separate destination: the other tabs and the "Neues Formular"
  // picker stay visible and reachable at all times, exactly as before.
  // The configured form line id from Config wins exclusively; only when the
  // setting loaded empty (the transition period before it is configured) do
  // we fall back to the legacy name match - that keeps working across
  // republishes and a full rebuild of the Form.
  // Non-essential setting: never blocks the page render and never sets the
  // page error state. Nothing is resolved while the setting is still loading
  // or after its fetch failed - mounting the Cockpit starts a composition
  // session, so a form of the wrong line must never be mounted.
  const [cockpitLineSetting, setCockpitLineSetting] = useState<CockpitLineSetting>(undefined);
  useEffect(() => {
    let cancelled = false;
    void fetch(`${API}/config/runtime-defaults`, { credentials: 'include' })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((data: { patientCockpitFormParentId?: unknown } | undefined) => {
        if (!cancelled) setCockpitLineSetting(typeof data?.patientCockpitFormParentId === 'string' ? data.patientCockpitFormParentId : null);
      })
      .catch(() => { if (!cancelled) setCockpitLineSetting(null); });
    return () => { cancelled = true; };
  }, []);
  const cockpitForm = useMemo(
    () => (canExecuteForms ? selectCockpitForm(launchableForms, cockpitLineSetting) : undefined),
    [launchableForms, canExecuteForms, cockpitLineSetting],
  );
  // Switches to the Cockpit tab the first time it becomes available (forms
  // load asynchronously, so it's usually not there on the very first
  // render) - but only until the user has actually clicked a tab
  // themselves, so it never yanks them away from a tab they picked.
  const [userPickedTab, setUserPickedTab] = useState(false);
  useEffect(() => {
    if (!userPickedTab && cockpitForm) setActiveTab('cockpit');
  }, [cockpitForm, userPickedTab]);
  // A Cockpit that vanishes (e.g. the setting points at a line without a
  // published form) must not leave its tab active with a blank panel.
  useEffect(() => {
    if (activeTab === 'cockpit' && !cockpitForm) setActiveTab('documents');
  }, [activeTab, cockpitForm]);
  const selectTab = (tab: PatientTab) => { setUserPickedTab(true); setActiveTab(tab); };

  const sessionsWithData = useMemo(
    () => sessions.filter((session) => Object.keys(session.values || {}).length > 0),
    [sessions],
  );

  const selectedDataSession = sessionsWithData.find(
    (session) => session.id === selectedDataSessionId,
  ) || sessionsWithData[0];

  const submittedCount = allSessions.filter((session) => session.status === 'submitted').length;
  const openCount = allSessions.filter((session) => ['draft', 'in_progress', 'ready'].includes(session.status)).length;
  const distinctFormCount = new Set(allSessions.map(session => session.type === 'form' ? session.formId : session.type === 'stored' ? versionsHere(forms, session.form).exact?.id || session.form.formId : session.compositionFormId)).size;
  const latestSession = allSessions[0];

  const formName = (session: FormSessionRecord) => formsById.get(session.formId)?.name || t('Unbekanntes Formular');

  // Resolve template links once per catalog update. A section can belong to
  // several published forms, so the operator chooses which host to open.
  const workflowForms = useMemo(() => {
    const byTemplate = new Map<string, Set<StoredForm>>();
    const byLine = new Map(publishedForms.map(form => [form.parent_id || form.id, form]));
    for (const form of launchableForms) {
      let definition;
      try {
        definition = getCompositionDefinition(form.canonical_json?.extensions as Record<string, JsonValue>);
      } catch {
        // An invalid legacy definition cannot serve as a workflow host.
        continue;
      }
      for (const page of definition?.pages || []) {
        for (const block of page.blocks) {
          if (block.type !== 'form') continue;
          const section = formsById.get(block.formId);
          const published = byLine.get(section?.parent_id || block.formId) || section;
          for (const template of published?.canonical_json?.sourceTemplates || []) {
            if (!template.id) continue;
            const name = templateName(template.id);
            const matches = byTemplate.get(name) || new Set<StoredForm>();
            matches.add(form);
            byTemplate.set(name, matches);
          }
        }
      }
    }
    return byTemplate;
  }, [launchableForms, formsById, publishedForms]);

  const [listError, setListError] = useState('');
  const loadedPatient = useRef<PatientRecord | null>(null);
  useEffect(() => {
    if (loadedPatient.current !== patient) {
      loadedPatient.current = patient;
      setListError('');
      return; // the initial patient request already included both lists
    }
    if (!patient || (activeTab === 'kis' && workflowForm) || (activeTab !== 'kis' && activeTab !== 'documents')) return;
    const controller = new AbortController();
    const query = sessionQuery(patient);
    void Promise.all([
      request<FormSessionRecord[]>(`/form-sessions?${query}`, controller.signal),
      request<CompositionSessionRecord[]>(`/composition-sessions?${query}`, controller.signal),
    ]).then(([forms, compositions]) => {
      if (controller.signal.aborted) return;
      setSessions(forms);
      setCompositionSessions(compositions);
      setListError('');
      // Only now: a form that was just saved here must not look like one from elsewhere.
      return loadStoredForms(patient.id, controller.signal);
    }).catch(() => {
      if (!controller.signal.aborted) setListError(t('Dokumentliste konnte nicht aktualisiert werden.'));
    });
    return () => controller.abort();
  }, [patient, workflowForm, activeTab, loadStoredForms]);

  const sessionEntries = (session: FormSessionRecord) => {
    const descriptors = collectFieldDescriptors(formsById.get(session.formId)?.canonical_json?.layout);
    return Object.entries(session.values || {}).map(([fieldId, value]) => ({
      id: fieldId,
      label: descriptors.get(fieldId)?.label || fieldId,
      value: displayValue(value, descriptors.get(fieldId)),
    }));
  };

  if (loading) return <div style={{ padding: '2rem' }}>{t('Lade Patientenakte…')}</div>;
  if (error) {
    return (
      <div style={{ padding: '2rem', maxWidth: '900px', margin: '0 auto' }}>
        <div role="alert" className="card" style={{ color: '#b91c1c' }}>{error}</div>
        <p><Link to="/patients">{t('Zur Patientenübersicht')}</Link></p>
      </div>
    );
  }
  if (!patient) return <div style={{ padding: '2rem' }}>{t('Patient nicht gefunden.')}</div>;

  // The Cockpit Composition is mounted directly as a real component here -
  // NOT an iframe of the standalone /compositions/:id page. An iframe would
  // nest a second whole app page (its own header, patient-picker fallback,
  // "Zurück"-link) inside this one; rendering CompositionRuntime itself
  // means its cards, page-tabs (Übersicht, Zeitleiste, Labor...) and block
  // launches become native DOM in this tab, sharing this page's patient
  // context instead of re-deriving it behind an iframe boundary. The
  // `embedded` prop drops CompositionRuntime's own now-redundant page
  // chrome (its outer padding/max-width and "Zurück zur Patientenakte"
  // link - this tab already has both, one level up).
  const renderCockpit = (form: StoredForm) => (
    <Suspense fallback={<div className="card" style={{ padding: '2rem', color: 'var(--text-muted)' }}>{t('Klinisches Cockpit wird geladen…')}</div>}>
      <CompositionRuntime
        key={patient.id + ':' + form.id}
        formId={form.id}
        initialPatientId={patient.patientId}
        initialNamespace={patient.namespace}
        initialEhrId={patient.ehrId || undefined}
        embedded
      />
    </Suspense>
  );

  const storedFormsNote = !storedForms ? t('Gespeicherte Formulare aus EHRbase werden geladen …') : [
    !storedForms.current && t('EHRbase hat nicht geantwortet. Gespeicherte Formulare erscheinen im zuletzt bekannten Stand, einzelne können fehlen.'),
    storedForms.unreadable > 0 && (storedForms.unreadable === 1 ? t('1 Formular ist in EHRbase unvollständig gespeichert und fehlt in dieser Liste.')
      : t('{count} Formulare sind in EHRbase unvollständig gespeichert und fehlen in dieser Liste.', { count: storedForms.unreadable })),
  ].filter(Boolean).join(' ');

  const renderDocuments = () => (
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      {storedFormsNote && <p role="status" style={{ margin: 0, padding: '1rem 1.25rem', borderBottom: '1px solid var(--border)', color: storedForms ? '#b45309' : 'var(--text-muted)', fontSize: '0.85rem' }}>{storedFormsNote}</p>}
      {allSessions.length === 0 && storedFormsNote ? null : allSessions.length === 0 ? (
        <EmptyState
          icon={<Activity size={48} style={{ margin: '0 auto' }} />}
          title={t('Bisher keine Formulardaten erfasst.')}
          detail={t('Über „Neues Formular“ kann die erste Dokumentation gestartet werden.')}
        />
      ) : (
        <div>
          <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            {allSessions.length === 1 ? t('1 Dokument') : t('{count} Dokumente', { count: allSessions.length })}
          </div>
          {allSessions.map((session) => {
            const expanded = expandedSessionId === session.id;
            const context = new URLSearchParams({
              patientId: patient.patientId,
              patientNamespace: (session.type !== 'stored' && session.patientNamespace) || patient.namespace || '',
              ehrId: (session.type !== 'stored' && session.ehrId) || patient.ehrId || '',
              returnUrl: `/patients/${id}`,
            });
            const partCount = session.type === 'form' ? 0 : session.type === 'stored' ? session.form.parts.length : session.parts.length;
            const entries = session.type === 'form' ? sessionEntries(session as FormSessionRecord) : [];
            return (
              <article key={session.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setExpandedSessionId(expanded ? null : session.id)}
                  aria-expanded={expanded}
                  style={{
                    width: '100%',
                    border: 0,
                    background: expanded ? 'rgba(37, 99, 235, 0.04)' : 'transparent',
                    color: 'inherit',
                    padding: '1rem 1.25rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0 }}>
                    <FileText size={21} color="var(--primary)" style={{ flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{session.title}</strong>
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                        Version {session.type === 'form' ? session.formVersion : session.type === 'stored' ? session.form.formVersion : session.compositionVersion}
                        {partCount > 0 && ` · ${partCount === 1 ? t('1 Formularteil') : t('{count} Formularteile', { count: partCount })}`}{' '}
                        {session.type !== 'stored' ? <>{t('· geändert')} {formatDateTime(session.updatedAt)}</>
                          : session.form.own ? t('· gespeichert {time} von Ihnen', { time: formatDateTime(session.updatedAt) })
                            : t('· gespeichert {time} von {author}', { time: formatDateTime(session.updatedAt), author: session.form.author.name })}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    {statusBadge(session.status)}
                    <span style={{ color: 'var(--text-muted)', transform: expanded ? 'rotate(90deg)' : undefined }}>›</span>
                  </div>
                </button>
                {expanded && (
                  <div style={{ padding: '0 1.25rem 1.25rem 3.35rem' }}>
                    {session.type === 'stored' && <StoredForm patientId={patient.id} form={session.form} forms={forms} />}
                    {session.type === 'form' && (
                      <p style={{ color: 'var(--text-muted)', fontSize: '.82rem' }}>
                        {entries.length} {t('ausgefüllte Felder')}
                        {showDebugTab && <span> · Session {session.id} · Revision {session.revision} · EHR {session.ehrId}</span>}
                      </p>
                    )}
                    {entries.length > 0 && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 0.8fr) minmax(220px, 1.2fr)', border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden' }}>
                        {entries.map((entry) => (
                          <div key={entry.id} style={{ display: 'contents' }}>
                            <div style={{ padding: '0.55rem 0.75rem', background: '#f8fafc', borderBottom: '1px solid var(--border)', fontSize: '0.82rem', fontWeight: 600 }}>
                              {entry.label}
                            </div>
                            <div style={{ padding: '0.55rem 0.75rem', borderBottom: '1px solid var(--border)', fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
                              {entry.value}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {session.type === 'composition' && (
                      <>
                        {session.status !== 'cancelled' && (
                          <Link to={compositionUrl(session, patient, `/patients/${id}`)}>
                            {session.status === 'submitted' || session.mode === 'view' ? t('Ansehen') : t('Fortsetzen')}
                          </Link>
                        )}
                        {session.parts.length > 0 && (
                          <ul className="document-parts" aria-label={t('Formularteile')}>
                            {session.parts.map(part => {
                              const title = formName(part) + (part.instanceIndex ? ` #${part.instanceIndex}` : '');
                              const readOnly = session.mode === 'view' || session.status === 'submitted' || part.status === 'submitted';
                              return (
                                <li key={part.id}>
                                  <strong>{title}</strong>
                                  <span>{STATUS_LABELS[part.status]}</span>
                                  {session.status !== 'cancelled' && part.status !== 'cancelled' && (
                                    <Link to={compositionUrl(session, patient, `/patients/${id}`, part)}>
                                      {readOnly ? t('Ansehen') : t('Weiter bearbeiten')}
                                    </Link>
                                  )}
                                  {part.status === 'submitted' && part.providerReference && (
                                    <>
                                      {(['edit', 'prefill'] as const).map(mode => {
                                        const query = new URLSearchParams(context);
                                        query.set('mode', mode);
                                        query.set('reference', part.providerReference!);
                                        query.set('compositionSessionId', session.id);
                                        query.set('blockId', part.blockId);
                                        query.set('exactVersion', 'true');
                                        query.set('forceNew', 'true');
                                        return <Link key={mode} to={`/live/${part.formId}?${query}`}>
                                          {mode === 'edit' ? t('Bearbeiten') : t('Als Vorlage verwenden')}
                                        </Link>;
                                      })}
                                    </>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </>
                    )}
                    {session.type === 'form' && session.status !== 'cancelled' && (
                      <div style={{ display: 'flex', gap: '1rem', marginTop: '.9rem', flexWrap: 'wrap' }}>
                        <Link to={`/live/${session.formId}?${context}&sessionId=${encodeURIComponent(session.id)}`}>
                          {session.status === 'submitted' ? t('Ansehen') : t('Fortsetzen')}
                        </Link>
                        {showDebugTab && session.providerReference && (
                        <a
                          href={(session as FormSessionRecord).providerReference!}
                          target="_blank"
                          rel="noreferrer"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--text-muted)', fontSize: '0.82rem', overflowWrap: 'anywhere' }}
                        >
                          {t('Rohdaten ansehen')} <ExternalLink size={13} />
                        </a>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderClinicalCompositions = () => {
    // Columns come from every row's keys, not just clinicalCompositions[0]'s
    // - a later composition with a key the first one lacks used to lose
    // that column's data entirely (header never rendered it), and cells
    // were rendered via Object.values(comp) in that row's OWN key order,
    // so a row with different keys/order than the first would misalign
    // its values under the wrong headers instead of just missing a
    // column. Looking each cell up by column key fixes both at once.
    const columns = Array.from(new Set(clinicalCompositions.flatMap((comp) => Object.keys(comp || {}))));
    return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{t('Klinische Compositions (aus EHRbase)')}</h3>
      {repositoryError ? <span style={{ color: 'var(--danger-hover)' }}>{t('Nicht geladen:')} {repositoryError}</span> : clinicalCompositions.length === 0 ? (
        <span style={{ color: 'var(--text-muted)' }}>{t('Keine Compositions vorhanden.')}</span>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
            <thead>
              <tr>
                {columns.map((key) => (
                  <th key={key} style={{ textAlign: 'left', padding: '0.5rem', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>{key}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {clinicalCompositions.map((comp, idx) => (
                <tr key={idx} style={{ borderBottom: '1px solid var(--border)' }}>
                  {columns.map((key) => (
                    <td key={key} style={{ padding: '0.5rem' }}>{String(comp?.[key] ?? '—')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
    );
  };

  const renderOverview = () => (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '1rem' }}>
        {[
          { label: t('Formulare'), value: distinctFormCount, icon: <FileText size={19} /> },
          { label: t('Abgesendet'), value: submittedCount, icon: <CheckCircle2 size={19} /> },
          { label: t('Offen'), value: openCount, icon: <Clock3 size={19} /> },
          { label: t('Dokumente gesamt'), value: allSessions.length, icon: <History size={19} /> },
        ].map((metric) => (
          <div key={metric.label} className="card" style={{ padding: '1.1rem 1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
              {metric.icon} {metric.label}
            </div>
            <strong style={{ display: 'block', fontSize: '1.75rem', marginTop: '0.5rem' }}>{metric.value}</strong>
          </div>
        ))}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>{t('Patientenakte')}</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
          <div><span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{t('Patienten-ID')}</span><strong style={{ display: 'block', marginTop: '0.2rem' }}>{patient.patientId}</strong></div>
          <div><span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{t('Namensraum')}</span><strong style={{ display: 'block', marginTop: '0.2rem' }}>{patient.namespace || 'default'}</strong></div>
          <div><span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{t('EHR-ID')}</span><code style={{ display: 'block', marginTop: '0.2rem', overflowWrap: 'anywhere' }}>{patient.ehrId || t('Nicht hinterlegt')}</code></div>
          <div><span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{t('Herkunft')}</span><strong style={{ display: 'block', marginTop: '0.2rem' }}>{patient.origin === 'imported' ? t('Importiert (aus EHRbase)') : t('Nativ (in Forms angelegt)')}</strong></div>
          <div><span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{t('Letzte Aktivität')}</span><strong style={{ display: 'block', marginTop: '0.2rem' }}>{formatDateTime(latestSession?.updatedAt)}</strong></div>
        </div>
      </div>
      {canConfigureSystem && patient.ehrId && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>{t('Verwaltung')}</h3>
          <p style={{ margin: '0 0 0.85rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            {t('Wirkt auf die gesamte EHR dieses Patienten (nicht auf ein einzelnes Formular) - direkt gegen EHRbase gesetzt.')}
          </p>
          {ehrStatusError && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginBottom: '0.6rem' }}>{ehrStatusError}</p>}
          {ehrStatusLoading || !ehrStatus ? (
            <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{ehrStatusLoading ? t('Lädt…') : '–'}</span>
          ) : (
            <div style={{ display: 'grid', gap: '0.6rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.85rem' }}>
                <input
                  type="checkbox"
                  checked={ehrStatus.isQueryable}
                  disabled={ehrStatusSaving === 'isQueryable'}
                  onChange={(event) => void updateEhrStatusFlag('isQueryable', event.target.checked)}
                />
                {t('Für Auswertungen/AQL sichtbar')}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.85rem' }}>
                <input
                  type="checkbox"
                  checked={ehrStatus.isModifiable}
                  disabled={ehrStatusSaving === 'isModifiable'}
                  onChange={(event) => void updateEhrStatusFlag('isModifiable', event.target.checked)}
                />
                {t('Akte bearbeitbar (neue Compositions erlaubt)')}
              </label>
            </div>
          )}
        </div>
      )}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>{t('Letzte Aktivitäten')}</h3>
        {allSessions.length === 0 ? (
          <span style={{ color: 'var(--text-muted)' }}>{t('Noch keine Aktivitäten vorhanden.')}</span>
        ) : allSessions.slice(0, 5).map((session) => (
          <div key={session.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '0.75rem 0', borderTop: '1px solid var(--border)' }}>
            <div>
              <strong>{session.title}</strong>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{formatDateTime(session.updatedAt)}</div>
            </div>
            {statusBadge(session.status)}
          </div>
        ))}
      </div>
    </div>
  );

  const renderData = () => {
    if (!selectedDataSession) {
      return (
        <div className="card">
          <EmptyState
            icon={<Database size={48} style={{ margin: '0 auto' }} />}
            title={t('Keine Formulardaten vorhanden.')}
            detail={t('Entwürfe ohne Werte werden hier nicht angezeigt.')}
          />
        </div>
      );
    }
    const entries = sessionEntries(selectedDataSession);
    return (
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '1rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
          <div>
            <h3 style={{ margin: '0 0 0.3rem' }}>{t('Erfasste Daten')}</h3>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {t('Werte aus einer konkreten Formular-Session')}
            </span>
          </div>
          <div style={{ minWidth: '300px', maxWidth: '100%' }}>
            <label className="form-label" htmlFor="patient-data-session">{t('Formularstand')}</label>
            <select
              id="patient-data-session"
              className="form-input"
              value={selectedDataSession.id}
              onChange={(event) => setSelectedDataSessionId(event.target.value)}
            >
              {sessionsWithData.map((session) => (
                <option key={session.id} value={session.id}>
                  {formName(session)} · v{session.formVersion} · {formatDateTime(session.updatedAt)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(190px, 0.8fr) minmax(240px, 1.2fr)', border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden' }}>
          {entries.map((entry) => (
            <div key={entry.id} style={{ display: 'contents' }}>
              <div style={{ padding: '0.75rem', background: '#f8fafc', borderBottom: '1px solid var(--border)', fontWeight: 600, fontSize: '0.85rem' }}>
                {entry.label}
              </div>
              <div style={{ padding: '0.75rem', borderBottom: '1px solid var(--border)', overflowWrap: 'anywhere' }}>
                {entry.value}
              </div>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1.5rem', marginTop: '1rem', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
          <span>Status: {STATUS_LABELS[selectedDataSession.status]}</span>
          <span>Revision: {selectedDataSession.revision}</span>
          <span>Session: <code>{selectedDataSession.id}</code></span>
        </div>
      </div>
    );
  };

  const renderKis = () => {
    if (workflowForm) {
      return (
        <Suspense fallback={<p>{t('Formular wird geladen…')}</p>}>
          <CompositionRuntime
            key={patient.id + ':' + workflowForm.id}
            formId={workflowForm.id}
            initialMode={workflowForm.mode}
            initialPatientId={patient.patientId}
            initialNamespace={patient.namespace}
            initialEhrId={patient.ehrId || undefined}
            forceNew={workflowForm.mode === 'create'}
            embedded
            onClose={() => setWorkflowForm(null)}
          />
        </Suspense>
      );
    }
    const open = compositionSessions.filter(item => !['submitted', 'cancelled'].includes(item.status));
    return (
      <>
        {open.length > 0 && (
          <section className="card">
            <h3 style={{ marginTop: 0 }}>{t('Offene Dokumente')}</h3>
            {open.slice(0, 5).map(item => (
              <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '.6rem 0' }}>
                <span>{formsById.get(item.compositionFormId)?.name} · {formatDateTime(item.updatedAt)}</span>
                <Link to={compositionUrl(item, patient, `/patients/${id}`)}>{t('Fortsetzen')}</Link>
              </div>
            ))}
          </section>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: '1rem' }}>
          {KIS_WORKFLOWS.map(workflow => {
            const matches = Array.from(workflowForms.get(workflow.template) || []);
            return (
              <article key={workflow.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '.75rem', margin: 0 }}>
                <strong>{workflow.title}</strong>
                <span style={{ fontSize: '.85rem', color: 'var(--text-muted)' }}>{workflow.detail}</span>
                {matches.map(form => (
                  <button className="btn btn-secondary" key={form.id}
                    onClick={() => setWorkflowForm({ id: form.id, mode: workflow.mode })}>
                    <FileText size={16} /> {form.name} {t('öffnen')}
                  </button>
                ))}
                {!matches.length && <span style={{ color: 'var(--text-muted)', fontSize: '.8rem' }}>{t('Kein Formular zugeordnet')}</span>}
              </article>
            );
          })}
        </div>
      </>
    );
  };

  const renderVersions = () => (
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      {sessions.length === 0 ? (
        <EmptyState
          icon={<History size={48} style={{ margin: '0 auto' }} />}
          title={t('Keine Versionen vorhanden.')}
        />
      ) : (
        <>
          <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid var(--border)' }}>
            <strong>{t('Gespeicherte Formularstände')}</strong>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '0.25rem' }}>
              {t('Formularversion und aktuelle Session-Revision')}
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '720px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', textAlign: 'left', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                  <th style={{ padding: '0.7rem 1rem' }}>{t('Formular')}</th>
                  <th style={{ padding: '0.7rem 1rem' }}>Version</th>
                  <th style={{ padding: '0.7rem 1rem' }}>Revision</th>
                  <th style={{ padding: '0.7rem 1rem' }}>Status</th>
                  <th style={{ padding: '0.7rem 1rem' }}>{t('Erstellt')}</th>
                  <th style={{ padding: '0.7rem 1rem' }}>{t('Geändert')}</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((session) => (
                  <tr key={session.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '0.8rem 1rem', fontWeight: 600 }}>{formName(session)}</td>
                    <td style={{ padding: '0.8rem 1rem' }}>v{session.formVersion}</td>
                    <td style={{ padding: '0.8rem 1rem' }}>r{session.revision}</td>
                    <td style={{ padding: '0.8rem 1rem' }}>{statusBadge(session.status)}</td>
                    <td style={{ padding: '0.8rem 1rem', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{formatDateTime(session.createdAt)}</td>
                    <td style={{ padding: '0.8rem 1rem', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{formatDateTime(session.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );

  const renderDebug = () => (
    <div style={{ display: 'grid', gap: '1rem' }}>
      <div className="card" style={{ background: 'linear-gradient(135deg, #fefce8, #fff)', borderColor: '#fde68a' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem', marginBottom: '.9rem' }}>
          <Bug size={20} color="#a16207" style={{ flexShrink: 0 }} />
          <span style={{ color: '#854d0e', fontSize: '.85rem' }}>
            {t('Rohe FHIR/openEHR-Aufrufprotokolle (Request/Response) - nur ab dem Zeitpunkt der Einführung dieser Protokollierung erfasst, nicht rückwirkend.')}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '.6rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={exportingBruno !== null || callLogs.length === 0}
            onClick={() => void exportBrunoFolder('patient')}
          >
            <FolderArchive size={14} /> {exportingBruno === 'patient' ? t('Exportiere…') : t('Diesen Patienten als Bruno-Ordner')}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={exportingBruno !== null}
            onClick={() => void exportBrunoFolder('all')}
          >
            <FolderArchive size={14} /> {exportingBruno === 'all' ? t('Exportiere…') : t('Alle Aufrufe als Bruno-Ordner')}
          </button>
        </div>
      </div>
      {patient?.ehrId && <FollowUpSteps ehrId={patient.ehrId} />}
      {(callLogsError || exportError) && <div className="card" style={{ color: '#b91c1c' }}>{callLogsError || exportError}</div>}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {callLogsLoading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>{t('Lade Aufrufprotokolle…')}</div>
        ) : callLogs.length === 0 ? (
          <EmptyState
            icon={<Bug size={48} style={{ margin: '0 auto' }} />}
            title={t('Keine erfassten Aufrufe für diesen Patienten.')}
            detail={t('Erst ab jetzt gemachte FHIR/openEHR-Schreibvorgänge erscheinen hier.')}
          />
        ) : (
          <div>
            <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {callLogs.length === 1 ? t('1 Aufruf') : t('{count} Aufrufe', { count: callLogs.length })}
            </div>
            {callLogs.map((log) => {
              const expanded = expandedCallLogId === log.id;
              return (
                <article key={log.id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    onClick={() => toggleCallLog(log.id)}
                    aria-expanded={expanded}
                    style={{
                      width: '100%', border: 0, background: expanded ? 'rgba(37, 99, 235, 0.04)' : 'transparent', color: 'inherit',
                      padding: '1rem 1.25rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', textAlign: 'left', cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0 }}>
                      <Bug size={19} color={log.protocol === 'fhir' ? '#2563eb' : '#7c3aed'} style={{ flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: 'block' }}>{log.protocol.toUpperCase()} · {log.resourceType} · {log.operation}</strong>
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                          {log.method} · {formatDateTime(log.createdAt)}{log.statusCode ? ` · HTTP ${log.statusCode}` : ''}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span
                        style={{
                          display: 'inline-flex', alignItems: 'center', padding: '0.2rem 0.55rem', borderRadius: '999px',
                          border: `1px solid ${log.success ? '#bbf7d0' : '#fecaca'}`, background: log.success ? '#f0fdf4' : '#fef2f2',
                          color: log.success ? '#15803d' : '#b91c1c', fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap',
                        }}
                      >
                        {log.success ? t('Erfolgreich') : t('Fehlgeschlagen')}
                      </span>
                      <span style={{ color: 'var(--text-muted)', transform: expanded ? 'rotate(90deg)' : undefined }}>›</span>
                    </div>
                  </button>
                  {expanded && (
                    <div style={{ padding: '0 1.25rem 1.25rem 3.35rem' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1.5rem', color: 'var(--text-muted)', fontSize: '0.82rem', marginBottom: '1rem' }}>
                        <span>URL: <code style={{ overflowWrap: 'anywhere' }}>{log.url}</code></span>
                        {log.errorMessage && <span style={{ color: '#b91c1c' }}>{t('Fehler:')} {log.errorMessage}</span>}
                      </div>
                      {expandedCallLogLoading ? (
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('Lade Details…')}</span>
                      ) : expandedCallLogDetail ? (
                        <>
                          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={expandedCallLogDetail.requestBody === null || expandedCallLogDetail.requestBody === undefined}
                              onClick={() => downloadJson(expandedCallLogDetail.requestBody, `${log.protocol}-${log.resourceType}-${log.operation}-request.json`)}
                            >
                              <Download size={14} /> {t('Request herunterladen')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={expandedCallLogDetail.responseBody === null || expandedCallLogDetail.responseBody === undefined}
                              onClick={() => downloadJson(expandedCallLogDetail.responseBody, `${log.protocol}-${log.resourceType}-${log.operation}-response.json`)}
                            >
                              <Download size={14} /> {t('Response herunterladen')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() => downloadJson(expandedCallLogDetail, `${log.protocol}-${log.resourceType}-${log.operation}-full.json`)}
                            >
                              <Download size={14} /> {t('Alles herunterladen')}
                            </button>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
                            <div>
                              <strong style={{ display: 'block', fontSize: '.8rem', marginBottom: '.35rem', color: 'var(--text-muted)' }}>Request Body</strong>
                              <pre style={{ margin: 0, padding: '0.75rem', background: '#0f172a', color: '#e2e8f0', borderRadius: '6px', fontSize: '.78rem', overflow: 'auto', maxHeight: '360px' }}>
                                {expandedCallLogDetail.requestBody ? JSON.stringify(expandedCallLogDetail.requestBody, null, 2) : '–'}
                              </pre>
                            </div>
                            <div>
                              <strong style={{ display: 'block', fontSize: '.8rem', marginBottom: '.35rem', color: 'var(--text-muted)' }}>Response Body</strong>
                              <pre style={{ margin: 0, padding: '0.75rem', background: '#0f172a', color: '#e2e8f0', borderRadius: '6px', fontSize: '.78rem', overflow: 'auto', maxHeight: '360px' }}>
                                {expandedCallLogDetail.responseBody ? JSON.stringify(expandedCallLogDetail.responseBody, null, 2) : '–'}
                              </pre>
                            </div>
                          </div>
                        </>
                      ) : null}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="clinical-patient">
      <Link
        to="/patients"
        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', textDecoration: 'none', marginBottom: '1.5rem' }}
      >
        <ArrowLeft size={16} /> {t('Zurück zur Übersicht')}
      </Link>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.5rem' }}>
              <h1 style={{ margin: 0 }}>{patient.firstName} {patient.lastName}</h1>
              {patient.origin === 'imported' ? (
                <span className="badge" style={{ background: '#fffbeb', color: '#a16207', borderColor: '#fde68a' }} title={t('Auf EHRbase gefunden, noch kein Formular in OnEHR erfasst')}>{t('Importiert')}</span>
              ) : (
                <span className="badge" style={{ background: '#f0fdf4', color: '#15803d', borderColor: '#bbf7d0' }} title={t('In OnEHR angelegt oder dokumentiert')}>{t('Lokal erfasst')}</span>
              )}
              {!patient.hasPersonArchetype && (
                <span className="badge" style={{ background: '#fef2f2', color: '#b91c1c', borderColor: '#fecaca' }} title={t('Kein Personen-Dokument auf EHRbase gefunden - Name/Geburtsdatum ggf. nur vorläufig')}>{t('Kein Person-Archetyp')}</span>
              )}
            </div>
            <div style={{ display: 'flex', gap: '1rem', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
              <span>{patient.patientId}</span>
              <span>•</span>
              <span>{patient.birthDate ? new Date(patient.birthDate).toLocaleDateString(currentLocale()) : t('Kein Geburtsdatum')}</span>
            </div>
            <div style={{ marginTop: '0.5rem', fontFamily: 'monospace', color: 'var(--text-muted)', fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
              EHR: {patient.ehrId || t('Nicht hinterlegt')}
            </div>
          </div>
          {canExecuteForms && <button className="btn" onClick={() => setShowFormModal(true)}>
            <Plus size={18} /> {t('Neues Formular')}
          </button>}
        </div>
      </div>

      {repositoryError && <p role="alert" className="card" style={{ margin: '0 0 1rem', color: '#b45309' }}>
        {t('Dokumente aus EHRbase fehlen gerade in dieser Akte:')} {repositoryError} {t('In onEHR gespeicherte Entwürfe sind da.')}
      </p>}

      <div
        role="tablist"
        aria-label={t('Bereiche der Patientenakte')}
        style={{ display: 'flex', gap: '1.75rem', borderBottom: '1px solid var(--border)', marginBottom: '2rem', overflowX: 'auto' }}
      >
        {(cockpitForm ? [{ id: 'cockpit' as const, label: t('Klinisches Cockpit') }, ...TABS] : TABS)
          .concat(showDebugTab ? [{ id: 'debug' as const, label: 'Debug' }] : [])
          .map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(tab.id)}
              style={{
                padding: '0 0 0.65rem',
                border: 0,
                borderBottom: active ? '2px solid var(--primary)' : '2px solid transparent',
                background: 'transparent',
                fontWeight: active ? 600 : 500,
                color: active ? 'var(--primary)' : 'var(--text-muted)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {listError && <p role="alert">{listError}</p>}
        {cockpitForm && <div hidden={activeTab !== 'cockpit'}>{renderCockpit(cockpitForm)}</div>}
        {activeTab === 'documents' && renderDocuments()}
        {activeTab === 'overview' && renderOverview()}
        {activeTab === 'data' && renderData()}
        {activeTab === 'versions' && renderVersions()}
        {activeTab === 'clinicalCompositions' && renderClinicalCompositions()}
        {(activeTab === 'kis' || workflowForm) && <div hidden={activeTab !== 'kis'}>{renderKis()}</div>}
        {activeTab === 'debug' && showDebugTab && renderDebug()}
      </div>

      {showFormModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div className="card" style={{ width: '100%', maxWidth: '500px', padding: '2rem', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <h2 style={{ marginTop: 0, marginBottom: '1.5rem' }}>{t('Formular auswählen')}</h2>
            <div style={{ overflowY: 'auto', flex: 1, marginBottom: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {launchableForms.length === 0 ? (
                <span style={{ color: 'var(--text-muted)' }}>{t('Keine veröffentlichten Formulare verfügbar.')}</span>
              ) : launchableForms.map((form) => (
                <a
                  key={form.id}
                  href={patientFormUrl(form, patient, `/patients/${id}`)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem', border: '1px solid var(--border)', borderRadius: '6px', textDecoration: 'none', color: 'inherit' }}
                >
                  <FileText size={20} color="var(--primary)" />
                  <div>
                    <strong style={{ display: 'block' }}>{form.name}</strong>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Version {form.version}</span>
                  </div>
                </a>
              ))}
            </div>
            <button className="btn btn-secondary" onClick={() => setShowFormModal(false)}>{t('Schließen')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
