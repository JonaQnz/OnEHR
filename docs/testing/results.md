# Test results against real systems

Written by `npm run test:cdr -- --publish` from the last run on a developer machine. Do not edit by hand.

Every run starts empty containers with EHRbase, PostgreSQL and HAPI FHIR, stores documents through onEHR and reads them back
from EHRbase. The workflow [CDR integration](https://github.com/JonaQnz/OnEHR/actions/workflows/cdr.yml) runs the same suites for
every push to `main` and `develop` and every pull request, and shows the result on the page of each run.

What the suites need and how to run them: [EHRbase integration tests](ehrbase-integration.md).

## EHRbase 2.38.0

2026-12-29 · commit `5eb5a1d` plus changes not committed at the time · Node.js 26.13.1

| | Suite | Passed | Failed | Skipped | Time |
| --- | --- | ---: | ---: | ---: | ---: |
| ✅ | [Saving new and changed documents](../../apps/api/tests/integration/ehrbase-clinical-save.test.js) | 7 | 0 | 0 | 12 s |
| ✅ | [Forms made of several sections](../../apps/api/tests/integration/composition-save-plan.test.js) | 17 | 0 | 0 | 8 s |
| ✅ | [Forms with scripts and codes](../../apps/api/tests/integration/test-forms.test.js) | 18 | 0 | 0 | 74 s |
| ✅ | [Clinical example "Stationäre Aufnahme"](../../tests/integration/admission-package.test.js) | 5 | 0 | 0 | 27 s |
| ✅ | [Basic packages](../../tests/integration/basis-packages.test.js) | 6 | 0 | 0 | 25 s |
| ✅ | [History packages](../../apps/api/tests/integration/basis-bundles.test.js) | 5 | 0 | 0 | 12 s |
| ✅ | [openEHR data types](../../tests/integration/rm-types.test.js) | 22 | 0 | 0 | 52 s |
| ✅ | [Drinking and sleep diaries](../../apps/api/tests/integration/diary-bundles.test.js) | 3 | 0 | 0 | 8 s |
| ✅ | [Mobility package](../../apps/api/tests/integration/mobilitaet-bundle.test.js) | 1 | 0 | 0 | 3 s |
| ✅ | [Import into the terminology server](../../packages/formbuilder-plugin-hapi-terminology/tests/import.integration.test.js) | 6 | 0 | 0 | 3 s |
| ✅ | [Two people editing at once](../../apps/api/tests/integration/form-concurrency.test.js) | 15 | 0 | 0 | 11 s |

## EHRbase 2.30.0

2026-12-29 · commit `5eb5a1d` plus changes not committed at the time · Node.js 26.13.1

| | Suite | Passed | Failed | Skipped | Time |
| --- | --- | ---: | ---: | ---: | ---: |
| ✅ | [Saving new and changed documents](../../apps/api/tests/integration/ehrbase-clinical-save.test.js) | 7 | 0 | 0 | 5 s |
| ✅ | [Forms made of several sections](../../apps/api/tests/integration/composition-save-plan.test.js) | 17 | 0 | 0 | 6 s |
| ✅ | [Forms with scripts and codes](../../apps/api/tests/integration/test-forms.test.js) | 18 | 0 | 0 | 61 s |
| ✅ | [Clinical example "Stationäre Aufnahme"](../../tests/integration/admission-package.test.js) | 5 | 0 | 0 | 13 s |
| ✅ | [Basic packages](../../tests/integration/basis-packages.test.js) | 6 | 0 | 0 | 15 s |
| ✅ | [History packages](../../apps/api/tests/integration/basis-bundles.test.js) | 5 | 0 | 0 | 11 s |
| ✅ | [openEHR data types](../../tests/integration/rm-types.test.js) | 22 | 0 | 0 | 30 s |
| ✅ | [Drinking and sleep diaries](../../apps/api/tests/integration/diary-bundles.test.js) | 3 | 0 | 0 | 7 s |
| ✅ | [Mobility package](../../apps/api/tests/integration/mobilitaet-bundle.test.js) | 1 | 0 | 0 | 3 s |
| ✅ | [Import into the terminology server](../../packages/formbuilder-plugin-hapi-terminology/tests/import.integration.test.js) | 6 | 0 | 0 | 4 s |
| ✅ | [Two people editing at once](../../apps/api/tests/integration/form-concurrency.test.js) | 15 | 0 | 0 | 12 s |

## What the suites check

The names come from the tests, here from the run against EHRbase 2.38.0.

### Saving new and changed documents

- one contribution creates a document and changes another one
- a stale base version rejects the complete contribution, including the new document
- an edit changes only its own fields in a document of another system
- a change that would drop something the form does not show is refused and named
- repeated entries keep what belongs to them, ambiguous changes are refused
- an edit keeps the documented time of the original
- filing a document into a folder twice leaves one entry

### Forms made of several sections

- only the changed diagnosis becomes a new version; finalizing again saves nothing
- an entirely unchanged form succeeds without a Contribution
- a new form saves the filled section only
- a document changed elsewhere or emptied stops the save and names its section
- several documents are offered; the chosen one is edited, an outdated reference opens the current version
- a reference to another patient or another template is refused
- a conflict is settled on top of the current version, another change has to be seen first
- a read-only section shows data and stays out of the save, a missing document may leave a section empty
- documents opened from a widget are saved together with the form
- opening shows exactly the listed version and stores nothing; editing takes the current one
- a document is edited once per form, whichever way it was opened
- a widget starts only what it offers
- a stored diagnosis is taken over with its origin; later changes to it leave the admission alone
- a section submitted on its own stores the origin as well
- taking over is refused twice, for outdated or foreign documents and without a complete mapping
- technical details show versions, documents, AQL and save attempts of the own session only
- a follow-up step that gave up is shown and can be repeated without saving again

### Forms with scripts and codes

- both forms are stored together: codes, mappings, units and computed values
- a draft and its submission store the same as the common save
- saving a single form again after a lost answer never stores a second document
- two requests at once and lost drafts lead to one document
- a document changed by someone else after a lost answer is a conflict, not overwritten
- a common save is settled from any page before it is repeated
- a common save arriving late or left behind by a stopped server blocks nobody
- what a script or a user must not send is refused with the field
- a script with a mistake is not saved, the message names its line
- a form without attached codes stores the same, yes and no included
- a form generated from the template stores and reads every kind of field
- repeated measurements and orders are stored and changed in a shared form
- what a template demands within an optional part is demanded once the part is started
- a folder of the palette stores two rows as two measurements, alone and in a shared form
- several kinds of measurements beside each other are stored in a shared form
- an answer the template has no room for stops a shared form and is named
- the check of stored documents finds what the writer before December 2026 lost, and only reads
- codes from the terminology server and from an own list reach the Composition

### Clinical example "Stationäre Aufnahme"

  - nine documents of six templates share one contribution
  - the widgets show what was stored
  - a correction and a new entry are the second contribution, everything else stays
  - opening a document without changing it stores nothing
- the admission example ends up in the CDR as one contribution

### Basic packages

  - vitalzeichen
  - schmerz
  - pflegeassessment
  - sozialanamnese
  - kurzuebersicht
- basic packages on a disposable EHRbase and PostgreSQL

### History packages

  - allergien
  - medikation
  - eingriffe
  - familie
- Clinical history packages on disposable EHRbase, PostgreSQL and HAPI

### openEHR data types

  - DV_TEXT
  - DV_CODED_TEXT
  - DV_ORDINAL
  - DV_QUANTITY
  - DV_COUNT
  - DV_PROPORTION
  - DV_BOOLEAN
  - DV_DATE
  - DV_DATE_TIME
  - DV_TIME
  - DV_DURATION
  - DV_IDENTIFIER
  - DV_URI
  - DV_EHR_URI
  - DV_PARSABLE
  - DV_INTERVAL\<DV_QUANTITY>
  - DV_INTERVAL\<DV_QUANTITY> without limits in the template
  - DV_INTERVAL\<DV_COUNT>
  - DV_INTERVAL\<DV_DATE_TIME>
  - DV_SCALE
  - DV_MULTIMEDIA
- openEHR data types

### Drinking and sleep diaries

  - trinken
  - schlaf
- Hub diaries on disposable EHRbase, PostgreSQL and HAPI

### Mobility package

- Mobility starter: install, export, reimport, save and query two encounters

### Import into the terminology server

  - before the upload it is reported as missing
  - after it, codes are found by code and by words in any order
  - a newer version takes over, a pinned one stays
  - an existing version is not replaced
  - sixteen thousand codes, the size of ICD-10-GM, can be uploaded and searched
- an uploaded terminology works at once although it was searched before

### Two people editing at once

  - form: simultaneous saves, stale retry and deliberate reload
  - composition: simultaneous saves, stale retry and deliberate reload
  - parallel draft creation and restore allocate distinct versions
  - concurrent sibling publication leaves one active version
  - publish refuses a stale dashboard or designer revision
  - archive refuses a stale dashboard or designer revision
  - delete refuses a stale dashboard or designer revision
  - apply-template refuses a stale dashboard or designer revision
  - restore refuses a stale dashboard or designer revision
  - create-draft refuses a stale dashboard or designer revision
  - package updates and manual drafts share one version sequence
  - parallel edits reuse a session only for the same owner, create stays independent
  - two tabs editing values, idempotent retry and cross-user isolation
  - a composition resumes once per user, explicit new launches stay separate
- Two designers against PostgreSQL and the real Forms HTTP API
