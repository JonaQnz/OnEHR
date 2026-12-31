# Known limits

What onEHR does not do, or not yet. The list helps to decide whether the current beta fits a purpose. Open work on openEHR
conformance is in the [openEHR to-do list](openehr-todo.md).

## Status

- **Beta.** Data formats and interfaces can still change between versions. The database is upgraded automatically, a way back
  exists only through a [backup](deployment.md).
- **Not a medical device.** onEHR has no CE marking and no clinical approval. The included forms, scores and code lists are
  examples and need a professional review before anyone relies on them.
- **For test systems with invented patients.** Productive use needs an assessment of risk, data protection and operation by the
  organisation that runs it.

## openEHR

- **Data types:** `DV_MULTIMEDIA`, `DV_SCALE` and intervals other than quantities cannot be entered. The
  [table of data types](rm-data-types.md) shows every type with the measured result.
- **Templates:** ADL 1.4 operational templates (OPT) only. ADL 2 is not supported. onEHR does not edit archetypes or templates.
- **Missing values:** an empty field is left out of the document. `null_flavour` cannot be entered.
- **Partial dates** such as "March 2026" cannot be entered.
- **CDR:** onEHR is built for EHRbase and tested against [2.30.0 and 2.38.0](testing/results.md). It uses the openEHR REST
  API, but also EHRbase's WebTemplate and FLAT formats. Other CDRs are not supported. A one-time
  [test against FerroEHR](testing/second-cdr.md) shows where they differ.
- **AQL widgets** compare times as text, the way EHRbase does. Times with different precision or time zones can end up in a
  different order than expected.

## Rights and data protection

- There are two roles, user and administrator. Every signed-in user can find and open every patient of the installation. Access
  by ward or by treatment relationship is not implemented.
- There is no automatic deletion. Retention periods for patients, sessions, drafts and logs have to be organised outside onEHR.
- Plugins run with all rights of the server, see [scripts and plugins](security/scripts-and-plugins.md).

## Operation

- One API process per database. Running several at once is not tested.
- No measured figures for load or large patient numbers are available.
- Form scripts and filling in a form need a connection to the server. There is no offline mode.
- The web interface is in English and German; a few technical parts of the designer are in English only. Forms can be written
  in any language and [translated](languages.md). The forms of the example packages are in German.
- The browser tests run in Chromium. Firefox and Safari are not part of the automated tests.
- Terminologies such as ICD-10-GM, SNOMED CT or LOINC are not included. They need a FHIR terminology server (tested with HAPI
  FHIR 8.8.0) and, depending on the terminology, a licence.
