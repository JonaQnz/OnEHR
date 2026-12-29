# Data model and API overview

The main tables and endpoints. The [wiki](https://github.com/JonaQnz/OnEHR/wiki) describes the individual areas in more detail.

## Database

The system uses PostgreSQL with Prisma ORM. Key tables, grouped by area:

**Forms & Templates**
- `Form`: canonical Form Section / Form models (`id`, `name`, `version`, `status`, `canonical_json`).
- `Template`: imported and parsed openEHR WebTemplates.

**Sessions & Clinical Data**
- `CompositionSession` / `FormSession`: live Form/Form Section instances tied to a patient, with autosave state.
- `CompositionVersionEvent`: version history, audit trail, and semantic diff entries per Composition.
- `ClinicalTransaction` / `ClinicalTransactionOperation`: grouped Contribution saves spanning multiple Composition blocks.
- `Patient`: discovered or imported patient/EHR records.

**Integration & Widgets**
- `AqlFunction` / `CodeFunction`: reusable, versioned AQL queries and sandboxed JS functions.
- `DataWidget`: read-only clinical data cards driven by AQL functions.
- `IntegrationCallLog`: call-log history for outbound integration calls (e.g. the FHIR check after sending).
- `MappingProbeRun` / `MappingTestPatient` / `MappingTargetPlan`: test runs of FHIR mappings, their invented patient, and planned targets.

**Auth & Audit**
- `ApplicationUser` / `RoleAssignment` / `IdentityLink`: accounts, permissions, and linked external identities.
- `ApplicationSession`: opaque server-side sessions.
- `AuditEvent`: structured audit log for auth and administrative actions.

## API endpoints

A selection of the routes.

### Forms (`/api/forms`)
- `GET /api/forms` / `GET /api/forms/:id`: list / fetch canonical forms.
- `POST /api/forms/generate`: generate a new canonical form model from a WebTemplate registry.
- `GET /api/forms/:id/export/cambio`: export to `CambioForm.v1.1` format.

### Live Sessions (`/api/form-sessions`, `/api/composition-sessions`)
- `POST /api/form-sessions`: start a new Form Section session for a patient.
- `PATCH /api/form-sessions/:id`: autosave form values (draft mode).
- `POST /api/form-sessions/:id/provider/submit`: submit a composition to a provider (e.g. EHRbase).
- `POST /api/composition-sessions/:id/blocks`: attach a Form Section block to a running Composition.

### WebTemplates (`/api/templates`)
- `GET /api/templates` / `POST /api/templates/import`: list / upload & parse WebTemplates.

### Integration functions (`/api/functions/aql`, `/api/functions/code`, `/api/widgets`)
- CRUD + `run`/`query` endpoints for AQL functions, sandboxed code functions, and the clinical data widgets built on top of them.

### Auth & Users (`/api/auth`, `/api/admin/users`)
- Login/logout/session endpoints, user administration, role assignment, and audit event retrieval.

### Plugins (`/api/plugins`)
- `GET /api/plugins`: retrieve loaded plugin manifests and UI contributions.
- `POST /api/plugins/actions/:pluginId/:actionId`: proxy execution requests to secure plugin backend handlers.

