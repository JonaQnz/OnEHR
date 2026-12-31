import { t } from 'plugin-api';
import type { TerminologyImport } from 'core';
import { FhirClient } from './fhirClient';
import { ManageError, slugify } from './manage';
import { extractOperationOutcomeMessage, findStored } from './terminologyProvider';

// ICD-10-GM has about 16,000 codes; HAPI indexes them within the request.
const UPLOAD_TIMEOUT = 180_000;

/**
 * Stores one version of an external terminology as a complete CodeSystem plus
 * the ValueSet of all its codes. Unlike a self-authored terminology
 * (`manage.ts`) it carries no tag, so it is not offered for editing.
 */
export async function importTerminology(client: FhirClient, input: TerminologyImport): Promise<{ conceptCount: number }> {
  const { namespace, bindingId, label, version, concepts, copyright } = input;
  const type = bindingId ? 'ValueSet' : 'CodeSystem';
  if (await findStored(client, type, bindingId || namespace, version)) throw new ManageError(t('{label} {version} ist bereits vorhanden.', { label, version }), 'already-exists');
  const id = `${slugify(namespace.replace(/^\w+:\/*/, ''))}-${slugify(version)}`.slice(-64).replace(/^-+/, '');
  const common = { id, version, name: slugify(label).replace(/-/g, '_'), title: `${label} ${version}`, status: 'active', ...(copyright ? { copyright } : {}) };
  const store = async (resource: Record<string, unknown> & { resourceType: string }) => {
    const { status, body } = await client.put(`/${resource.resourceType}/${id}`, resource, undefined, UPLOAD_TIMEOUT);
    if (status >= 400) throw new ManageError(t('Der Terminologieserver hat {label} abgelehnt: {extractOperationOutcomeMessage}', { label, extractOperationOutcomeMessage: extractOperationOutcomeMessage(body) || `Status ${status}` }), 'import-failed');
  };
  await store({
    resourceType: 'CodeSystem', ...common, url: namespace, content: 'complete', count: concepts.length,
    concept: concepts.map(({ code, display, active }) => ({ code, display: display || code, ...(active === false ? { property: [{ code: 'inactive', valueBoolean: true }] } : {}) })),
  });
  // Last, because fields and the check above look for it: a failed upload can be repeated.
  if (bindingId) await store({ resourceType: 'ValueSet', ...common, url: bindingId, compose: { include: [{ system: namespace, version }] } });
  return { conceptCount: concepts.length };
}
