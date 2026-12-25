import { ArrowRight, CircleAlert, FlaskConical, Target } from 'lucide-react';
import { countMappingOutcomes, fhirMappingOf, FHIR_RESOURCE_TYPES, fhirResourceLabel, withoutIntervals, type MappingTemplateDetail } from 'core';
import { useAuth } from '../../components/authState';
import { PageLink } from './parts';
import { ProbePanel } from './ProbePanel';
import { resourceIcon, versionOf } from './titles';
import type { TemplateMapping } from './useTemplateMapping';

/** The way from the template to the FHIR resource. Without a mapping the resource can be chosen. */
export function TemplateRoute({ detail, resourceType, onWant }: { detail: MappingTemplateDetail; resourceType: string; onWant: (resourceType: string) => void }) {
  const Icon = resourceIcon(resourceType);
  const version = fhirMappingOf(detail.mappings, detail.templateId)?.version;
  return <p className="flow-route">
    <code>{detail.templateId}</code><ArrowRight size={14} />
    {detail.resourceType ? <span className="flow-type"><Icon size={14} />{fhirResourceLabel(resourceType)}<code>FHIR {resourceType}</code></span>
      : <label className="flow-type is-wanted"><Icon size={14} /><span>soll werden</span>
        <select value={resourceType} disabled={detail.plan.length > 0} title={detail.plan.length ? 'Steht fest, solange Ziele geplant sind' : undefined} onChange={(event) => onWant(event.target.value)}>
          {FHIR_RESOURCE_TYPES.map(({ type, label }) => <option key={type} value={type}>{label} ({type})</option>)}
        </select></label>}
    {version && <small>Mapping {version}</small>}
  </p>;
}

/** What to know before reading the flow: a run that goes on, why there is none, or what the last one no longer shows. */
export function TemplateStatus({ mapping: { detail, run, saving, cancel, tidy, closeRun } }: { mapping: TemplateMapping }) {
  const { permissions } = useAuth();
  if (!detail) return null;
  const { blocked, suggestion, resourceType } = detail;
  if (run) return <ProbePanel run={run} counts={detail.run?.id === run.id ? countMappingOutcomes(withoutIntervals(detail.run.results)) : undefined} busy={saving} onClose={closeRun} onCancel={cancel} onTidy={tidy} />;
  if (blocked && (resourceType || blocked.code !== 'no-mapping')) {
    const settings = permissions.includes('system.configure') && ['no-test-system', 'no-fhir-address', 'not-configured'].includes(blocked.code);
    return <div className="mapping-hint is-warn" role="status"><CircleAlert size={17} /><p>{blocked.message}</p>{settings && <PageLink className="btn btn-secondary" to="/config">Zu den Einstellungen</PageLink>}</div>;
  }
  if (!resourceType) return <div className="mapping-hint" role="status"><Target size={17} />
    {suggestion?.templateId ? <>
      <p><strong>Für dieses Template gibt es noch kein Mapping, für die Version {versionOf(suggestion.templateId)} aber schon.</strong> Am einfachsten kommt ein Formular nach FHIR, wenn es diese Version benutzt.</p>
      <PageLink className="btn btn-secondary" to={`/mappings/${encodeURIComponent(suggestion.templateId)}`}>{versionOf(suggestion.templateId)} ansehen</PageLink>
    </> : <p><strong>Für dieses Template gibt es noch kein Mapping.</strong> Hier lässt sich planen, was daraus in FHIR werden soll. Unter „Exportieren“ gibt es daraus eine Wunschliste fürs HIP-Team.</p>}
  </div>;
  if (!detail.run) return <div className="mapping-hint" role="status"><FlaskConical size={17} /><p><strong>Noch nicht geprüft.</strong> Ein Probelauf füllt jedes Feld mit einem erfundenen Wert und sieht nach, wo er in FHIR wieder auftaucht.</p></div>;
  return detail.run.outdated ? <div className="mapping-hint is-warn" role="status"><CircleAlert size={17} />
    <p>Das Mapping hat sich seit dem letzten Probelauf geändert ({detail.run.mappingVersion} → {fhirMappingOf(detail.mappings, detail.templateId)?.version}). Ein neuer Lauf zeigt den heutigen Stand.</p></div> : null;
}
