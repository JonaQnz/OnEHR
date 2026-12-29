# FHIR check after sending

Lets a designer check, per Form Section, whether the openEHR → FHIR
conversion of the connected platform actually produced the expected FHIR resource - without
Postman/Bruno, directly in the Form Builder's **FHIR** tab (called "FHIR
Debug" before it also showed the [mappings](fhir-mappings.md) of the form's
fields). This **verifies**, it never
**writes**: the platform itself converts a committed Composition into FHIR
server-side (see `fhirCdrService.ts`'s own doc comment on the
Patient/Encounter-vs-clinical-templates split), so Forms' job here is only
to search for and display what landed.

## Why this shape

The low-level infrastructure already existed in full before this feature:
`fhirCdrService.ts` (generic FHIR create/get/search against the CDR),
`integrationCallLogService.ts` + `ehrbaseAdminRoutes.ts`'s `/call-logs`
family (full request/response history, already filterable by `ehrId`/
`patientId`/`resourceType`), and an existing debug-tab UI precedent in
`apps/web/src/pages/patients/PatientDetail.tsx`. This feature wires that
into the Form Builder rather than rebuilding it.

## Pieces

### `Patient.fhirPatientId` (`apps/api/prisma/schema.prisma`)

Set only when a patient was created through the FHIR CDR connector (a
connection whose plugin creates patients through FHIR - see `patientService.createPatient()`'s `'fhir'`
mode). `ehrbaseConnectionPlugins.ts`'s `createFhirPatient()` already reads
the created FHIR `Patient`'s `identifier` entry with `system:
'ehrbase://love.is.in.the.ehr'` to get the authoritative linked `ehrId`
(confirmed live against the sandbox connector, predates this feature) -
this only adds persistence for the `fhirPatientId` half, previously
discarded after the call returned.

Not stored as openEHR clinical data on the Person template: `Person
.v1.1.1`'s only `DV_IDENTIFIER` fields are insurance number and
organisation identifiers (checked while building this), none a free
person-level identifier slot - so it lives here as Forms-internal
metadata alongside `ehrId`, which was already a `Patient` column.

### `FORM_FHIR_MAPPING_EXTENSION_KEY` (`packages/core/src/fhir-mapping`)

`'formbuilder.fhir-mapping'` on a form's `extensions` - `{ resourceType:
string; searchParams?: Record<string, string> }`. Set by the switch "Nach
jedem Absenden prüfen" in the FHIR tab. The resource type comes from the
connection's list of mappings; only where there is none it is typed in (free
text with suggestions - the platform's resource-type vocabulary isn't hardcoded
anywhere in this app). A form that still looks for another type than the
mapping produces gets a hint with a button. Saved through the same generic
`PUT /forms/:id` every other FormBuilder tab already uses, so it can only be
changed in a draft.

### `fhirVerificationService.ts` (`apps/api/src/services/`)

`verifyFhirForSubmission(formId, ehrId, options)` → one of:
- `{ status: 'unmapped' }` - neither `FORM_FHIR_MAPPING_EXTENSION_KEY` nor the
  caller names a resource type (the default for a form that hasn't opted in
  yet).
- `{ status: 'no-fhir-patient' }` - the form is mapped, but this patient
  has no `fhirPatientId` on file (only patients created through the FHIR
  CDR connector have one).
- `{ status: 'ok', resourceType, bundle, composition? }` - a real FHIR
  search (`GET /{resourceType}?patient=<fhirPatientId>&_sort=-_lastUpdated
  &_count=5&...searchParams`, via `fhirCdrService.searchFhirResource()`)
  plus, best-effort, the same latest-Flat-Composition context
  `buildSessionRuntimeContext()` already loads for `context.composition`
  (`EhrbaseDataProvider.loadLatestCompositionContext()`) - so a designer
  can eyeball the openEHR side and the FHIR side together. A composition-
  context failure never hides an otherwise-successful FHIR result.

`searchFhirResource()` itself gained an optional `context` parameter
(`ehrId`/`patientId`/`formId`/`sessionId`/`operation`) so this specific
caller's searches get logged via `logIntegrationCall()` the same way
`createFhirResource()`'s writes already were - every other existing
caller (the raw admin `/fhir-cdr/:resourceType` route) omits it and stays
unlogged, unchanged.

Called by `POST /api/forms/:id/fhir-verify` (`form.design`), the FHIR tab's
"Jetzt prüfen" button. Callable any time, including against a draft, for
on-demand debugging. The body may name a `resourceType`: the tab passes the one
from the list of mappings, so the check also works for a form that hasn't opted
in. The saved `searchParams` only apply to the saved type.

### After every submit: `checkArrivalInFhir()`

Started by `postCommitSteps.ts`'s `startPostCommitSteps()` for every document
that was saved, on its own or as part of a Composition. Never awaited before
the submit is answered, never allowed to fail it.

- It looks for exactly this document: `GET /{resourceType}?_id=<first part of
  the version uid>`. The platform keeps the id of the document and counts
  `meta.versionId` along with its versions. Checked read-only on the real
  system on 2026-12-25 with 71 documents of the clinical templates, 66 of them
  in version 2: all found, all with the number of their version. So a change
  only counts as arrived once the new version is there (`isConvertedFrom()` in
  `core`). The patient needs no `fhirPatientId`.
- Not for `Patient`. A person has an id of their own in FHIR, so the document of
  a Person form cannot be found there. The tab says so instead of offering the
  check.
- The platform converts after saving. The check looks again after 1, 2, 4, 8 and 15
  seconds, half a minute in all, and only logs the last look: one
  `IntegrationCallLog` row with `operation: 'verify-arrival'`. `success` is the
  answer. Status 200 without success means the document was not there, any other
  status means FHIR could not be asked.
- A server that stops within that half minute leaves no answer. The check is
  not repeated.
- `GET /api/forms/:id/fhir-arrivals` (`form.design`) lists the last ten answers
  over all versions of the form, because documents are sent with the published
  version while designers look at the draft. The tab shows the latest one and
  loads them again when its window gets the focus back.

Until 2026-12-25 this check ran at the moment of saving, before the platform had
converted anything, and the tab did not say what it had found.

Deliberately **not** wired to draft autosave, despite the literal request
covering "submit or save as draft": `LiveForm.tsx`'s `saveDraftNow()` is
the identical code path for the manual "Entwurf speichern" button and the
debounced autosave timer (default 2.5s of inactivity, and
`pushDraftsToProviderByDefault: true` means most forms already round-trip
every draft to the provider) - not distinguishable server-side, and a FHIR
verify call on every autosave tick would be noise against a real external
CDR. The manual "Jetzt prüfen" button covers the "I just saved a draft and
want to check" case instead.

### `IntegrationCallLog.formId` / `.sessionId`

Added so a verification call is traceable back to the form/
session that triggered it - every other call site (patient creation, a
normal Composition commit, the raw admin explorer) leaves both unset, same
as `ehrId`/`patientId` already do for calls that aren't about a specific
patient. `GET /admin/ehrbase/call-logs` has a `formId` filter for them
(`system.configure`, same as the rest of that router).

### Which FHIR server is asked

The one of the active connection (`fhirBaseUrl`, service root without
`/fhir/R4`). `FHIR_CDR_URL` only fills in where the connection names none.
Address and token always belong to the same connection. Without an address the
call ends with 409 `FHIR_NOT_CONFIGURED` before anything is sent.

## Deliberately out of scope (for now)

- Forms never authors/writes a FHIR resource itself - see "Why this
  shape" above.
- `searchParams` beyond `patient=` is API-/extension-level only for now -
  no dedicated UI to edit it yet (edit `formbuilder.fhir-mapping` directly
  via the Live JSON tab if a form needs one).

## Tests

- `packages/core/tests/fhir-mapping.test.js` - `getFormFhirMapping()`'s
  parsing/trimming/filtering.
- `apps/api/tests/fhir-verification-service.test.js` - all three result
  statuses, search-parameter/context construction, and that a failed
  best-effort composition-context lookup never hides a successful result.
  After a submit: waiting for the right version, one answer in the log, a
  missing document, an unreachable server, and the list over all versions.
- `apps/api/tests/fhir-cdr-service.test.js` - address and token of the active
  connection, and no call without an address.
- `apps/web/src/pages/mappings/FormFhir.test.tsx` - the tab itself.
- Live-tested against a FHIR CDR on a test system (before the tab was
  rebuilt): created a real
  FHIR-CDR-backed test patient (confirmed `fhirPatientId` persisted),
  mapped a real form to `Observation` via the FHIR Debug tab, ran "Jetzt
  prüfen" - real Bundle response rendered, call log appeared in the tab's
  history filtered by `formId`, `IntegrationCallLog.form_id`/`ehr_id`
  confirmed correct in the database directly.
