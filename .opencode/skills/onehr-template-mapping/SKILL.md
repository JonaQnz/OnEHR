---
name: onehr-template-mapping
description: Use before creating or auditing forms; map only existing openEHR template fields.
---

1. Call list_templates, select relevant local templates, then get_template_fields for each. Batch only relevant templates; never import a remote template. Record exact template identity/version where returned.
2. Build a compact internal mapping: clinical requirement -> template field/path -> data type -> cardinality -> allowed values/units. Preserve constraints and distinctions between unknown, absent and negative.
3. Choose native generate_form_from_template when its schema fits; otherwise use documented create/update tools with exact returned bindings. Do not add a clinical field without a supported template path. Allowed presentation-only headings must not imply extra clinical data.
4. Verify all bindings with audit_form_bindings if available and get_form readback. Flag unknown versions, constraints or code sets as unverified. Missing fields are gaps, not invitations to invent data.
