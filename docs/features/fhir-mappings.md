# FHIR mappings

A HIP platform converts openEHR documents into FHIR resources by itself. This
feature shows which form fields survive that conversion, where they arrive, and
helps to plan what is missing. onEHR never changes a mapping: the mapping
service of the HIP is read-only, so a plan leaves onEHR as a list of wishes.

Background and decisions: [concept](../concepts/mapping-assistent.md) and
[build plan](../concepts/mapping-assistent-bauplan.md).

## What stays with the HIP

onEHR looks at the conversion, it takes no part in it.

| | HIP | onEHR |
| --- | --- | --- |
| Convert FHIR and HL7v2 into openEHR, and openEHR into FHIR | Yes | No |
| Create, change or switch off a mapping | Yes, whoever maintains it | No, the mapping service has no request for it |
| Fixed values, translations and conditions of single fields | Part of the mapping, not in the list | Only what a test run shows of them |
| Mappings with version, state and conditions | `GET /api/v1/mappings` | Shown for every template |
| Which field arrives where, what is lost, what changed since the last run | Not offered | Test run |
| Planned targets as a list for whoever builds them | Not offered | Yes |

## Where to find it

| Place | Shows |
| --- | --- |
| **FHIR-Mappings** (`/mappings`) | A map of everything the active connection converts: forms and HL7v2 messages, openEHR templates, FHIR resources |
| One template (`/mappings/:templateId`) | A line from every field to the place in FHIR it arrives at. Fields and places can be selected, `?field=`, `?place=` and `?form=` keep the view in the address |
| Form designer, tab **FHIR** | The same picture for the fields of this form, plus the [check after sending](fhir-debug.md) and the folder path |
| Form designer, field settings and palette | One line per field on what becomes of it, a mark on template fields that reach FHIR, and a filter for them |

All of it needs the permission `form.design`.

## Setting it up

Three settings of the connection (Settings, Verbindungen):

| Field | Needed for |
| --- | --- |
| FHIR-Connector-URL | Test runs. Service root only, onEHR appends `/fhir/R4` |
| Mapping-Service-URL | The list of mappings (`GET /api/v1/mappings`, kept for ten minutes) |
| Art des Systems: **Testsystem** | Test runs. Changing an address of the connection resets it |

Without a mapping service the pages say so, and the FHIR tab keeps the check
after sending. A connection plugin offers the list through the optional
`listMappings()` of `ConnectionAuthProvider`; the core knows nothing about HIP.

## What the picture shows

The mapping service lists which template becomes which resource, but not where
single fields go. Only a test run finds that out. What the page draws depends on
how much is known, and the line on top says which case it is:

| Known | Picture |
| --- | --- |
| No mapping | Dotted lines. They are proposals by onEHR, nothing of it exists |
| A mapping, no test run | No lines. On the right the places in FHIR that the list names, beside it by what the mapping recognises its data |
| A mapping and a test run | Solid lines, proven by the run |

An existing mapping gets no guessed lines unless someone asks for proposals:
they would be taken for the real ones.

A condition of the list without a value only says that the mapping looks at this
element. Mostly it seems to mean "has to be filled in", but hardly always:
`vg_Diagnosis` names the profile of tumour diagnoses, which have a mapping of
their own. Until the HIP team confirms the meaning, the page says "Geprüft wird"
and not that something is required.

## What the results mean

| Result | Meaning |
| --- | --- |
| Kommt an | The test value turned up at this place in FHIR |
| Geht verloren | The field was filled in, and nothing in FHIR changed with it |
| Nicht eindeutig | Something changes, but other fields could be the reason, or the template allows only one value |
| Nicht geprüft | No run yet, no test value possible, or the document did not get through |

A field can also keep the whole document from arriving. That is stated
separately, because then all other values of the document are missing, too.

## Test run

A run is about one template, not about a form. Its result counts for every form
on that template.

1. Save one document with an invented value in every field and wait for it in
   FHIR. The FHIR id is the first part of the composition's own id.
2. Save more documents in which the values change in different patterns. A place
   in FHIR that changes in the pattern of a field belongs to that field. This
   works for translated codes, too, without knowing the translation.
3. If a document does not arrive, find the fields that keep it back by halving.
   Test lost fields again on their own: some only arrive while others are empty.
4. Delete all documents again and check that FHIR no longer shows them.

A run saves at most 20 documents, or 40 when fields keep documents from
arriving. In the trial with 30 templates it was 10 to 26.

Rules that protect the connected system, all checked on the server:

- Only on connections marked as a test system, checked again before every single
  document.
- Only for one invented patient per system, "Mapping-Test, onEHR". No route
  accepts a patient or EHR id.
- One run per system at a time, enforced by a unique column.
- Every document carries the run in its author, so that it is found and deleted
  even after a crash. What could not be deleted stays visible with a button.
- EHRbase deletes logically. The documents remain in its version history, and
  the question before the start says so.

Templates whose document exists once per patient (`vg_Person`) cannot be tested.

## Changing a test value

On a test system every field carries its test value: the one of the last run, or
an invented one while there was no run. Whoever changes it sees at once what
FHIR makes of it. Opening the page saves nothing.

1. A change is sent 0.9 seconds after the last key, or at once with Enter, when
   the field is left, or when something is chosen.
2. The server saves one document with all values on the screen, waits up to
   twelve seconds for it in FHIR, reads the resource and deletes the document.
   On the stand-in this takes about two seconds.
3. The page writes the values from FHIR on their places, marks what is new and
   says which other fields arrive since then, or no longer.

| Situation | What the page does |
| --- | --- |
| Free values (text, number, date) | Recognised in the resource by themselves, also without a run |
| Selections | Their translation is known from the run, or as soon as only this field is changed |
| Text that only arrives with a code | The details of the field add one: ICD-10-GM, SNOMED CT, OPS, ATC, LOINC or any other, attached to the text or as coded text |
| A field that is emptied | It is left out of the document, unless the template demands it |
| The value is refused, or the document does not arrive | The reason stands above the picture, and the picture stays as it was |

The rules of a run apply here as well: test systems with a mapping only, only the
invented patient, and not while a run is on. The author of the document names it
as a test value. If it could not be deleted, the next test on this system does
it. Every test remains in the version history of EHRbase. Before the first
change the page says that a document is going to be saved.

Results of single tests are not stored. Reloading the page, **Zurücksetzen** or a
new run lead back to the last run, and exports always use the run.

## Planning and handing over

For a lost field the page proposes FHIR elements by name and data type, and any
element can be chosen or drawn to by hand. Proposals are guesses and marked as
such. Plans are stored per template and field (`mapping_target_plans`), shared
by everyone, and compared with the next run: not done yet, done, or arrives
elsewhere.

**Exportieren** creates the wishes as Markdown for whoever maintains the
mapping, or all fields as CSV.

## API

Base path `/api/mappings`.

| Route | Purpose |
| --- | --- |
| `GET /` (`?refresh=true`) | Mappings, templates and last results |
| `GET /templates/:templateId` | Fields, forms, plan and results of one template |
| `GET /templates/:templateId/findings` | Results and plan only, from the database. Used by the designer |
| `PUT /templates/:templateId/plan` | `{ resourceType, targets: [{ flatPath, targetPath, note? }] }`; `targetPath: null` removes a target |
| `POST /templates/:templateId/probes` | Starts a run, answers 202 |
| `POST /templates/:templateId/tests` | `{ values: { [flatPath]: { value, unit?, code?, terminology?, coded? } } }`. Saves one document, answers with its resource, and deletes it |
| `GET /probes/:id` | Progress |
| `POST /probes/:id/cancel`, `POST /probes/:id/tidy` | Stops a run; deletes what a run left behind |

A run that cannot start answers 409 with `no-mapping`, `one-per-patient`,
`no-fhir-address`, `no-test-system` or `probe-running`. A test answers the same,
and 400 `wrong-value` with the field in `messages[].path` or 422 `refused` when
EHRbase does not accept the document.

## Code

| Part | Place |
| --- | --- |
| Results, FHIR elements, proposals, reading a resource | `packages/core/src/fhir-mapping/` |
| Building documents, comparing, course of a run | `packages/openehr-engine/src/probe/` |
| Catalogue, test patient, run, page data | `apps/api/src/services/mapping*.ts`, `apps/api/src/routes/mappingRoutes.ts` |
| Reading the HIP's list | `packages/formbuilder-plugin-hip/src/mappings.ts` |
| Pages and FHIR tab | `apps/web/src/pages/mappings/` |

The course of a run is free of network and database (`runProbe` takes a
`ProbeSystem`), so every case can be tested. `apps/api/tests/support/fakeHip.js`
stands in for EHRbase, FHIR and the database in the API tests.

## Limits

- Results are only as good as the run: fixed values and conditions that a run
  does not hit stay unseen.
- Runs were checked on a local stand-in for the HIP with a real EHRbase, and with
  three templates on a real HIP test system (8 to 26 seconds). Changing single
  values was only tried on the stand-in so far.
- A value of one or two characters proves nothing by itself. Such a field counts
  as arriving only where a run has found its place.
- HL7v2 mappings are listed, not tested.
- Of the resources, onEHR knows the elements that are usual for forms, not all
  of FHIR.
