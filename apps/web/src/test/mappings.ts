import { vi } from 'vitest';
import type { MappingFieldResult, MappingRun, MappingTemplateDetail } from 'core';
import type { AuthState } from '../components/authState';
import { API_BASE_URL } from '../integration/apiBaseUrl';

/** Invented data for the tests of the mapping pages. */
export const TEMPLATE = 'test_BloodPressure.v1.1.0';

export const auth = (...permissions: string[]): AuthState =>
  ({ loading: false, authenticated: true, mode: 'local', roles: [], permissions, reload: async () => undefined });

export const run = (templateId = TEMPLATE, extra: Partial<MappingRun> = {}): MappingRun => ({
  id: `run-${templateId}`, templateId, resourceType: 'Observation', status: 'finished', step: 'done', progress: { saved: 4, arrived: 4 }, remaining: 0,
  startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z', ...extra,
});

const at = (name: string): string => `${TEMPLATE}/blood_pressure/any_event/${name}`;
export const FIELD = { systolic: at('systolic'), comment: at('comment'), position: at('position') };
const RESULTS: MappingFieldResult[] = [
  { flatPath: FIELD.systolic, outcome: 'arrives', targets: [{ path: 'component(8480-6).valueQuantity.value' }] },
  { flatPath: FIELD.comment, outcome: 'arrives', targets: [{ path: 'note.text' }] },
  { flatPath: FIELD.position, outcome: 'lost', targets: [] },
];
const field = (flatPath: string, label: string, rmType: string) => ({ flatPath, label, rmType, section: ['Blutdruck'], repeatable: false });

/** A tested template: two of its three fields arrive. */
export const detail = (extra: Partial<MappingTemplateDetail> = {}): MappingTemplateDetail => ({
  system: { name: 'Demo-System', purpose: 'test' }, templateId: TEMPLATE, resourceType: 'Observation',
  mappings: [{ id: 'm', name: 'Blutdruck', active: true, version: '4', source: { protocol: 'FHIR', type: 'Observation' }, target: { protocol: 'openEHR', type: 'Composition' }, templateId: TEMPLATE, conditions: [] }],
  fields: [field(FIELD.systolic, 'Systolisch', 'DV_QUANTITY'), field(FIELD.comment, 'Kommentar', 'DV_TEXT'), field(FIELD.position, 'Position', 'DV_CODED_TEXT')],
  forms: [], plan: [], run: { ...run(), results: RESULTS, unexplained: [], outdated: false }, ...extra,
});

export interface Call { method: string; path: string; body?: unknown }
/** Answers like the server, by "METHOD /path". A function gets the call; everything unknown is a 404. */
export function stubApi(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', path: decodeURIComponent(String(url).slice(API_BASE_URL.length).split('?')[0]), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(call);
    const answer = answers[`${call.method} ${call.path}`];
    const value: unknown = typeof answer === 'function' ? answer(call) : answer;
    return value instanceof Response ? value : new Response(JSON.stringify(value ?? { error: 'Nicht gefunden' }), { status: value === undefined ? 404 : 200 });
  }));
  return calls;
}
