/**
 * The document that says which form was filled in and which clinical documents belong to it. It
 * holds no clinical data. With it, filled-in forms can be found again from EHRbase alone, see
 * docs/concepts/formularinstanzen.md.
 *
 * The three archetypes are drafts of our own (v0), not published openEHR ones. Their names leave
 * out onEHR on purpose, and their terms are English, so that other form systems can use them.
 *
 *   node packages/openehr-engine/templates/form-instance.js   writes the OPT next to this file
 *
 * Once documents exist, a changed template needs a new template id: EHRbase keeps the first one.
 */
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

const text = (at, id, label, required = true) => ({ at, id, label, type: 'text', required });

const model = {
  template: 'onehr_form_instance.v1',
  composition: 'openEHR-EHR-COMPOSITION.form_instance.v0',
  language: 'en',
  title: 'Form instance',
  description: 'Records which form was filled in for a patient and which documents belong to it. Contains no clinical data.',
  entries: [{
    key: 'instance', rm: 'ADMIN_ENTRY', archetype: 'openEHR-EHR-ADMIN_ENTRY.form_instance.v0', label: 'Form instance', tree: 'at0001', treeLabel: 'Data', min: 1,
    items: [
      text('at0002', 'form_id', 'Form ID'),
      text('at0003', 'form_version', 'Form version'),
      text('at0004', 'form_name', 'Form name'),
      text('at0005', 'checksum', 'Checksum'),
      text('at0006', 'created_with', 'Created with', false),
      { id: 'components', cluster: 'openEHR-EHR-CLUSTER.form_component_reference.v0', label: 'Form component', repeatable: true, items: [
        text('at0001', 'block_id', 'Block ID'),
        { at: 'at0002', id: 'sequence', label: 'Sequence number', type: 'count', required: true },
        text('at0003', 'component_form_id', 'Form ID'),
        text('at0004', 'component_form_version', 'Form version'),
        // Missing for a part that was left out.
        { at: 'at0005', id: 'document', label: 'Document', type: 'rm', rm: 'DV_EHR_URI' },
        { at: 'at0006', id: 'outcome', label: 'Outcome', type: 'coded', required: true,
          options: { at0010: 'Created', at0011: 'Changed', at0012: 'Unchanged', at0013: 'Only displayed', at0014: 'Left out' } },
      ] },
    ],
  }],
};

const file = join(__dirname, model.template + '.opt.xml');
module.exports = { model, file };
if (require.main === module) writeFileSync(file, require('../../../examples/bundles/quellen/templates').buildOpt(model));
