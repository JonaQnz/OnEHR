import type { FhirArrival, MappingFindings, MappingOverview, MappingPlanEntry, MappingRun, MappingTemplateDetail } from 'core';
import { API_BASE_URL } from '../../integration/apiBaseUrl';

async function request<T>(path: string, method = 'GET', body?: unknown, base = '/mappings'): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${base}${path}`, {
    method, credentials: 'include', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error || `Anfrage fehlgeschlagen (${response.status})`);
  return answer;
}

const template = (templateId: string): string => `/templates/${encodeURIComponent(templateId)}`;

export interface TargetChange {
  flatPath: string;
  /** `null` takes the target back. */
  targetPath: string | null;
  note?: string;
}

export const loadMappingOverview = (refresh = false): Promise<MappingOverview> => request(refresh ? '/?refresh=true' : '/');
export const loadMappingTemplate = (templateId: string): Promise<MappingTemplateDetail> => request(template(templateId));
export const loadFindings = (templateId: string): Promise<MappingFindings> => request(`${template(templateId)}/findings`);
export const startProbe = (templateId: string): Promise<MappingRun> => request(`${template(templateId)}/probes`, 'POST', {});
export const loadProbe = (id: string): Promise<MappingRun> => request(`/probes/${encodeURIComponent(id)}`);
export const cancelProbe = (id: string): Promise<MappingRun> => request(`/probes/${encodeURIComponent(id)}/cancel`, 'POST', {});
export const tidyUpProbe = (id: string): Promise<MappingRun> => request(`/probes/${encodeURIComponent(id)}/tidy`, 'POST', {});
export const planTargets = (templateId: string, resourceType: string, targets: TargetChange[]): Promise<{ plan: MappingPlanEntry[] }> =>
  request(`${template(templateId)}/plan`, 'PUT', { resourceType, targets });

/** What FHIR has of a person, as the server found it after a form was sent. */
export type FhirCheck = { status: 'unmapped' | 'no-fhir-patient' } | {
  status: 'ok'; resourceType: string;
  bundle?: { entry?: Array<{ resource?: Record<string, unknown> }> };
  /** The last document of this person from the form's template. */
  composition?: { reference?: string; flat: Record<string, unknown> };
};
export const checkInFhir = (formId: string, ehrId: string, resourceType: string): Promise<FhirCheck> =>
  request(`/${encodeURIComponent(formId)}/fhir-verify`, 'POST', { ehrId, resourceType }, '/forms');
/** What the automatic check after every submit found out lately, for all versions of the form. */
export const loadArrivals = (formId: string): Promise<FhirArrival[]> => request(`/${encodeURIComponent(formId)}/fhir-arrivals`, 'GET', undefined, '/forms');

/** What went wrong, in words for the page. */
export const messageOf = (reason: unknown): string => (reason instanceof TypeError ? 'Der onEHR-Server ist gerade nicht erreichbar.'
  : reason instanceof Error ? reason.message : 'Unerwarteter Fehler.');

/** Follows a run until its documents are deleted again. A single failed look does not end it. */
export async function followProbe(run: MappingRun, onChange: (run: MappingRun) => void, signal?: AbortSignal, every = 1000): Promise<MappingRun> {
  let latest = run;
  for (let failures = 0; !latest.finishedAt && !signal?.aborted;) {
    await new Promise((done) => { setTimeout(done, every); });
    if (signal?.aborted) break;
    try {
      latest = await loadProbe(run.id);
      failures = 0;
      onChange(latest);
    } catch (reason) {
      failures += 1;
      if (failures >= 5) throw reason;
    }
  }
  return latest;
}
