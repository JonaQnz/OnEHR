import { t } from 'core';
import { useCallback, useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Play } from 'lucide-react';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { ExportMenu } from './ExportMenu';
import type { FlowSelection } from './FieldFlow';
import { describeFields, ofForm } from './flowModel';
import { SystemBadge } from './parts';
import { TemplateFlow } from './TemplateFlow';
import { TemplateRoute, TemplateStatus } from './TemplateStatus';
import { templateTitle } from './titles';
import { useTemplateMapping } from './useTemplateMapping';
import '../studio.css';
import './mappings.css';

/** One template: which of its fields arrive in FHIR, where, and where the others should go. */
export default function MappingTemplate() {
  const { templateId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const title = templateTitle(templateId);
  useDocumentTitle(`${title} · FHIR-Mapping`);
  const mapping = useTemplateMapping(templateId);
  const { detail, shown, error, resourceType } = mapping;
  const fields = useMemo(() => (shown ? describeFields(shown) : []), [shown]);
  // What is passed on to others is what a run has proven, not what someone is just trying out.
  const proven = useMemo(() => (!detail || detail === shown ? fields : describeFields(detail)), [detail, shown, fields]);

  const formId = params.get('form') ?? undefined;
  const fieldId = params.get('field');
  const placeId = params.get('place');
  const selection = useMemo<FlowSelection>(() => (fieldId ? { kind: 'field', id: fieldId } : placeId ? { kind: 'place', id: placeId } : null), [fieldId, placeId]);
  // The address says what is looked at, so it can be passed on and survives a reload.
  const setParam = useCallback((changes: Record<string, string | undefined>) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries(changes)) { if (value) next.set(key, value); else next.delete(key); }
    return next;
  }, { replace: true }), [setParams]);
  const select = useCallback((next: FlowSelection) => setParam({ field: next?.kind === 'field' ? next.id : undefined, place: next?.kind === 'place' ? next.id : undefined }), [setParam]);

  const back = <Link to="/mappings" className="flow-back"><ArrowLeft size={14} /> {t('Alle Mappings')}</Link>;
  const problem = error && <div className="studio-error" role="alert">{error}</div>;
  if (!detail || !shown || !resourceType) return <div className="studio-page mapping-page">{back}{problem || <div className="studio-empty">{t('Lädt …')}</div>}</div>;

  return <div className="studio-page mapping-page">
    <div className="studio-head">
      <div>{back}<h1>{title}</h1><TemplateRoute detail={detail} resourceType={resourceType} onWant={mapping.setWantedType} /></div>
      <div className="studio-actions">
        <SystemBadge system={detail.system} />
        <ExportMenu detail={detail} fields={proven} shown={ofForm(proven, formId)} />
        {!detail.blocked && <button type="button" className="btn" disabled={mapping.running || mapping.saving} onClick={() => void mapping.probe()}><Play size={14} /> {t('Probelauf starten')}</button>}
      </div>
    </div>
    {problem}
    <TemplateStatus mapping={mapping} />
    <TemplateFlow key={templateId} detail={shown} test={mapping.test} resourceType={resourceType} fields={fields} forms={detail.forms} formId={formId} onForm={(form) => setParam({ form })}
      selection={selection} onSelect={select} saving={mapping.saving} running={mapping.running} onPlan={mapping.plan} />
    {mapping.dialog}
  </div>;
}
