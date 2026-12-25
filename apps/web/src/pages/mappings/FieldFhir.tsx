import { ArrowRight } from 'lucide-react';
import { describeFhirPath, fhirPlaceOf, type FieldFinding } from 'core';
import { OutcomeIcon } from './parts';
import { reachesFhir, type FormFindings } from './useFindings';
import './fieldFhir.css';

const SAYS: Record<FieldFinding['outcome'], string> = {
  arrives: 'Kommt in FHIR an', partly: 'Kommt nur zum Teil in FHIR an', unclear: 'Nicht eindeutig, ob der Wert in FHIR ankommt',
  lost: 'Geht auf dem Weg nach FHIR verloren', untested: 'Nicht geprüft, ob der Wert in FHIR ankommt',
};

function targetsOf({ targets }: FieldFinding, resourceType: string): string {
  const [first, ...others] = [...new Set(targets.map((path) => describeFhirPath(resourceType, fhirPlaceOf(path))))];
  return first ? `${first}${others.length ? ` und ${others.length === 1 ? 'eine weitere Stelle' : `${others.length} weitere Stellen`}` : ''}` : '';
}

/** Below the name of a field in the designer: what becomes of its value in FHIR. */
export function FieldFhir({ flatPath, findings, onOpen }: { flatPath: string; findings: FormFindings; onOpen: () => void }) {
  const finding = findings.of(flatPath);
  const { outcome, blocks, plan } = finding;
  return <button type="button" className={`field-fhir is-${blocks ? 'lost' : outcome}`} title="Im Reiter „FHIR“ ansehen" onClick={onOpen}>
    <OutcomeIcon outcome={blocks ? 'lost' : outcome === 'partly' ? 'unclear' : outcome} silent />
    <span>
      <strong>{blocks ? 'Ist es ausgefüllt, kommt das ganze Dokument nicht in FHIR an' : SAYS[outcome]}</strong>
      {targetsOf(finding, findings.resourceType) && <small>{targetsOf(finding, findings.resourceType)}</small>}
      {plan && outcome !== 'arrives' && <small>Geplantes Ziel: {describeFhirPath(plan.resourceType, plan.targetPath)}</small>}
    </span>
    <ArrowRight size={14} />
  </button>;
}

/** Marks a template field whose value gets to FHIR. */
export function FhirMark({ flatPath, findings }: { flatPath: string; findings: FormFindings }) {
  const finding = findings.of(flatPath);
  return reachesFhir(finding) ? <abbr className="fhir-mark" title={`${SAYS[finding.outcome]}: ${targetsOf(finding, findings.resourceType)}`}>FHIR</abbr> : null;
}
