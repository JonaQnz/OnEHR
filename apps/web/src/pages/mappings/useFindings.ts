import { useEffect, useMemo, useState } from 'react';
import { fieldFindings, type FieldFinding, type MappingFindings } from 'core';
import { loadFindings } from './mappingApi';

export interface FormFindings { resourceType: string; tested: boolean; of: (flatPath: string) => FieldFinding }

/** What is known about the fields of a form's template, read again whenever the designer comes back into view. */
export function useFindings(templateId: string, inView: boolean): FormFindings | null {
  const [findings, setFindings] = useState<MappingFindings | null>(null);
  useEffect(() => {
    if (!templateId || !inView) return;
    let current = true;
    // It only adds to the designer. Without an answer nothing is said about FHIR there.
    loadFindings(templateId).then((loaded) => (Array.isArray(loaded?.plan) ? loaded : null), () => null).then((loaded) => { if (current) setFindings(loaded); });
    return () => { current = false; };
  }, [templateId, inView]);
  return useMemo(() => {
    const resourceType = findings?.run?.resourceType ?? findings?.plan[0]?.resourceType;
    return findings && resourceType ? { resourceType, tested: findings.run !== undefined, of: fieldFindings(findings) } : null;
  }, [findings]);
}

export const reachesFhir = ({ outcome }: FieldFinding): boolean => outcome === 'arrives' || outcome === 'partly';
