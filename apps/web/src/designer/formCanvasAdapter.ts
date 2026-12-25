import { canonicalToFormBuilder, formBuilderToCanonical, getElementText } from '../adapters/formBuilderAdapter';

/**
 * Pure helpers connecting a canonical form definition with the
 * react-form-builder2 canvas item list. Deliberately free of any
 * react-form-builder2 import so this stays testable without the canvas
 * library and its Redux ElementStore.
 */

/**
 * The canvas layout stored alongside an applied template, sanitized the same
 * way FormBuilder's preview does: parse a JSON string, ignore anything that
 * is not an array and migrate legacy plugin fields to CustomElement.
 */
export function readCanvasLayout(canonical: any): any[] {
  let layoutData = canonical?.layout || [];
  if (typeof layoutData === 'string') {
    try {
      layoutData = JSON.parse(layoutData);
    } catch (e) {
      layoutData = [];
    }
  }
  if (!Array.isArray(layoutData)) {
    layoutData = [];
  }
  return layoutData.map((item: any) => {
    if (item.element === 'IframeField') {
      return { ...item, element: 'CustomElement', type: 'custom', custom: true };
    }
    return item;
  });
}

/**
 * Normalize canvas items in place before a save: keep the "Type: Name"
 * prefix in item.text and only one trailing null dropzone on a FieldSet.
 * Returns whether anything actually changed.
 */
export function normalizeCanvasItems(items: any[]): boolean {
  let changed = false;
  items.forEach((item: any) => {
    // 1. Maintain the "Type: Name" prefix format in item.text (shown on canvas badges)
    // while keeping item.label clean (used for Cambio export & locales)
    const cleanLabelVal = item.label || item.text || '';
    const targetText = getElementText(item.element, cleanLabelVal);
    if (item.text !== targetText) {
      item.text = targetText;
      changed = true;
    }

    // 2. Clean up FieldSet childItems to ensure only one trailing null (dropzone) is present
    if (item.element === 'FieldSet' && Array.isArray(item.childItems)) {
      const activeChildren = item.childItems.filter((x: any) => x !== null && x !== undefined);
      const targetChildItems = [...activeChildren, null];
      const isDifferent = item.childItems.length !== targetChildItems.length ||
                          item.childItems.some((x: any, idx: number) => x !== targetChildItems[idx]);
      if (isDifferent) {
        item.childItems = targetChildItems;
        changed = true;
      }
    }
  });
  return changed;
}

export function canvasToCanonical(items: any[], baseCanonical: any): any {
  return formBuilderToCanonical(items, baseCanonical);
}

export function canonicalToCanvas(canonical: any): any[] {
  return canonicalToFormBuilder(canonical);
}

/**
 * Normalize an apply-template response ({ form } or a bare form) into the
 * canonical form plus its canvas items.
 */
export function adoptAppliedTemplate(value: any): { form: any; items: any[] } {
  const form = value?.form ?? value;
  return { form, items: canonicalToCanvas(form.canonical_json) };
}

// A package may use a different local alias than the WebTemplate parser.
// Only rebind fields from the exact template requested for this palette.
export function paletteFields<T extends { templateId?: string; templateAlias?: string }>(
  fields: T[], source: { id: string; alias?: string },
): T[] {
  return fields.map(field => source.alias && (!field.templateId || field.templateId === source.id)
    ? { ...field, templateAlias: source.alias } : field);
}

// Template bindings survive renaming. Legacy unbound fields require an exact name.
export function createFieldMatcher(items: any[]) {
  const paths = new Set<string>();
  const names = new Set<string>();
  for (const item of items) {
    const binding = item.custom_metadata?.binding;
    if (binding?.path) paths.add(JSON.stringify([binding.templateAlias, binding.path]));
    else if (item.field_name) names.add(item.field_name);
  }
  return (field: any) => (!!field.openehrPath && paths.has(JSON.stringify([field.templateAlias, field.openehrPath])))
    || names.has(field.fieldName) || names.has(field.technicalName);
}

/** One folder per place in the template. Templates imported before the place
 * was recorded tell their folders apart by name. */
export function templateGroupKey(field: any) {
  return JSON.stringify([field.templateAlias, field.parentPath ?? field.parentTechnicalName, field.parentName || 'Other']);
}
