/** Which text fields of a form the drawing can write to. */
import { collectRuntimeFields, isBlockingIssue, isMultilineText, isRuntimeFieldVisible, validateRuntimeValues, type CanonicalForm, type FormElementLayout, type RuntimeValues } from 'core';
import { isFinding, readText } from './text';

type Form = Pick<CanonicalForm, 'layout' | 'locales'>;
export interface Target {
  id: string;
  label: string;
  /** A field of one line. */
  single: boolean;
  text: string;
}

export const WORDS = 'Körperschema, Körperregion, Lokalisation, Schmerz, Wund, Hautbefund';
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Where a field stands and what it is drawn as. */
function places(form: Form): Map<string, { section: string; drawnAs?: string; multiline: boolean }> {
  const found = new Map<string, { section: string; drawnAs?: string; multiline: boolean }>();
  const walk = (node: FormElementLayout, section: string) => {
    const name = node.name || node.id || '';
    const own = node.type === 'container' ? node.label || form.locales?.de?.[`[name='${name}']`]?.label || form.locales?.en?.[`[name='${name}']`]?.label : undefined;
    if (node.id || node.name) found.set((node.id || node.name)!, { section, drawnAs: node.uiElement, multiline: isMultilineText(node) });
    node.children?.forEach((child) => walk(child, own || section));
  };
  if (form.layout) walk(form.layout, '');
  return found;
}

/** Visible fields for free text. In a finished form (`all`) also those nobody may change any more. */
export function targets(form: Form, values: RuntimeValues, all = false): Target[] {
  if (!form.layout) return [];
  const at = places(form);
  // Search fields and the like hold a chosen entry, not free text.
  return collectRuntimeFields(form)
    .filter((field) => [undefined, 'TextInput', 'TextArea'].includes(at.get(field.id)?.drawnAs))
    .filter((field) => ['input-text', 'input-textarea'].includes(field.type) && !field.options.length && !field.alwaysHidden && !field.repeatable && !field.repeatableGroupId && !field.codeMappings?.enabled)
    .filter((field) => (all || !field.readOnly) && isRuntimeFieldVisible(field, values))
    .map((field) => ({
      id: field.id, label: [at.get(field.id)?.section, field.label].filter(Boolean).join(' / '),
      // Fields of one line lose line breaks.
      single: !at.get(field.id)?.multiline,
      text: typeof values[field.id] === 'string' ? values[field.id] as string : '',
    }));
}

/** The field to start with: the one that already holds findings, else the one whose name fits. Never a guess. */
export function preferred(fields: readonly Target[], words: string): string | undefined {
  const wanted = words.split(',').map((word) => plain(word.trim())).filter(Boolean);
  return (fields.find((field) => readText(field.text, field.single).some(isFinding))
    || wanted.map((word) => fields.find((field) => plain(field.label).includes(word))).find(Boolean))?.id;
}

/** What the form itself says against a text, e.g. a rule for this field. */
export function objection(form: Form, values: RuntimeValues, fieldId: string, text: string): string | undefined {
  return validateRuntimeValues(form, { ...values, [fieldId]: text }, { mode: 'draft' }).issues.find((issue) => issue.path === fieldId && isBlockingIssue(issue))?.message;
}
