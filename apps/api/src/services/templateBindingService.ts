import { createHash } from 'node:crypto';
import { getCompositionDefinition, type CanonicalForm, type FormDefinitionV1, t } from 'core';
import { auditFormBindings, hasFixedNames, withNameCodes } from 'openehr-engine';
import { HttpError } from '../middleware/errorHandler';
import { PINNED_SECTIONS } from './formIdentity';
import { getRemoteTemplateExample, getRemoteWebTemplate } from './ehrbaseService';

export function clinicalTemplateVersion(template: { semVer?: unknown; templateId?: unknown }): string {
  const version = typeof template.semVer === 'string' ? template.semVer.trim() : '';
  const id = typeof template.templateId === 'string' ? template.templateId : '';
  return version || id.match(/\.v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/)?.[1] || '1.0.0';
}

// Ignore object key order, preserve the order of WebTemplate children and options.
function fingerprint(tree: unknown): string {
  const serialized = JSON.stringify(tree, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash('sha256').update(serialized).digest('hex');
}

export function checkedTree(form: CanonicalForm, template: Awaited<ReturnType<typeof getRemoteWebTemplate>>) {
  const source = form.sourceTemplates[0];
  if (!template?.tree || !source || form.sourceTemplates.length !== 1 || (template.templateId && template.templateId !== source.id)) {
    throw new HttpError(422, 'Expected one matching openEHR template', { code: 'TEMPLATE_INVALID' });
  }
  if (source.treeFingerprint && (source.treeFingerprint !== fingerprint(template.tree) || source.version !== clinicalTemplateVersion(template))) {
    throw new HttpError(409, t('Das openEHR-Template wurde geändert. Bitte die Formularversion prüfen und erneut freigeben.'), { code: 'TEMPLATE_DRIFT' });
  }
  return template.tree;
}

/** The checked tree for writing a canonical document. A few templates insist on
 * codes for names, which the WebTemplate does not show. Without the example
 * document such a name stays plain text, and the CDR refuses it itself. */
export async function documentTree(form: CanonicalForm, template: Awaited<ReturnType<typeof getRemoteWebTemplate>>) {
  const tree = checkedTree(form, template);
  if (!hasFixedNames(tree)) return tree;
  return withNameCodes(tree, await getRemoteTemplateExample(form.sourceTemplates[0].id).catch(() => undefined));
}

function hasBinding(node: CanonicalForm['layout']): boolean {
  return Boolean(node.binding || node.children?.some(hasBinding));
}

export async function pinPublishedDefinition(form: FormDefinitionV1): Promise<void> {
  if (getCompositionDefinition(form.extensions)) {
    form.extensions[PINNED_SECTIONS] = true;
    return;
  }
  const [source] = form.sourceTemplates;
  if (!source && !Object.keys(form.bindings).length && !hasBinding(form.layout)) return; // unbound UI forms
  if (form.sourceTemplates.length !== 1 || !source?.id) throw new HttpError(422, 'Expected a single openEHR template');
  const template = await getRemoteWebTemplate(source.id);
  // A new release may intentionally replace an older fingerprint.
  const tree = checkedTree({ ...form, sourceTemplates: [{ ...source, treeFingerprint: undefined }] }, template);
  const version = clinicalTemplateVersion(template);
  const issues = auditFormBindings(form, tree).filter(item => item.issue !== 'missing-quantity-constraint');
  if (source.version !== version || issues.length) {
    throw new HttpError(422, source.version !== version ? 'Template version changed' : 'Invalid openEHR bindings', {
      code: 'FORM_BINDINGS_INVALID',
      messages: issues.map(item => ({ severity: 'error', path: item.fieldId, code: item.issue, message: item.detail })),
    });
  }
  form.sourceTemplates = [{ ...source, treeFingerprint: fingerprint(tree) }];
}
