# Changelog

Versions follow [Semantic Versioning](https://semver.org). As long as a version is marked as beta, formats and interfaces can
change with every release; such changes are listed here.

## Unreleased

### Added

- Before a form is published, onEHR names the fields without an openEHR binding. Their answers exist only in onEHR and do not come
  back when it is set up again.
- onEHR adds the template `onehr_form_instance.v1` to EHRbase when it is missing, after a connection is saved and before a form
  starts. It never replaces an existing one. If EHRbase refuses it, new forms do not start and name the reason. The settings of
  the connection offer the template for download, so that it can be uploaded by hand.
- A form keeps the same ID in every installation, however often its package is passed on. A newer package finds its form again,
  also where the form was first made. Published forms carry a checksum of their content.
- Finalizing a form also stores which form it was and which documents belong to it, as one more document in the same contribution.
  It holds no clinical values, and names its author so that another installation recognizes them. This prepares that filled-in
  forms can be opened again after onEHR was set up anew; opening them is not possible yet. Forms saved with an earlier version have
  no such document until one of their sections is changed. **Own AQL queries for any `COMPOSITION` now find these documents too**
  ([how to leave them out](docs/testing/contributions.md#limits)).
- The record also lists the forms EHRbase holds for the patient that were not filled in in this installation, with their author,
  time and sections, and says whether a document was changed or withdrawn since. They cannot be opened yet. Without a connection
  the list shows the last known state and says so.
- "Settings" → "Connections" can read the filled-in forms of all patients again, with progress.
- A package can include the earlier versions of its form with the sections they had. The export page includes them unless told
  otherwise. They are imported as archived and cannot be started. Such packages have format 2.1, which earlier onEHR versions and the
  Hub do not accept; all others stay at 2.0 ([details](docs/form-bundles.md#frühere-versionen)).

### Changed

- Drafts stay in onEHR. EHRbase gets a document only when a form is finalized, no longer while it is still being filled in,
  whatever the setting said before. The setting for sending drafts now applies to plugins that accept them. Drafts an earlier
  version already sent are continued when the form is finalized.
- A finalized document is shown exactly as it was stored. Fields without a value no longer show the default value of the form,
  neither when viewing nor when editing an existing document, and scripts no longer recalculate stored results when it is only
  shown. While viewing, scripts also call no connectors ([details](docs/scripting-integration.md#gespeicherte-dokumente)).
- A form imported into an existing line keeps the version number of its source if no version there is as high.
- With EHRbase, the documents of a form are always stored together, also if the form allows separate saves.
- A section changed after its form was saved stays part of the form, which then names the new version of the document. This needs
  exactly the version of the section it was saved with, also if that is archived by now.
- An interval of quantities whose limits the template does not name can now also be saved in a section on its own. Before, EHRbase
  refused it.

## 1.0.0-beta.1 (2026-12-31)

The first version meant for people outside the project. It is a beta: for test systems with invented patients, without clinical
approval. Please read the [known limits](docs/limitations.md) first.

### What it can do

- Design forms from openEHR WebTemplates, combine them on pages and publish them in versions
- Fill in forms with calculated values, conditional fields, code search and repeated groups
- Store all documents of a form in one [contribution](docs/testing/contributions.md) in EHRbase, with version history and
  conflict detection
- Show earlier documents through AQL widgets and open or correct them from there
- Exchange complete form packages, with thirteen examples included
- Extend the server and the interface with plugins

### New

- Isolated [demo](docs/demo.md) with synthetic patients and its own EHRbase, in GitHub Codespaces or locally with
  `npm run demo:start`
- Clinical example package [Stationäre Aufnahme](examples/bundles/aufnahme/README.md) with an invented case to play through
- Tests against EHRbase 2.30.0 and 2.38.0 with a [public result](docs/testing/results.md), also as `npm run test:cdr`
- Interface in [English and German](docs/languages.md), further languages as files. Forms carry translations, taken from the
  openEHR template where it has them
- Measured [table of the supported openEHR data types](docs/rm-data-types.md)
- [Security model of scripts and plugins](docs/security/scripts-and-plugins.md) and [known limits](docs/limitations.md)
- [Private way to report a vulnerability](SECURITY.md)

### Changed

- **The interface starts in English**, also on installations that exist already. German is a setting (`language`) or
  `APP_LANGUAGE=de`.
- **Script calls and plugin actions know only the patient of the open form.** The server takes form, patient and EHR from the
  stored session, which has to belong to the person. `patient.get` has no input any more: replace
  `api.call("patient.get", { id })` with `api.call("patient.get", {})`. In a plugin, `patientId` is missing without a session,
  and `metadata` never contains anything the browser sent.
- Signing in with the accounts of a connected platform is now `USER_AUTH_MODE=platform`, with its administrators in
  `FORMS_PLATFORM_ADMIN_EMAILS`.
- The Docker Compose files for development publish their ports on `127.0.0.1` only. Until now, the database and its known
  password could be reached from the whole network.
- Everything of this project is licensed under the [MIT License](LICENSE), see [NOTICE](NOTICE) for the content of others.

### Fixed

- A message that depends on another field disappears as soon as that field is filled in. Until now, "enter at least one
  measurement" stayed on screen when the time was entered first.
- Wide tables no longer cover the neighbouring card on pages with two columns.
- Several people saving at the same moment no longer block each other on a small server. A save waited for a second database
  connection while holding the first, and ended with an error although EHRbase had stored the documents.
- Publishing and saving no longer stop with an error when the database takes longer than five seconds.

### Known problems

- An interval of quantities without limits in the template is stored but not shown again,
  see [data types](docs/rm-data-types.md).
