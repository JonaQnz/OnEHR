import { t } from 'core';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, ExternalLink, FolderTree, Lock, Play, Radar } from 'lucide-react';
import {
  boundTemplateFields, countMappingOutcomes, FHIR_RESOURCE_TYPES, fhirResourceLabel, FORM_FHIR_MAPPING_EXTENSION_KEY, FORM_FOLDER_PATH_EXTENSION_KEY,
  getFormFhirMapping, getFormFolderMapping, resolveFolderPath, type CanonicalForm, type MappingTemplateDetail,
} from 'core';
import { DesignedForm } from './designedForm';
import { ExportMenu } from './ExportMenu';
import type { FlowSelection } from './FieldFlow';
import { describeFields, mappingState, ofForm } from './flowModel';
import { FhirCheckPanel, type CheckPatient } from './FhirCheckPanel';
import { SystemBadge } from './parts';
import { TemplateFlow } from './TemplateFlow';
import { TemplateRoute, TemplateStatus } from './TemplateStatus';
import { useTemplateMapping } from './useTemplateMapping';
import '../studio.css';
import './mappings.css';

export interface FormFhirProps {
  form: { id: string; parent_id?: string | null; name: string; version: string; status: string; canonical_json: CanonicalForm & { extensions?: Record<string, unknown> } };
  templateId: string;
  patients: CheckPatient[];
  ehrId: string;
  onPatient: (patient: CheckPatient | undefined) => void;
  /** The field to look at first, when the tab was opened from its settings. */
  field?: string;
  /** Saves one setting with the form; `undefined` takes it out. */
  onExtension: (key: string, value: Record<string, unknown> | undefined) => Promise<void>;
}

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <section className="studio-panel form-fhir-card"><h3>{icon}{title}</h3>{children}</section>;
}

interface SettingProps extends Pick<FormFhirProps, 'form' | 'onExtension'> { locked: boolean }

/** Whether every submission is looked up in FHIR, and for which resource. */
function FollowUp({ form, locked, mapped, unmapped, expected, onExtension, children }: SettingProps & {
  mapped: string | null; /** The system lists its mappings, and this template is not among them. */ unmapped: boolean; expected: string; children: (resourceType: string) => ReactNode;
}) {
  const saved = getFormFhirMapping(form.canonical_json)?.resourceType;
  const [typed, setTyped] = useState(saved ?? expected);
  const [busy, setBusy] = useState(false);
  const resourceType = mapped ?? typed.trim();
  const save = async (type: string | undefined) => {
    setBusy(true);
    try { await onExtension(FORM_FHIR_MAPPING_EXTENSION_KEY, type ? { resourceType: type } : undefined); } finally { setBusy(false); }
  };
  return <Card icon={<Radar size={15} />} title={t('Nach dem Absenden nachsehen')}>
    {!mapped && <label className="form-fhir-type">{t('FHIR-Ressource, die entstehen soll')}
      <input list="form-fhir-types" value={typed} placeholder="Observation" onChange={(event) => setTyped(event.target.value)} onBlur={() => { if (!locked && saved && resourceType && saved !== resourceType) void save(resourceType); }} />
      <datalist id="form-fhir-types">{FHIR_RESOURCE_TYPES.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}</datalist>
    </label>}
    {resourceType === 'Patient' ? <p>{t('Eine Person hat in FHIR eine eigene Kennung. Ob ein Dokument mit ihren Stammdaten dort angekommen ist, kann onEHR deshalb nicht nachsehen.')}</p> : <>
      <label className="form-fhir-switch"><input type="checkbox" checked={Boolean(saved)} disabled={locked || busy || (!saved && !resourceType)} onChange={(event) => void save(event.target.checked ? resourceType : undefined)} />
        <span>{t('Nach jedem Absenden prüfen, ob das Dokument in FHIR angekommen ist')}{resourceType && <>{t(', als')} <strong>{fhirResourceLabel(resourceType)}</strong> ({resourceType})</>}</span></label>
      {unmapped && <small>{t('Solange es für dieses Template kein Mapping gibt, findet die Prüfung nichts.')}</small>}
      {mapped && saved && saved !== mapped && <p className="is-warn"><CircleAlert size={15} /><span>{t('Gesucht wird bisher nach')} {saved}{t('. Laut Mapping entsteht aber')} {mapped}.
        {!locked && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void save(mapped)}>{t('Auf')} {mapped} {t('umstellen')}</button>}</span></p>}
      {children(resourceType)}
    </>}
  </Card>;
}

function FolderPath({ form, locked, onExtension }: SettingProps) {
  const saved = getFormFolderMapping(form.canonical_json)?.path ?? '';
  const [path, setPath] = useState(saved);
  const [busy, setBusy] = useState(false);
  const next = path.trim();
  const save = async () => {
    setBusy(true);
    try { await onExtension(FORM_FOLDER_PATH_EXTENSION_KEY, next ? { path: next } : undefined); } finally { setBusy(false); }
  };
  return <Card icon={<FolderTree size={15} />} title={t('Ordner in der Patientenakte')}>
    <p>{t('In welchen Ordner der Akte sollen abgesendete Dokumente? Leer lassen, wenn keine Ablage gewünscht ist.')} <code>{'{year}'}</code> {t('steht für das laufende Jahr.')}</p>
    <form className="form-fhir-row" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <input aria-label={t('Ordner-Pfad')} value={path} placeholder={locked ? t('Keine Ablage') : t('Tumorboard/{year}')} disabled={locked} onChange={(event) => setPath(event.target.value)} />
      {!locked && <button className="btn btn-secondary" disabled={busy || next === saved}>{busy ? t('Speichert …') : t('Speichern')}</button>}
    </form>
    {next.includes('{year}') && <small>{t('Zum Beispiel:')} <code>{resolveFolderPath(next)}</code></small>}
  </Card>;
}

/** The designer's view of FHIR: what becomes of the fields of this form, and what happens after it is sent. */
export default function FormFhir({ form, templateId, patients, ehrId, onPatient, field, onExtension }: FormFhirProps) {
  const mapping = useTemplateMapping(templateId);
  const { detail, shown, error, resourceType } = mapping;
  const [onlyForm, setOnlyForm] = useState(true);
  const [selection, setSelection] = useState<FlowSelection>(field ? { kind: 'field', id: field } : null);

  // The form as it stands on the screen, which may be ahead of what the server knows.
  const own = useMemo(() => ({ id: form.id, lineageId: form.parent_id ?? form.id, name: form.name, version: form.version, status: form.status, fields: boundTemplateFields(form.canonical_json).get(templateId)?.fields ?? [] }), [form, templateId]);
  const describe = useCallback((of: MappingTemplateDetail) => describeFields({ ...of, forms: [own, ...of.forms.filter(({ lineageId }) => lineageId !== own.lineageId)] }), [own]);
  const fields = useMemo(() => (shown ? describe(shown) : []), [shown, describe]);
  // What is passed on to others is what a run has proven, not what someone is just trying out.
  const proven = useMemo(() => (!detail || detail === shown ? fields : describe(detail)), [detail, shown, fields, describe]);
  const inForm = useMemo(() => ofForm(fields, own.id), [fields, own.id]);
  const { arrives } = countMappingOutcomes(inForm);
  const locked = form.status !== 'draft';
  // A system that lists no mappings has nothing to draw, unless something was planned or tested before.
  const known = detail && resourceType && (!detail.system.problem || detail.mappings.length > 0 || detail.run || detail.plan.length > 0);

  return <DesignedForm.Provider value={form.id}><div className="studio-page mapping-page form-fhir">
    {error && <div className="studio-error" role="alert">{error}</div>}
    {!detail || !shown ? !error && <div className="studio-empty">{t('Lädt …')}</div> : <>
      <div className="studio-head">
        <div>
          <h2>{shown.run ? t('{arrives} von {count} Feldern kommen in FHIR an', { arrives, count: inForm.length }) : mappingState(detail) === 'missing' ? t('Aus diesem Formular wird in FHIR noch nichts') : t('Was aus diesem Formular in FHIR wird')}</h2>
          {known && <TemplateRoute detail={detail} resourceType={resourceType} onWant={mapping.setWantedType} />}
        </div>
        <div className="studio-actions">
          <SystemBadge system={detail.system} />
          {known && <a className="btn btn-secondary" href={`/mappings/${encodeURIComponent(templateId)}`} target="_blank" rel="noreferrer" title={t('In neuem Tab: das ganze Template mit allen Formularen')}><ExternalLink size={14} /> {t('Ganzes Template')}</a>}
          {known && <ExportMenu detail={detail} fields={proven} shown={ofForm(proven, own.id)} />}
          {!detail.blocked && <button type="button" className="btn" disabled={mapping.running || mapping.saving} onClick={() => void mapping.probe()}><Play size={14} /> {t('Probelauf starten')}</button>}
        </div>
      </div>
      <TemplateStatus mapping={mapping} />
      {known && <TemplateFlow detail={shown} test={mapping.test} resourceType={resourceType} fields={fields} forms={[own]} formId={onlyForm ? own.id : undefined} onForm={(id) => setOnlyForm(Boolean(id))}
        selection={selection} onSelect={setSelection} saving={mapping.saving} running={mapping.running} onPlan={mapping.plan} />}
    </>}
    {(detail || error) && locked && <p className="form-fhir-locked"><Lock size={14} />{t('Die folgenden Einstellungen gehören zu Version')} {form.version}{t('. Die ist')} {form.status === 'published' ? t('veröffentlicht') : t('abgelegt')} {t('und lässt sich nicht mehr ändern. Eine neue Version legst du in der Formularliste an.')}</p>}
    {(detail || error) && <div className="form-fhir-cards">
      <FollowUp form={form} locked={locked} mapped={detail?.resourceType ?? null} unmapped={Boolean(detail && !detail.system.problem && !detail.resourceType)} expected={detail?.plan[0]?.resourceType ?? detail?.suggestion?.resourceType ?? ''} onExtension={onExtension}>{(type) => <FhirCheckPanel formId={form.id} resourceType={type} patients={patients} ehrId={ehrId} onPatient={onPatient} />}</FollowUp>
      <FolderPath form={form} locked={locked} onExtension={onExtension} />
    </div>}
    {mapping.dialog}
  </div></DesignedForm.Provider>;
}
