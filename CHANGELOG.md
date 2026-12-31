# Changelog

Versions follow [Semantic Versioning](https://semver.org). As long as a version is marked as beta, formats and interfaces can
change with every release; such changes are listed here.

## 1.0.0-beta.1 (not released yet)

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
