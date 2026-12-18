import type { APIRequestContext } from '@playwright/test';

const API_BASE_URL = process.env.E2E_API_URL || process.env.E2E_BASE_URL || 'http://localhost:3001';

/** Creates a unique, human-readable name for data this suite writes. The
 * specs never delete the forms they create, so every run is identifiable in
 * the instance (operator can spot `UI-Test:` rows and the date/time suffix). */
export function uiTestName(kind: string): string {
  const stamp = new Date().toISOString().slice(0, 16);
  const suffix = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `UI-Test: ${kind} ${stamp}-${suffix}`;
}

export const UI_TEST_TEMPLATES = [
  'ui_test_vital_signs_icu.v1',
  'ui_test_aufnahme.v1',
  'ui_test_verlauf.v1',
] as const;

export interface TestPatient {
  id: string;
  patientId: string;
  firstName: string;
  lastName: string;
}

/** Creates a real patient (and, via createPatient's own EHRbase call, a
 * real EHR) through the same API the app's own "Patient anlegen" flow
 * uses - not a mock/fixture. Tagged with an "E2E-" patientId prefix and a
 * distinctive surname so it's trivially identifiable (and safely
 * deletable) among the rest of this dev instance's data; there's no
 * DELETE /api/patients endpoint yet, so cleanup here would have nothing to
 * call - see apps/api/src/routes/patientRoutes.ts. */
export async function createTestPatient(request: APIRequestContext): Promise<TestPatient> {
  const patientId = `E2E-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const response = await request.post(`${API_BASE_URL}/api/patients`, {
    data: { patientId, firstName: 'E2E', lastName: `Testpatient ${patientId}`, birthDate: '1990-01-01', gender: 'other' },
  });
  if (!response.ok()) throw new Error(`Failed to create E2E test patient (${response.status()}): ${await response.text()}`);
  const body = await response.json();
  return body.patient as TestPatient;
}

/** Creates an empty draft through the same POST /api/forms the Dashboard's
 * "Neu erstellen" modal (CreateFormModal.tsx) uses. Deliberately without a
 * template: the Designer's own template picker must be exercised by the UI
 * tests (`Select a WebTemplate"), so no template is applied here. */
export async function createDraftForm(
  request: APIRequestContext,
  name: string,
  kind: 'form' | 'composition',
): Promise<any> {
  const response = await request.post(`${API_BASE_URL}/api/forms`, {
    data: { name, kind },
  });
  if (!response.ok()) {
    throw new Error(`Failed to create E2E draft form (${response.status()}): ${await response.text()}`);
  }
  const body = await response.json();
  if (!body?.form?.id) throw new Error('POST /api/forms returned no form id');
  return body.form;
}

/** Reads the current persisted canonical definition of a form - used by the
 * UI specs to compare bindings before/after edits and to confirm the UI
 * actually saved what it showed. */
export async function getForm(request: APIRequestContext, id: string): Promise<any> {
  const response = await request.get(`${API_BASE_URL}/api/forms/${encodeURIComponent(id)}`);
  if (!response.ok()) {
    throw new Error(`Failed to read E2E form ${id} (${response.status()}): ${await response.text()}`);
  }
  const body = await response.json();
  return body.canonical_json;
}
