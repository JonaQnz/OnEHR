/**
 * Checks the codes attached to a form's values against their terminology
 * before a document is saved. The field does the same while typing, but a
 * reopened draft, a patient link or a direct API call never gets there.
 */
import { collectRuntimeFields, isRuntimeFieldVisible, terminologyCodeIssue } from 'core';
import type { CanonicalForm, CodeMappingTerminologyOption, RuntimeValidationIssue, RuntimeValues, TerminologyValidationOutcome } from 'core';
import { terminologyProviderRegistry } from './terminologyProviderRegistry';

interface AttachedCode { option: CodeMappingTerminologyOption; code: string; path: string; label: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const sameCode = ({ option, code }: AttachedCode) => `${option.id}\n${code}`;

function attachedCodes(form: Pick<CanonicalForm, 'layout' | 'locales'>, values: RuntimeValues): AttachedCode[] {
  const fields = new Map(collectRuntimeFields(form).filter((field) => field.codeMappings?.enabled).map((field) => [field.id, field]));
  const found: AttachedCode[] = [];
  if (!fields.size) return found;
  // Rows of a group hold their fields, and further groups, under their ids.
  const visit = (scope: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(scope)) {
      const field = fields.get(key);
      const list = Array.isArray(value);
      (list ? value : [value]).forEach((entry: unknown, index: number) => {
        if (!isRecord(entry)) return;
        const path = `${prefix}${key}${list ? `[${index}]` : ''}`;
        if (!field) { if (list) visit(entry, `${path}.`); return; }
        if (!isRuntimeFieldVisible(field, values) || !Array.isArray(entry.mappings)) return;
        entry.mappings.forEach((mapping: unknown, mappingIndex: number) => {
          const code = isRecord(mapping) && typeof mapping.code === 'string' ? mapping.code.trim() : '';
          const option = isRecord(mapping) ? field.codeMappings!.terminologies.find((item) => item.id === mapping.terminologyId) : undefined;
          if (code && option?.providerId && option.validationPolicy !== 'none') found.push({ option, code, path: `${path}[${mappingIndex}]`, label: field.label });
        });
      });
    }
  };
  visit(values, '');
  return found;
}

/** `known`: values of the document being edited. Its codes were right when it
 * was written and must not stop a later correction, whatever the catalogue says today. */
export async function checkCodes(form: Pick<CanonicalForm, 'layout' | 'locales'>, values: RuntimeValues, known?: RuntimeValues): Promise<RuntimeValidationIssue[]> {
  const already = new Set(known ? attachedCodes(form, known).map(sameCode) : []);
  const outcomes = new Map<string, Promise<TerminologyValidationOutcome>>();
  const issues = await Promise.all(attachedCodes(form, values).filter((entry) => !already.has(sameCode(entry))).map(async (entry) => {
    const { option, code, path, label } = entry;
    const key = sameCode(entry);
    if (!outcomes.has(key)) {
      const provider = terminologyProviderRegistry.get(option.providerId!);
      outcomes.set(key, provider?.capabilities.includes('validate')
        ? provider.validate({ namespace: option.namespace, namespaceVersion: option.namespaceVersion, bindingId: option.bindingId, bindingVersion: option.bindingVersion, code })
          .catch((): TerminologyValidationOutcome => ({ status: 'unreachable' }))
        : Promise.resolve({ status: 'unreachable' }));
    }
    const issue = terminologyCodeIssue(await outcomes.get(key)!, option.validationPolicy);
    return issue && { path, code: 'mapping-invalid' as const, message: `${label}, „${code}“: ${issue.message}`, severity: issue.severity, source: 'server' as const };
  }));
  return issues.filter((issue) => issue !== undefined);
}
