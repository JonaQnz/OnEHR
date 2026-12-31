import { CanonicalForm, FormElementLayout, formLanguage, isMultilineText, OpenEhrBinding, t, yesNoOptions } from 'core';
import { parseOpenEhrAqlPath } from 'openehr-engine';

export function numericWidgetType(rmType: string | undefined): 'input-number' | 'input-quantity' | 'input-proportion' {
  if (rmType === 'DV_QUANTITY') return 'input-quantity';
  if (rmType === 'DV_PROPORTION') return 'input-proportion';
  return 'input-number';
}

/** The canvas draws these as a text input, for want of elements of their own. */
export function textWidgetType(rmType: string | undefined): 'input-text' | 'input-interval' | 'input-duration' | 'input-identifier' {
  // Intervals of anything else cannot be entered yet, see FormElementLayout.intervalValueType.
  if (rmType === 'DV_INTERVAL<DV_QUANTITY>') return 'input-interval';
  if (rmType === 'DV_DURATION') return 'input-duration';
  if (rmType === 'DV_IDENTIFIER') return 'input-identifier';
  return 'input-text';
}

export function getElementText(element: string, label: string): string {
  if (!label) return element;
  // If the label already starts with Type: prefix, return it as is
  if (/^(Group|Text|Number|Select|Date|Checkbox|Radio|Textarea|Paragraph|Header|Layout|Divider|Button):\s*(.*)$/.test(label)) {
    return label;
  }
  if (element === 'FieldSet') return `Group: ${label}`;
  if (element === 'TextInput') return `Text: ${label}`;
  if (element === 'NumberInput') return `Number: ${label}`;
  if (element === 'Dropdown') return `Select: ${label}`;
  if (element === 'DatePicker') return `Date: ${label}`;
  if (element === 'Checkboxes') return `Checkbox: ${label}`;
  if (element === 'RadioButtons') return `Radio: ${label}`;
  if (element === 'TextArea') return `Textarea: ${label}`;
  if (element === 'Paragraph') return `Paragraph: ${label}`;
  if (element === 'Header') return `Header: ${label}`;
  if (element === 'LineBreak') return `Divider Line`;
  if (element === 'Button') return `Button: ${label}`;
  if (element === 'TwoColumnRow') return `Layout: 2 Columns`;
  if (element === 'ThreeColumnRow') return `Layout: 3 Columns`;
  if (element === 'MultiColumnRow') return `Layout: Multi Columns`;
  return `${element}: ${label}`;
}

export function cleanLabel(text: string): string {
  if (!text) return '';
  const match = text.match(/^(Group|Text|Number|Select|Date|Checkbox|Radio|Textarea|Paragraph|Header|Layout|Divider|Button):\s*(.*)$/);
  return match ? match[2] : text;
}

/**
 * Older saved forms stored plugin fields with their plugin key as `element`
 * (for example `IframeField`). react-form-builder2 only renders plugin fields
 * through `CustomElement` and resolves the component from `key`. Normalize at
 * the UI boundary so opening an old form also migrates it on its next save.
 */
export function hydrateCustomBuilderElements(
  items: any[],
  customFields: ReadonlyArray<{ key: string; component: unknown }>,
): any[] {
  if (!Array.isArray(items)) return items;
  const fieldsByKey = new Map(customFields.map((field) => [field.key, field]));
  const builtInElements = new Set([
    'TextInput', 'NumberInput', 'TextArea', 'Dropdown', 'Checkboxes',
    'RadioButtons', 'DatePicker', 'Signature', 'Paragraph', 'Header',
    'Label', 'LineBreak', 'HyperLink', 'Button', 'Rating', 'Tags', 'Range',
    'Camera', 'FileUpload', 'FieldSet', 'TwoColumnRow', 'ThreeColumnRow',
    'MultiColumnRow', 'CustomElement',
  ]);

  return items.map((item) => {
    const registeredKey = [item?.key, item?.element, item?.custom_metadata?.type]
      .find((candidate) => typeof candidate === 'string' && fieldsByKey.has(candidate));
    const legacyCustomKey = typeof item?.element === 'string' && !builtInElements.has(item.element)
      ? item.element
      : undefined;
    const key = registeredKey || legacyCustomKey;
    if (!key) return item;
    const field = fieldsByKey.get(key);

    return {
      ...item,
      element: 'CustomElement',
      key,
      ...(field ? { component: field.component } : {}),
      type: 'custom',
      custom: true,
      forwardRef: item.forwardRef ?? true,
      custom_metadata: {
        ...(item.custom_metadata || {}),
        type: key,
      },
    };
  });
}

/** A number as a form stores it. The inputs of the builder hand over text, and
 * '' once they are cleared. */
function numberOf(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

/** A form knows two limits at each end: the scale of a slider (`min_value`) and
 * the rule for the answer (`validation.min`). The builder shows one. Both are
 * saved as they were loaded until an author types another one, which is then
 * the scale and the rule. */
function limitOf(item: any, end: 'min' | 'max'): { scale?: number; rule?: number } {
  const shown = numberOf(item[`${end}_value`]);
  const node: FormElementLayout | undefined = item.custom_metadata?.loaded?.node;
  const scale = node?.[`${end}_value`];
  const rule = node?.validation?.[end];
  return numberOf(scale ?? rule) === shown ? { scale, rule } : { scale: shown, rule: shown };
}

/** A field or group as the form had it when it was opened, and what a save
 * would have written for it right then, once that is known. */
interface Loaded {
  node: FormElementLayout;
  saved?: FormElementLayout;
  /** Its label in `locales.en`. */
  translation?: { label: string };
}

const isNumberElement = (element: string) => ['NumberInput', 'Range', 'Rating'].includes(element);

/** Notes on a canvas item what it was made from. */
function rememberLoaded(item: any, node: FormElementLayout, translation?: { label: string }): void {
  const own = { ...node };
  delete own.children;
  const loaded: Loaded = { node: own, ...(translation ? { translation } : {}) };
  item.custom_metadata.loaded = loaded;
  const form = { layout: { type: 'form' }, bindings: {}, locales: {} } as CanonicalForm;
  loaded.saved = formBuilderToCanonical([{ ...item, parentId: undefined }], form).layout.children![0].children![0];
  // The kind of number follows from the template, whatever the form said.
  if (isNumberElement(item.element) && node.type !== 'input-range') own.type = loaded.saved.type;
}

/** The builder knows less about a field than the form says, and it says some of
 * it in its own way. So a save does not replace what was loaded: it changes what
 * would come out differently now than right after opening. */
function onlyChanges(now: FormElementLayout, loaded?: Loaded): FormElementLayout {
  if (!loaded?.saved) return now;
  const { node, saved } = loaded;
  const differs = (key: string) => JSON.stringify((now as any)[key]) !== JSON.stringify((saved as any)[key]);
  // These make sense only together: a yes or no question has no options, the
  // same question as a list needs them.
  const kind = ['type', 'uiElement', 'options'];
  const newKind = kind.some(differs);
  const result: any = { ...node };
  for (const key of new Set([...Object.keys(saved), ...Object.keys(now)])) {
    if (!(kind.includes(key) ? newKind : differs(key))) continue;
    if ((now as any)[key] === undefined) delete result[key];
    else result[key] = (now as any)[key];
  }
  // Every field gets an id and all there is to know about its place.
  return { ...result, id: now.id, ...(now.binding ? { binding: now.binding } : {}), ...(now.children ? { children: now.children } : {}) };
}

export function canonicalToFormBuilder(form: CanonicalForm): any[] {
  const items: any[] = [];
  let generatedIdSequence = 0;
  const generatedId = (kind: string, parentId?: string, colIdx?: number) => {
    generatedIdSequence++;
    const randomSuffix = Math.random().toString(36).substr(2, 4);
    if (parentId && colIdx !== undefined) {
      return `${parentId}_col${colIdx}_${kind}_${generatedIdSequence}_${randomSuffix}`;
    }
    return `${kind}_gen_${generatedIdSequence}_${randomSuffix}`;
  };

  // Helper to map a layoutNode back to a Form Builder element
  function mapLayoutNodeToItem(node: FormElementLayout, parentId?: string, colIdx?: number): any {
    const fieldName = node.name || node.id || 'field';
    const translation = form.locales?.en?.[`[name='${fieldName}']`];
    // As the finished form reads it, see resolveLabel in core's form-runtime.
    const label = node.label || translation?.label || fieldName;
    // node.binding is the single source of truth going forward (see
    // packages/core/canonical's OpenEhrBinding doc comment) - the legacy
    // top-level bindings map is only a fallback for a node that predates
    // this consolidation and hasn't been through migrateCanonicalFormToV1's
    // backfill yet.
    const rawBinding = node.binding || form.bindings?.[fieldName]?.openehr;
    // A form saved before the parser started extracting
    // archetypeNodeId/archetypeId/rmVersion has a binding with a real path
    // but none of those - derive them on the fly so the Developer Inspector
    // (and anything else reading this) is useful immediately on an
    // existing form too, not only on one freshly re-imported.
    const binding = rawBinding && rawBinding.path && !rawBinding.archetypeNodeId
      ? { ...rawBinding, ...parseOpenEhrAqlPath(rawBinding.path) }
      : rawBinding;

    let element = node.uiElement;
    if (!element) {
      if (node.type === 'button') {
        element = 'HyperLink';
      } else if (node.type === 'input-quantity' || node.type === 'input-proportion' || node.type === 'input-number') {
        element = 'NumberInput';
      } else if (node.type === 'input-range') {
        element = 'Range';
      } else if (node.type === 'input-date' || node.type === 'input-date-time' || node.type === 'input-time') {
        element = 'DatePicker';
      } else if (node.type === 'input-select' || node.type === 'input-boolean' || node.type === 'input-ordinal') {
        element = 'Dropdown';
      } else {
        element = isMultilineText(node) ? 'TextArea' : 'TextInput';
      }
    }
    // The OPT constraint engine's CodedWithOther/Autocomplete runtime
    // widgets (FormRuntime.tsx) have no native palette entry in
    // react-form-builder2 (the vendored canvas library, packages/
    // react-form-builder2) - it only knows a fixed built-in element
    // vocabulary. Preview these as a plain Dropdown in the design canvas
    // (functionally close - still options-driven, still needsOptions
    // below), but keep the TRUE uiElement in custom_metadata so a save
    // from the canvas doesn't clobber it back to literally 'Dropdown' -
    // formBuilderToCanonical (below) reads custom_metadata.uiElement back
    // out in preference to item.element for exactly this reason. The
    // deployed clinical form always renders from uiElement, never from
    // this canvas-only `element` string.
    const realUiElement = element;
    if (element === 'CodedWithOther' || element === 'Autocomplete') element = 'Dropdown';

    const needsOptions = ['Dropdown', 'Checkboxes', 'RadioButtons', 'Tags'].includes(element);

    const item: any = {
      id: node.id || fieldName,
      element: element,
      text: getElementText(element, label),
      label: label,
      field_name: fieldName,
      canHaveAnswer: node.type !== 'button',
      canReadOnly: true,
      canHavePageBreakBefore: true,
      canHaveAlternateForm: true,
      canHaveDisplayHorizontal: true,
      canHaveOptionCorrect: false,
      canHaveOptionValue: true,
      canPopulateFromApi: needsOptions,
      placeholder: node.placeholder || '',
      description: node.description || node.helpText || '',
      required: node.required ?? false,
      readOnly: node.readOnly || false,
      // Round-trips through the builder's own "Hidden by default" checkbox
      // (react-form-builder2 reads/writes `element.hidden` directly - see
      // form-elements-edit.jsx). Distinct from alwaysHidden's canonical name
      // only because that's what the vendored library already calls it.
      hidden: node.alwaysHidden === true,
      custom_metadata: {
        type: node.type,
        binding: binding,
        unitOptions: (node.unitOptions && node.unitOptions.length > 0)
          ? node.unitOptions
          : ((node as any).unitoptions && (node as any).unitoptions.length > 0)
            ? (node as any).unitoptions
            : undefined,
        ...(node.proportionType && { proportionType: node.proportionType }),
        ...(node.numberRange ? { numberRange: node.numberRange } : {}),
        repeatMin: node.repeatMin,
        repeatMax: node.repeatMax,
        repeatable: node.repeatable || false,
        ...(node.codeMappings ? { codeMappings: node.codeMappings } : {}),
        ...(node.allowFreeText ? { allowFreeText: true } : {}),
        ...(node.requiredWithin ? { requiredWithin: node.requiredWithin } : {}),
        ...(node.translations ? { translations: node.translations } : {}),
        ...(node.validation?.translations ? { validationTranslations: node.validation.translations } : {}),
        // Only set when it differs from the canvas-visible `element` above
        // (i.e. exactly the CodedWithOther/Autocomplete case) - see the
        // comment where `realUiElement` is computed.
        ...(realUiElement !== element ? { uiElement: realUiElement } : {}),
      }
    };

    if (parentId !== undefined) {
      item.parentId = parentId;
    }
    if (colIdx !== undefined) {
      item.col = colIdx;
    }

    if (node.options) {
      item.options = node.options.map((opt: any, index: number) => ({
        ...opt,
        key: opt.key || `${node.id || fieldName}_option_${index}`
      }));
    } else if (node.type === 'input-boolean') {
      // The canvas has no single checkbox. It shows the two answers there are,
      // which is also what a list or radio buttons would offer.
      item.options = yesNoOptions(formLanguage(form))
        .map((option) => ({ ...option, key: `${node.id || fieldName}_option_${option.value}` }));
    } else if (needsOptions) {
      // Dropdown/Checkboxes/RadioButtons/Tags all iterate element.options
      // unconditionally in react-form-builder2's own renderers - leaving it
      // undefined (e.g. an input-boolean or input-ordinal field whose
      // parsed WebTemplate never produced an options list) crashes the
      // canvas outright instead of just rendering an empty choice list.
      item.options = [];
    }

    const dateType = ['input-date', 'input-date-time', 'input-time'].includes(node.type) ? node.type
      : ({ DV_DATE_TIME: 'input-date-time', DV_TIME: 'input-time' } as Record<string, string>)[binding?.rmType ?? ''];
    item.showTimeSelect = node.showTimeSelect ?? (dateType === 'input-date-time' || dateType === 'input-time');
    item.showTimeSelectOnly = node.showTimeSelectOnly ?? dateType === 'input-time';

    if (element === 'DatePicker') {
      item.dateFormat = node.dateFormat || 'dd.MM.yyyy';
      item.timeFormat = node.timeFormat || 'HH:mm';
    }

    // Only what the form says. Whatever stands in here for a missing value ends
    // up in the form with the next save: 0 to 100 once became the rule for every
    // blood pressure. A slider without limits finds its scale by itself.
    item.step = node.step;
    item.min_value = node.min_value ?? node.validation?.min;
    item.max_value = node.max_value ?? node.validation?.max;
    item.default_value = node.default_value;
    item.defaultValue = node.defaultValue;

    // formBuilderToCanonical (below) already reads item.regex/regexSeverity/
    // regexMessage back out into node.validation - without this reverse
    // assignment, a regex rule saved once would vanish from the Designer's
    // own Field Config panel the next time the form is opened (item.regex
    // would come back undefined even though node.validation.regex is set).
    if (node.validation?.regex) {
      item.regex = node.validation.regex;
      item.regexSeverity = node.validation.regexSeverity || 'error';
      item.regexMessage = node.validation.regexMessage || '';
    }

    if (node.props) {
      item.props = node.props;
      if (node.props.hideDefaultProperties) {
        item.hideDefaultProperties = true;
      }
    }

    if (element === 'CustomElement') {
      item.custom = true;
      item.key = node.type;
    }

    rememberLoaded(item, node, translation);
    return item;
  }

  // Recursive traversal of layout tree
  function traverseLayout(node: FormElementLayout, parentId?: string, colIdx?: number): string | undefined {
    if (!node) return undefined;

    if (node.type === 'form') {
      if (node.children) {
        node.children.forEach(child => {
          if (child.type === 'container' && !child.id && !child.label && !child.repeatable && child.children) {
            child.children.forEach(subChild => traverseLayout(subChild, parentId, undefined));
          } else {
            traverseLayout(child, parentId, undefined);
          }
        });
      }
      return undefined;
    }

    if (node.type === 'container') {
      const containerId = node.id || generatedId('container', parentId, colIdx);
      const containerItem: any = {
        id: containerId,
        element: 'FieldSet',
        text: getElementText('FieldSet', node.label || t('Gruppe')),
        label: node.label || t('Gruppe'),
        isContainer: true,
        field_name: node.id || 'group_container',
        custom_metadata: {
          technicalName: node.id || 'group_container',
          repeatMin: node.repeatMin,
          repeatMax: node.repeatMax,
          repeatable: node.repeatable || false,
          ...(node.requiredWithin ? { requiredWithin: node.requiredWithin } : {}),
          ...(node.translations ? { translations: node.translations } : {}),
          collapsible: (node as any).collapsible,
          initiallyCollapsed: (node as any).initiallyCollapsed,
          displayMode: node.displayMode
        }
      };
      if (parentId) {
        containerItem.parentId = parentId;
      }
      if (colIdx !== undefined) {
        containerItem.col = colIdx;
      }
      rememberLoaded(containerItem, node, form.locales?.en?.[`[name='${containerItem.field_name}']`]);
      items.push(containerItem);

      if (node.children) {
        node.children.forEach((child, index) => traverseLayout(child, containerId, index));
      }
      return containerId;
    }

    if (node.type === 'row') {
      const isContainerRow = node.uiElement === 'TwoColumnRow' || 
                             node.uiElement === 'ThreeColumnRow' || 
                             node.uiElement === 'MultiColumnRow' ||
                             (node.children && node.children.length > 1);

      if (isContainerRow) {
        const rowId = node.id || generatedId('row', parentId, colIdx);
        const colCount = node.children ? node.children.length : 2;
        const rowElement = node.uiElement || (colCount === 2 ? 'TwoColumnRow' : (colCount === 3 ? 'ThreeColumnRow' : 'MultiColumnRow'));

        const colSpans: any[] = [];
        if (node.children) {
          node.children.forEach((colNode) => {
            if (colNode.type === 'column') {
              colSpans.push({
                spanlarge: colNode.spanLarge,
                spanmedium: colNode.spanMedium,
                spansmall: colNode.spanSmall
              });
            }
          });
        }

        const rowItem: any = {
          id: rowId,
          element: rowElement,
          text: getElementText(rowElement, node.label || ''),
          childItems: Array(colCount).fill(null),
          isContainer: true,
          custom_metadata: {
            gap: (node as any).gap,
            colSpans: colSpans.length > 0 ? colSpans : undefined
          }
        };
        if (parentId) {
          rowItem.parentId = parentId;
        }
        if (colIdx !== undefined) {
          rowItem.col = colIdx;
        }

        if (node.children) {
          node.children.forEach((colNode, c) => {
            if (colNode.children) {
              colNode.children.forEach(child => {
                const childId = traverseLayout(child, rowId, c);
                if (childId) {
                  rowItem.childItems[c] = childId;
                }
              });
            }
          });
        }

        items.push(rowItem);
        return rowId;
      } else {
        if (node.children) {
          node.children.forEach(child => traverseLayout(child, parentId, colIdx));
        }
        return undefined;
      }
    }

    if (node.type === 'column') {
      if (node.children) {
        node.children.forEach(child => traverseLayout(child, parentId, colIdx));
      }
      return undefined;
    }

    // Static text elements
    if (node.type === 'header' || node.type === 'paragraph' || node.type === 'line-break') {
      const element = node.type === 'header' ? 'Header' :
                      node.type === 'paragraph' ? 'Paragraph' : 'LineBreak';
      const staticId = node.id || generatedId('static', parentId, colIdx);
      const staticItem: any = {
        id: staticId,
        element: element,
        text: getElementText(element, node.content || ''),
        content: node.content || '',
        static: true,
        ...(node.translations ? { custom_metadata: { translations: node.translations } } : {})
      };
      if (parentId) {
        staticItem.parentId = parentId;
      }
      if (colIdx !== undefined) {
        staticItem.col = colIdx;
      }
      items.push(staticItem);
      return staticId;
    }

    // Standard leaf input element
    const leafId = node.id || node.name || generatedId('field', parentId, colIdx);
    const leafItem = mapLayoutNodeToItem({ ...node, id: leafId }, parentId, colIdx);
    items.push(leafItem);
    return leafId;
  }

  traverseLayout(form.layout);

  const byId = new Map(items.map(item => [item.id, item]));
  const hasCyclicParent = (item: any) => {
    const seen = new Set<string>([item.id]);
    let parentId = item.parentId;
    while (parentId) {
      if (seen.has(parentId)) return true;
      seen.add(parentId);
      parentId = byId.get(parentId)?.parentId;
    }
    return false;
  };

  items.forEach(item => {
    if (item.parentId && (!byId.has(item.parentId) || hasCyclicParent(item))) {
      delete item.parentId;
      delete item.col;
    }
  });

  items.filter(item => item.element === 'FieldSet').forEach(container => {
    const childrenIds = items
      .filter(child => child.parentId === container.id)
      .sort((a, b) => (a.col ?? 0) - (b.col ?? 0))
      .map(child => child.id);
    container.childItems = [...childrenIds, null];
  });

  return items;
}


export function orderedGroupChildren(items: any[], group: any): any[] {
  const positions = new Map<string, number>();
  group.childItems?.forEach((id: string, index: number) => { if (id) positions.set(id, index); });
  return items.filter(child => child.parentId === group.id)
    .sort((a, b) => (positions.get(a.id) ?? a.col ?? Infinity) - (positions.get(b.id) ?? b.col ?? Infinity));
}

export function formBuilderToCanonical(items: any[], originalForm: CanonicalForm): CanonicalForm {
  // Map an item (flat React Form Builder element) to a layout element.
  function mapLeafItemToLayoutNode(item: any): FormElementLayout {
    const meta = item.custom_metadata || {};
    const fieldName = item.field_name || `field_${item.id}`;
    const rawBinding = meta.binding || {};
    // Real single source going forward: parseOpenEhrAqlPath (the one place
    // that scrapes archetypeNodeId/archetypeId/rmVersion out of a raw path
    // string - see openehr-engine/metadata.ts). Only falls back to it when
    // the binding itself doesn't already carry these (e.g. a field whose
    // custom_metadata.binding predates this consolidation) - a binding that
    // already came from the parser or a prior save keeps its own values
    // rather than re-deriving them.
    const parsedPath = rawBinding.path ? parseOpenEhrAqlPath(rawBinding.path) : {};
    const binding: OpenEhrBinding | undefined = rawBinding.path ? {
      templateAlias: rawBinding.templateAlias || '',
      path: rawBinding.path,
      rmType: rawBinding.rmType || '',
      ...(rawBinding.flatPath ? { flatPath: rawBinding.flatPath } : {}),
      ...((rawBinding.archetypeNodeId || parsedPath.archetypeNodeId) ? { archetypeNodeId: rawBinding.archetypeNodeId || parsedPath.archetypeNodeId } : {}),
      ...((rawBinding.archetypeId || parsedPath.archetypeId) ? { archetypeId: rawBinding.archetypeId || parsedPath.archetypeId } : {}),
      ...((rawBinding.rmVersion || parsedPath.rmVersion) ? { rmVersion: rawBinding.rmVersion || parsedPath.rmVersion } : {}),
      ...(rawBinding.templateId ? { templateId: rawBinding.templateId } : {}),
      ...(rawBinding.templateVersion ? { templateVersion: rawBinding.templateVersion } : {}),
    } : undefined;

    let type = meta.type || 'input-text';
    if (meta.type === 'button' || item.element === 'Button') {
      type = 'button';
    } else if (['Dropdown', 'Checkboxes', 'RadioButtons', 'Tags'].includes(item.element)) {
      type = 'input-select';
    } else if (['NumberInput', 'Range', 'Rating'].includes(item.element)) {
      type = binding?.rmType
        ? numericWidgetType(binding.rmType)
        : meta.type === 'input-proportion' || meta.type === 'input-quantity' || meta.type === 'input-range' ? meta.type : 'input-number';
    } else if (item.element === 'DatePicker') {
      type = item.showTimeSelectOnly ? 'input-time' : (item.showTimeSelect ? 'input-date-time' : 'input-date');
    } else if (item.element === 'TextInput') {
      type = textWidgetType(binding?.rmType);
    } else if (item.element === 'TextArea') {
      type = 'input-text';
    }

    const min = limitOf(item, 'min');
    const max = limitOf(item, 'max');
    const layoutNode: FormElementLayout = {
      type: type,
      name: fieldName,
      // custom_metadata.uiElement wins while the canvas still shows its
      // stand-in, another kind of input is an author's choice: the canvas-visible
      // `item.element` is a downgraded stand-in (currently only for
      // CodedWithOther/Autocomplete - react-form-builder2 has no native
      // palette entry for either) rather than the real widget the deployed
      // clinical form should render - see canonicalToFormBuilder's
      // `realUiElement`, the mirror of this read.
      uiElement: (item.element === 'Dropdown' && meta.uiElement) || item.element,
      required: item.required ?? false,
      ...(meta.requiredWithin ? { requiredWithin: meta.requiredWithin } : {}),
      ...(meta.translations ? { translations: meta.translations } : {}),
      readOnly: item.readOnly || false,
      id: item.id,
      label: item.label || item.text || '',
      content: meta.type === 'button' || item.element === 'Button' ? (item.label || item.text || 'Aktion') : undefined,
      description: item.description || '',
      helpText: item.description || '',
      placeholder: item.placeholder || '',
      dateFormat: item.element === 'DatePicker' ? (item.dateFormat || 'dd.MM.yyyy') : undefined,
      timeFormat: item.element === 'DatePicker' ? (item.timeFormat || 'HH:mm') : undefined,
      defaultValue: item.defaultValue ?? item.default_value,
      unit: (meta.unitOptions && meta.unitOptions[0]) ? (typeof meta.unitOptions[0] === 'string' ? meta.unitOptions[0] : meta.unitOptions[0].unit) : '',
      ...(meta.allowFreeText ? { allowFreeText: true } : {}),
      // rmType/archetypeNodeId live on `binding` now, not as separate
      // top-level fields (see OpenEhrBinding) - binding is the single
      // source of truth for a field's whole openEHR identity.
      binding,
      validation: {
        min: min.rule,
        max: max.rule,
        regex: item.regex,
        ...(item.regex ? { regexSeverity: item.regexSeverity || 'error', ...(item.regexMessage ? { regexMessage: item.regexMessage, ...(meta.validationTranslations ? { translations: meta.validationTranslations } : {}) } : {}) } : {}),
      }
    };

    if (type === 'input-proportion' && meta.proportionType) layoutNode.proportionType = meta.proportionType;
    if (type === 'input-number' && meta.numberRange) layoutNode.numberRange = meta.numberRange;
    if (type === 'input-interval') layoutNode.intervalValueType = 'DV_QUANTITY';
    if (meta.unitOptions) {
      layoutNode.unitOptions = meta.unitOptions;
    }
    if (item.options) {
      // Spread the whole option first, not just {value, text} - an option
      // can carry archetype-sourced sidecar fields the canvas library
      // itself knows nothing about and never round-trips on its own:
      // rmValue (FormElementLayout.options[].rmValue - the archetype's
      // original-language term text EHRbase's FLAT validator checks
      // DV_CODED_TEXT.value against, regardless of UI language),
      // terminology (the option's external terminology_id), and
      // ordinalValue (DV_ORDINAL's fixed integer). canonicalToFormBuilder
      // (above) already spreads `...opt` on load for exactly this reason -
      // this was the missing mirror on save, so simply opening and saving
      // a Dropdown/Checkboxes/RadioButtons/Tags field (even with zero
      // edits) silently stripped rmValue/terminology/ordinalValue from
      // every option, and EHRbase then rejected the next submission with
      // "DV_CODED_TEXT/value does not match. expected: Working; found: In
      // Bearbeitung" (the German canvas-display text used as the wire
      // value with no rmValue left to prefer it over). Confirmed live
      // (2026-09-09) on "Diagnose (Basis)" v1.13.0.
      layoutNode.options = item.options.map((opt: any, index: number) => ({
        ...opt,
        key: opt.key || `${item.id}_option_${index}`
      }));
    }
    if (item.showTimeSelect !== undefined) {
      layoutNode.showTimeSelect = item.showTimeSelect;
    }
    if (item.showTimeSelectOnly !== undefined) {
      layoutNode.showTimeSelectOnly = item.showTimeSelectOnly;
    }
    if (isNumberElement(item.element)) {
      const step = numberOf(item.step);
      if (step !== undefined) layoutNode.step = step;
      if (min.scale !== undefined) layoutNode.min_value = min.scale;
      if (max.scale !== undefined) layoutNode.max_value = max.scale;
      if (item.default_value !== undefined) layoutNode.default_value = item.default_value;
    }

    if (meta.repeatable) {
      layoutNode.repeatMin = meta.repeatMin;
      layoutNode.repeatMax = meta.repeatMax;
      layoutNode.repeatable = true;
    }

    if (meta.codeMappings?.enabled) {
      layoutNode.codeMappings = meta.codeMappings;
    }

    if (item.props || item.hideDefaultProperties) {
      layoutNode.props = { ...(item.props || {}) };
      if (item.hideDefaultProperties) {
        layoutNode.props!.hideDefaultProperties = true;
      }
    }

    if (item.hidden === true) {
      layoutNode.alwaysHidden = true;
    }

    return onlyChanges(layoutNode, meta.loaded);
  }

  function mapItemOrRowToLayoutNode(item: any, ancestors: Set<string> = new Set()): FormElementLayout {
    const itemId = String(item?.id || 'unknown');
    if (ancestors.has(itemId)) {
      console.warn('Ignoring cyclic form-builder parent relation for', itemId);
      return { type: 'container', id: itemId, label: item?.label || cleanLabel(item?.text) || 'Group', children: [] };
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(itemId);
    if (item.element === 'FieldSet') {
      const children = orderedGroupChildren(items, item)
        .map(child => mapItemOrRowToLayoutNode(child, nextAncestors));
      const meta = item.custom_metadata || {};
      const result: FormElementLayout = {
        type: 'container',
        id: item.id,
        label: item.label || cleanLabel(item.text) || '',
        ...(meta.translations ? { translations: meta.translations } : {}),
        children: children
      };
      if (meta.repeatable) {
        result.repeatMin = meta.repeatMin;
        result.repeatMax = meta.repeatMax;
        result.repeatable = true;
        if (meta.requiredWithin) result.requiredWithin = meta.requiredWithin;
      }
      if (meta.collapsible !== undefined) {
        (result as any).collapsible = meta.collapsible;
      }
      if (meta.initiallyCollapsed !== undefined) {
        (result as any).initiallyCollapsed = meta.initiallyCollapsed;
      }
      if (meta.displayMode !== undefined) {
        result.displayMode = meta.displayMode;
      }
      return onlyChanges(result, meta.loaded);
    }

    const isTwoCol = item.element === 'TwoColumnRow';
    const isThreeCol = item.element === 'ThreeColumnRow';
    const isMultiCol = item.element === 'MultiColumnRow';

    if (isTwoCol || isThreeCol || isMultiCol) {
      const colCount = isTwoCol ? 2 : (isThreeCol ? 3 : (item.col_count || 4));
      const meta = item.custom_metadata || {};
      const colSpans = meta.colSpans || [];

      const columns: FormElementLayout[] = [];
      for (let c = 0; c < colCount; c++) {
        const columnItems = items.filter(child => child.parentId === item.id && child.col === c);
        
        const defaultSpan = 12 / colCount;
        const colSpanConfig = colSpans[c] || {
          spanlarge: defaultSpan,
          spanmedium: defaultSpan,
          spansmall: 12
        };

        columns.push({
          type: 'column',
          spanLarge: colSpanConfig.spanlarge ?? colSpanConfig.spanLarge ?? defaultSpan,
          spanMedium: colSpanConfig.spanmedium ?? colSpanConfig.spanMedium ?? defaultSpan,
          spanSmall: colSpanConfig.spansmall ?? colSpanConfig.spanSmall ?? 12,
          children: columnItems.map(child => mapItemOrRowToLayoutNode(child, nextAncestors))
        });
      }

      const rowNode: FormElementLayout = {
        type: 'row',
        uiElement: item.element,
        id: item.id,
        label: item.label || item.text || '',
        children: columns
      };

      if (meta.gap !== undefined) {
        (rowNode as any).gap = meta.gap;
      }

      return rowNode;
    }

    if (item.element === 'Header') {
      return {
        type: 'row',
        children: [{
          type: 'column',
          spanLarge: 12,
          spanMedium: 12,
          spanSmall: 12,
          children: [{ type: 'header', content: item.content || 'Header Text', id: item.id, ...(item.custom_metadata?.translations ? { translations: item.custom_metadata.translations } : {}) }]
        }]
      };
    }

    if (item.element === 'Paragraph') {
      return {
        type: 'row',
        children: [{
          type: 'column',
          spanLarge: 12,
          spanMedium: 12,
          spanSmall: 12,
          children: [{ type: 'paragraph', content: item.content || 'Paragraph text...', id: item.id, ...(item.custom_metadata?.translations ? { translations: item.custom_metadata.translations } : {}) }]
        }]
      };
    }

    if (item.element === 'LineBreak') {
      return {
        type: 'row',
        children: [{
          type: 'column',
          spanLarge: 12,
          spanMedium: 12,
          spanSmall: 12,
          children: [{ type: 'line-break', id: item.id }]
        }]
      };
    }

    return mapLeafItemToLayoutNode(item);
  }

  const rootLayoutNodes: FormElementLayout[] = items
    .filter(item => !item.parentId)
    .map(child => mapItemOrRowToLayoutNode(child));

  const layout: FormElementLayout = {
    type: 'form',
    children: [
      {
        type: 'container',
        children: rootLayoutNodes
      }
    ]
  };

  const bindings: Record<string, any> = {};
  const localesEn: Record<string, any> = {};

  if (originalForm.locales?.en) {
    Object.keys(originalForm.locales.en).forEach(key => {
      if (!key.startsWith("[name='")) {
        localesEn[key] = originalForm.locales.en[key];
      }
    });
  }

  items.forEach(item => {
    const fieldName = item.field_name;
    if (!fieldName) return;
    const meta = item.custom_metadata || {};

    if (meta.binding) {
      bindings[fieldName] = {
        openehr: meta.binding
      };
    }


    const label = item.label || cleanLabel(item.text) || fieldName;
    const loaded: Loaded | undefined = meta.loaded;
    if (loaded?.saved && loaded.saved.label === label) {
      if (loaded.translation) localesEn[`[name='${fieldName}']`] = loaded.translation;
    } else {
      localesEn[`[name='${fieldName}']`] = { label };
    }
  });

  return {
    ...originalForm,
    layout,
    bindings,
    locales: {
      ...originalForm.locales,
      en: localesEn
    }
  };
}
