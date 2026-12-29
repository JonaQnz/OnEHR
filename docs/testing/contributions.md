# Saving as a contribution

A form in onEHR often fills several documents: vital signs, medication, a score. In openEHR they belong into one
[CONTRIBUTION](https://specifications.openehr.org/releases/RM/latest/common.html#_contribution_class), the unit in which a
CDR accepts a set of changes: all of them or none. This page states what onEHR promises and which test shows it. All of
these tests read the result from EHRbase itself, not from what onEHR says about it.

## What happens when a form is finalized

1. **Plan.** onEHR compares every section with the version it was opened from. The result is a list: new, changed, unchanged
   or empty. Only new and changed sections are part of the save.
2. **Check.** Required fields, codes, template rules and scripts are checked for all sections. If one of them fails, or if a
   document was changed elsewhere in the meantime, nothing is sent.
3. **Send.** One `POST /ehr/{ehr_id}/contribution` with all versions. New documents carry the change type *creation* (249),
   changed ones *modification* (251) with the version they are based on.
4. **Read back.** onEHR reads the contribution from the CDR and assigns the version ids to the sections.

If the answer gets lost on the way, onEHR first asks the CDR whether the contribution arrived before it sends anything again.

## Evidence

| Promise | Test |
| --- | --- |
| Nine documents of six templates end up in exactly one contribution, no more and no fewer | [admission example](../../tests/integration/admission-package.test.js) |
| Each version points back to this contribution, with change type *creation* and lifecycle *complete* | admission example |
| The committer in the contribution is the person who signed in | admission example |
| A correction and a new entry share the second contribution; the changed document keeps its id and becomes version 2 with a reference to version 1 | admission example |
| Version 1 stays readable and unchanged, documents not touched keep their version | admission example |
| Opening a document without a change stores nothing, there is no empty contribution | admission example, [forms made of several sections](../../apps/api/tests/integration/composition-save-plan.test.js) |
| An outdated version is refused, nobody's change is overwritten | [saving documents](../../apps/api/tests/integration/ehrbase-clinical-save.test.js), forms made of several sections |
| A lost answer never leads to a second document, also with two requests at once or after a restart of the server | [forms with scripts and codes](../../apps/api/tests/integration/test-forms.test.js) |

The results of the last run against EHRbase 2.30.0 and 2.38.0 are in the [test results](results.md).

## Try it

The admission example uses the package from [examples/bundles/aufnahme](../../examples/bundles/aufnahme/README.md) and its
invented case:

```bash
npm ci
npm run build:packages
npm run build --workspace=api
npm run test:cdr -- --only admission
```

After saving in the running application, the section **Technische Details** below a form lists the contribution, its versions and
every attempt to save. It needs the administrator permission and the debug mode.

## Limits

- One contribution belongs to one patient. That is how openEHR defines it.
- A single section can be stored on its own. It then uses the composition endpoint, and EHRbase creates a contribution for
  this one document.
- If the connection offers no contributions, onEHR refuses to save the form. A form can be set to accept separate saves
  (`requireAtomicCommit: false`). onEHR then stores the documents one after the other, marks the save as not atomic and
  shows which ones were stored.
- The folder of a document (`DIRECTORY`) is updated after the contribution, not inside it.
