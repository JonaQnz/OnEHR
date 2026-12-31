// What a real EHRbase holds of an EHR, told apart: the clinical documents and
// the documents of the filled-in forms they belong to.
const { FORM_INSTANCE_TEMPLATE, readFormInstance } = require('openehr-engine');

const documents = (operator) => `FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr_id AND c/archetype_details/template_id/value ${operator} '${FORM_INSTANCE_TEMPLATE}'`;
const versionOf = (uid) => Number(uid.split('::').pop());

/** `query(q, query_parameters)` resolves to the rows. */
module.exports = function storedForms(query, ehrId) {
  const parameters = { ehr_id: ehrId };
  return {
    /** Version numbers of the clinical documents. */
    versions: async () => (await query(`SELECT c/uid/value ${documents('!=')}`, parameters)).map(([uid]) => versionOf(uid)).sort(),
    /** The filled-in forms by ID, each in its current version. */
    forms: async () => Object.fromEntries((await query(`SELECT c ${documents('=')}`, parameters)).map(([document]) => {
      const { versionUid, ...form } = readFormInstance(document);
      return [versionUid.split('::')[0], { version: versionOf(versionUid), versionUid, ...form }];
    })),
  };
};
