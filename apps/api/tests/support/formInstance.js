// The document of the filled-in form in a stubbed grouped save. What it says is
// tested in form-instance-save.test.js; here it only has to travel along.
const prisma = require('../../dist/db/prisma').default;
const formInstances = require('../../dist/services/formInstanceService');

const nextVersionUid = async (_context, { documentId, precedingVersionUid }) => (precedingVersionUid
  ? precedingVersionUid.replace(/\d+$/, (version) => Number(version) + 1) : `${documentId}::sys::1`);

/** `base` is the version the form has so far. */
function stubFormInstance(base) {
  const original = { prepare: formInstances.prepareFormInstance, update: prisma.compositionSession.update };
  const state = { written: [], versionUid: base };
  formInstances.prepareFormInstance = async (session, written) => {
    state.written.push(Object.fromEntries(written));
    if (!written.size) return undefined;
    return {
      data: { _type: 'COMPOSITION', name: { value: 'Form instance' } }, ...(state.versionUid ? { baseVersionUid: state.versionUid } : {}),
      versionUid: await nextVersionUid({}, { documentId: session.id, precedingVersionUid: state.versionUid }),
    };
  };
  prisma.compositionSession.update = async ({ data }) => { state.versionUid = data.instanceVersionUid; return {}; };
  return {
    ...original, state,
    restore: () => { formInstances.prepareFormInstance = original.prepare; prisma.compositionSession.update = original.update; },
  };
}

module.exports = { nextVersionUid, stubFormInstance };
