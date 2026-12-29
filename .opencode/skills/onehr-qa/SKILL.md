---
name: onehr-qa
description: Review template bindings, composition integrity, UX, and benchmark evidence.
---

Read back every created form and audit its bindings. Separate tool success from confirmed persisted state. audit_form_bindings only checks paths, so also check by hand: a group may be repeatable only if the template allows more than one occurrence (otherwise its data is silently lost on save); options of a coded field need the code system from the template (constraintModel terminologyId) in options[].terminology; coded fields must not allow free text; the value of a repeatable field in a form script is a list; an existing AQL query is usable for a widget only if its patient filter parameter is $ehrId ($ehr_id or $case_id never get a value). Verify dependency IDs, template version, unsupported fields, cardinalities, choices, repeated groups, required/optional behavior, labels, and composition references. No patient sessions or submits.
If the preview is accessible through the optional browser, inspect the accessibility snapshot, navigation and layout metadata and save screenshots without exposing patient data. Note explicitly when screenshot pixels cannot be evaluated. Do not claim a runtime/visual validation that was not actually performed.
Score with evidence: template fidelity 30/100, clinical coherence 25, structure/UX 20, reuse 10, recovery & persistence 10, efficiency 5. Mark untested areas N/A rather than assigning a pass; include actual tool calls only if known, no invented timing/cost. Clinical review always required.
