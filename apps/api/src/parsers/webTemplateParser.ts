import { FieldRegistryItem, FieldConstraint, FormElementLayout, OpenEhrBinding, type ArchetypeInstanceDefinition, type Translations, deriveDefaultWidget, languageCode, yesNoOptions } from 'core';
import { errorOrigin } from '../middleware/diagnostics';
import { parseOpenEhrAqlPath, buildConstraintModelFromWebTemplate, wtCardinality, wtCodeListInput, wtUnitInput, wtUnitOptions, wtNumericConstraint, wtProportionKinds } from 'openehr-engine';
import { v4 as uuidv4 } from 'uuid';

// This product's clinical UI is German-first. A WebTemplate export already
// carries every configured language's own term text in one response (see
// docs/features/opt-constraint-engine-analysis.md) - `node.name`/
// `option.label` alone just happen to reflect the template's own
// defaultLanguage (frequently English for these archetypes, confirmed
// against Diagnosis.v1.1.1's real export), which is why every field
// imported before this needed hand-translating afterwards. Preferring
// localizedNames/localizedLabels[de] here, with a graceful fallback to
// whatever default-language text is present, fixes that at the one place
// labels/option text are actually read out of a WebTemplate node - no
// change to how or in what language the template is fetched.
const PREFERRED_LABEL_LANGUAGE = 'de';
// Kept in German like every other text of a parsed template; `translations`
// has the other languages.
const CONTEXT_GROUP_LABEL = 'Dokumentkontext';
const CONTEXT_GROUP_TRANSLATIONS: Translations = { label: { en: 'Document context' } };

function preferredLabel(node: any, fallback: string): string {
  return node?.localizedNames?.[PREFERRED_LABEL_LANGUAGE] || node?.name || fallback;
}

function preferredOptionText(option: any): string {
  return option?.localizedLabels?.[PREFERRED_LABEL_LANGUAGE] || option?.label || option?.value;
}

/** The other languages the template knows a text in, next to the one that is
 * shown. The template's own language counts as well: `name` and `label` are
 * written in it, and not every template repeats them in the localized ones. */
function translationsOf(kind: string, localized: Record<string, unknown> | undefined, original: unknown, templateLanguage: string | undefined): { translations?: Translations } {
  const byLanguage: Record<string, string> = {};
  for (const [language, text] of Object.entries({ ...(templateLanguage ? { [templateLanguage]: original } : {}), ...localized })) {
    const code = languageCode(language);
    if (code && code !== PREFERRED_LABEL_LANGUAGE && typeof text === 'string' && text.trim()) byLanguage[code] = text;
  }
  return Object.keys(byLanguage).length ? { translations: { [kind]: byLanguage } } : {};
}

// EHRbase's FLAT-composition validator checks a submitted DV_CODED_TEXT's
// `value` against the archetype's ORIGINAL (defaultLanguage, effectively
// always English for these archetypes) term text - independent of which
// language the UI is currently displaying. Confirmed live: a "Vermutet"/
// "Aktiv"/"In Bearbeitung" value (German, correct for the UI) gets rejected
// with "expected: Suspected/Active/Working; found: <German text>". `label`
// on a WebTemplate option node is that original/default-language text
// (verified against Diagnosis.v1.1.1: defaultLanguage "en", label
// "Suspected" for at0074 vs. localizedLabels.de "Vermutet") - so this must
// be kept and carried through to the runtime serializer as its own field,
// never overwritten by preferredOptionText's German preference the way
// `text` deliberately is for display.
function originalLanguageOptionText(option: any): string | undefined {
  return option?.label || option?.value;
}

export function isContextOrIgnoredNode(node: any): boolean {
  if (!node) return false;
  if (node.inContext === true) return true;

  const id = (node.technicalName || node.id || '').toLowerCase();
  const rmType = (node.rmType || '').toUpperCase();
  const aqlPath = (node.openehrPath || node.aqlPath || '').toLowerCase();
  const flatPath = (node.flatPath || '').toLowerCase();

  // What a template adds to the context itself, e.g. the case identifier,
  // is ordinary content - unlike the context's own technical attributes.
  if (aqlPath.startsWith('/context/other_context[')) return false;

  const pathSegments = aqlPath.split('/').filter(Boolean);
  const lastSegment = pathSegments[pathSegments.length - 1] || '';
  const cleanLastSegment = lastSegment.split('[')[0].toLowerCase();

  const contextKeys = [
    'language', 'encoding', 'territory', 'composer', 
    'subject', 'category', 'setting', 'start_time', 'context'
  ];

  if (contextKeys.includes(id) || contextKeys.includes(cleanLastSegment)) {
    return true;
  }

  for (const key of contextKeys) {
    if (
      aqlPath.endsWith('/' + key) || 
      aqlPath.includes('/' + key + '/') || 
      aqlPath.includes('/' + key + '[') ||
      flatPath.endsWith('/' + key) ||
      flatPath.includes('/' + key + '/')
    ) {
      return true;
    }
  }

  return false;
}

function isTechnicalWrapper(node: any): boolean {
  if (!node.id && !node.rmType) return false;
  const id = node.id?.toUpperCase();
  const rm = node.rmType?.toUpperCase();
  return [
    "ITEM_TREE", "ITEM_LIST", "ITEM_TABLE", "DATA", "STATE", 
    "PROTOCOL", "HISTORY", "DESCRIPTION", "ITEM_SINGLE", "ITEM_STRUCTURE"
  ].includes(id) || [
    "ITEM_TREE", "ITEM_LIST", "ITEM_TABLE", "HISTORY", "ITEM_SINGLE", "ITEM_STRUCTURE"
  ].includes(rm);
}

function isEntryNode(node: any): boolean {
  if (!node.rmType) return false;
  return [
    "OBSERVATION", "EVALUATION", "INSTRUCTION", "ACTION", "ADMIN_ENTRY"
  ].includes(node.rmType.toUpperCase());
}

function isClusterLikeNode(node: any): boolean {
  if (!node.rmType) return false;
  return [
    "CLUSTER", "EVENT", "ACTIVITY"
  ].includes(node.rmType.toUpperCase());
}

function isElementNode(node: any): boolean {
  // Real EHRbase WebTemplate export gives a leaf node its DV_* (or
  // CODE_PHRASE) type directly as rmType - confirmed against a real
  // fixture (examples/templates/vital_signs_icu.webtemplate.json), which
  // never has a bare rmType==="ELEMENT" wrapper node at all. The previous
  // ELEMENT-only check meant every leaf fell through every branch here
  // (not a technical wrapper, not an entry/cluster, not "ELEMENT") down to
  // the fallback wrapper, which returns null for a truly childless node -
  // silently dropping every leaf field from this function's own generated
  // layout tree. traverseFlat's separate flat-field builder already uses
  // this same rm.startsWith('DV_') convention (see `isInput` above) -
  // this aligns the two so a leaf is recognized consistently by both.
  const rm = (node.rmType || '').toUpperCase();
  return rm === 'ELEMENT' || rm.startsWith('DV_') || rm === 'CODE_PHRASE';
}

/** Builds the openEHR identity for a structural/container layout node
 * (OBSERVATION/CLUSTER/SECTION/etc) directly from the raw WebTemplate node -
 * containers never appear in the flat `fields` registry (that's leaves
 * only), so unlike leaf ELEMENT nodes there's no FieldRegistryItem to pull
 * this from. Every layout node - leaf or container - ends up carrying its
 * own binding this way, so the tree has real openEHR identity throughout,
 * not just at its leaves. */
function containerBinding(node: any, alias: string, templateId: string): OpenEhrBinding | undefined {
  if (!node.rmType || !node.aqlPath) return undefined;
  return {
    templateAlias: alias,
    templateId,
    rmType: node.rmType,
    path: node.aqlPath,
    ...parseOpenEhrAqlPath(node.aqlPath),
  };
}

/** Shared by the DV_QUANTITY and DV_INTERVAL<DV_QUANTITY> branches below -
 * both read a WebTemplate `inputs[].list` (unit code + optional
 * range/precision validation) into the same QuantityUnitOption shape,
 * just off a different node (the field itself vs. its `lower`/`upper`
 * children). Factored out rather than duplicated when DV_INTERVAL support
 * was added (P0.1 audit, 2026-09-05) so the two never drift apart. */
function unitOptionsFromList(list: any[]): Array<{ unit: string; min?: number; max?: number; minexclusive?: boolean; maxexclusive?: boolean; precision?: number }> {
  return wtUnitOptions(list);
}

function isRepeatable(node: any): boolean {
  const c = wtCardinality(node);
  return c.repeatable;
}

function getRepeatMeta(node: any): { repeatMin: number; repeatMax: number; repeatable: boolean } {
  const c = wtCardinality(node);
  return { repeatMin: c.min, repeatMax: c.max, repeatable: c.repeatable };
}

type Demand = Pick<FieldRegistryItem, 'required' | 'requiredWithin'>;

/** What the template demands of each of its nodes. `min` counts inside the node
 * above, so a node is needed in every document only if all above it are. Below
 * one that can be left out it is needed as soon as that part is used, see
 * FormElementLayout.requiredWithin. A node without `min` is not known to be
 * one of those. */
function demandsOf(tree: any): Map<any, Demand> {
  const demands = new Map<any, Demand>();
  const visit = (node: any, min: number | undefined, part?: string, oneOfSeveral = false): void => {
    const needed = (min ?? 0) >= 1;
    demands.set(node, { required: needed && !part, ...(needed && part ? { requiredWithin: part } : {}) });
    // The children of an ELEMENT are the types its value can have. Each is as
    // mandatory as the element, and left out when another one is chosen.
    const isChoice = node.rmType === 'ELEMENT';
    // Every document has its context, whatever the template says.
    const canBeLeftOut = (min === 0 || oneOfSeveral) && !isChoice && node.rmType !== 'EVENT_CONTEXT';
    const inside = canBeLeftOut ? node.aqlPath || part : part;
    (node.children || []).forEach((child: any) => visit(child, isChoice ? min : child.min, inside, isChoice));
  };
  if (tree) visit(tree, 1);
  return demands;
}

function getDataType(rmType: string): string {
  // DV_INTERVAL<X> - the WebTemplate reports the full generic instantiation
  // as one string (e.g. "DV_INTERVAL<DV_QUANTITY>"), not a bare "DV_INTERVAL"
  // - confirmed against the real, published "Medikationsabgleich" form's
  // dose-range fields (P0.1 audit, 2026-09-05). Only DV_QUANTITY is
  // implemented as a real interval widget so far; every other inner type
  // still falls through to the generic 'string' default below rather than
  // rendering something half-correct - see FormElementLayout.intervalValueType's
  // doc comment for the explicit follow-up scope.
  if (rmType === 'DV_INTERVAL<DV_QUANTITY>') return 'interval-quantity';
  switch (rmType) {
    case 'DV_QUANTITY': return 'quantity';
    case 'DV_CODED_TEXT':
    case 'CODE_PHRASE': return 'select';
    case 'DV_PROPORTION': return 'proportion';
    case 'DV_DATE': return 'date';
    case 'DV_DATE_TIME': return 'date-time';
    case 'DV_TIME': return 'time';
    case 'DV_BOOLEAN': return 'boolean';
    case 'DV_DURATION': return 'duration';
    case 'DV_ORDINAL': return 'ordinal';
    case 'DV_COUNT':
    case 'DV_INTEGER':
    case 'DV_DECIMAL': return 'number';
    case 'DV_URI': return 'uri';
    // DV_IDENTIFIER (P0.1 audit, 2026-09-05): id 1..1, issuer/assigner/type
    // each 0..1 - see FormRuntime.tsx's input-identifier widget and
    // openehr-engine's setFlatValue/buildLeafDvValue/readFlatValue, all of
    // which already fully supported the compound {id, issuer, assigner,
    // type} shape (the write side even had a comment noting "no form binds
    // this rmType to anything richer than a single free-text id field
    // today" - this is that field). Was falling through to the generic
    // 'string' default, rendering as a bare input-text with no way to ever
    // enter issuer/assigner/type through the Designer/Runtime at all.
    case 'DV_IDENTIFIER': return 'identifier';
    default: return 'string';
  }
}

function getInputType(dataType: string): string {
  switch (dataType) {
    case 'quantity': return 'input-quantity';
    case 'proportion': return 'input-proportion';
    case 'interval-quantity': return 'input-interval';
    case 'identifier': return 'input-identifier';
    case 'select':
    case 'ordinal':
    case 'boolean': return 'input-select';
    case 'date': return 'input-date';
    case 'date-time': return 'input-date-time';
    case 'time': return 'input-time';
    case 'number': return 'input-number';
    case 'duration': return 'input-duration';
    case 'uri': return 'input-uri';
    default: return 'input-text';
  }
}

export function parseWebTemplate(webTemplate: any): { 
  templateId: string; 
  alias: string; 
  fields: FieldRegistryItem[]; 
  layout: FormElementLayout;
} {
  const templateId = webTemplate.templateId || 'unknown_template';
  const alias = webTemplate.tree?.id || 'T0';
  const fields: FieldRegistryItem[] = [];
  const idCounts: Record<string, number> = {};
  const demands = demandsOf(webTemplate.tree);
  const templateLanguage = languageCode(webTemplate.defaultLanguage);
  const namesOf = (node: any) => translationsOf('label', node.localizedNames, node.name, templateLanguage);

  /** The repetition of a container or field, empty for one that occurs once. */
  function repeatOf(node: any): Pick<FormElementLayout, 'repeatMin' | 'repeatMax' | 'repeatable' | 'requiredWithin'> {
    const repeat = getRepeatMeta(node);
    if (!repeat.repeatable) return {};
    const { requiredWithin } = demands.get(node)!;
    return { ...repeat, ...(requiredWithin ? { requiredWithin } : {}) };
  }

  // 1. First, build the flat fields registry (traversing leaves only)
  /** The folder of the palette a field is offered in. It stands for one node
   * of the template, and everything it says is about that node: dropped onto a
   * form it becomes a group, and that group repeats what the node repeats. */
  interface Folder { name: string; technicalName: string; path?: string; repeat?: ReturnType<typeof repeatOf>; translations?: Translations }
  /** A folder inside another one, named after both, in every language. */
  function nameWithin(around: Pick<Folder, 'name' | 'translations'>, node: any): Pick<Folder, 'name' | 'translations'> {
    const [outer, inner] = [around.translations?.label || {}, namesOf(node).translations?.label || {}];
    const name = preferredLabel(node, node.id);
    const both = Object.fromEntries([...new Set([...Object.keys(outer), ...Object.keys(inner)])]
      .map((language) => [language, `${outer[language] || around.name} · ${inner[language] || name}`]));
    return { name: `${around.name} · ${name}`, ...(Object.keys(both).length ? { translations: { label: both } } : {}) };
  }
  /** The folder `node` opens, or the one around it. Measurements and activities
   * have one of their own where there can be several. Structures that occur
   * once, e.g. ITEM_TREE, do not separate their fields from the node above. */
  function folderOf(node: any, around: Folder, path: string): Folder {
    const isContainer = [
      'COMPOSITION', 'SECTION', 'OBSERVATION', 'EVALUATION',
      'INSTRUCTION', 'ACTION', 'ADMIN_ENTRY', 'CLUSTER', 'ELEMENT'
    ].includes(node.rmType);
    const isLeaf = /^(DV_|CODE_PHRASE$)/.test(node.rmType || '');
    if (!isContainer && (isLeaf || !isRepeatable(node))) return around;
    const named = node.name || node.localizedNames?.[PREFERRED_LABEL_LANGUAGE];
    return {
      ...(!isContainer ? nameWithin(around, node) : named ? { name: preferredLabel(node, around.name), ...namesOf(node) } : { name: around.name, ...(around.translations ? { translations: around.translations } : {}) }),
      technicalName: node.id || around.technicalName, path, repeat: repeatOf(node),
    };
  }
  function traverseFlat(node: any, folder: Folder, currentFlatPath: string) {
    if (!node) return;
    if (isContextOrIgnoredNode(node)) return;

    let nextFlatPath = currentFlatPath;
    if (node.id) {
      nextFlatPath = currentFlatPath ? `${currentFlatPath}/${node.id}` : node.id;
    }

    if (node.rmType && node.aqlPath && node.id) {
      const rm = node.rmType;
      const isInput = rm.startsWith('DV_') || rm === 'CODE_PHRASE';
      if (isInput) {
        const baseId = node.id;
        idCounts[baseId] = (idCounts[baseId] || 0) + 1;
        const uniqueId = idCounts[baseId] === 1 ? baseId : `${baseId}_${idCounts[baseId]}`;

        const dataType = getDataType(rm);
        const parsedPath = parseOpenEhrAqlPath(node.aqlPath);

        const field: FieldRegistryItem = {
          fieldName: `${alias}_${uniqueId}`,
          label: preferredLabel(node, node.id),
          ...namesOf(node),
          templateAlias: alias,
          templateId: templateId,
          rmType: node.rmType,
          dataType: dataType,
          openehrPath: node.aqlPath,
          ...demands.get(node)!,
          maxOccurrences: typeof node.max === 'number' ? node.max : -1,
          technicalName: node.id || '',
          parentName: folder.name,
          ...(folder.translations ? { parentTranslations: folder.translations } : {}),
          parentTechnicalName: folder.technicalName,
          ...(folder.path ? { parentPath: folder.path } : {}),
          flatPath: nextFlatPath,
          ...parsedPath,
          ...(folder.repeat?.repeatable ? {
            parentRepeatable: true,
            parentRepeatMin: folder.repeat.repeatMin,
            parentRepeatMax: folder.repeat.repeatMax,
            ...(folder.repeat.requiredWithin ? { parentRequiredWithin: folder.repeat.requiredWithin } : {}),
          } : {}),
        };

        if (node.rmType === 'DV_QUANTITY' && node.inputs) {
          const unitInput = wtUnitInput(node) as any;
          const constraints: FieldConstraint = {};
          if (unitInput && unitInput.list && unitInput.list.length > 0) {
            constraints.units = unitInput.list.map((l: any) => l.value);
            constraints.unitOptions = unitOptionsFromList(unitInput.list);
          }
          field.constraints = constraints;
        }

        // DV_COUNT/DV_INTEGER/DV_DECIMAL (P0.1 audit, 2026-09-05): unlike
        // DV_QUANTITY, a plain number has no unit dimension, so its
        // validation.range/.precision sits directly on the node's own
        // `inputs[0]`, never inside a per-unit `list` - confirmed real
        // against "Dosierungsreihenfolge" (at0164,
        // MedicationStatement.v1.1.0): `inputs: [{type: 'INTEGER',
        // validation: {range: {min: 1, minOp: '>='}}}]`. This was a total
        // validation gap before this - see FieldConstraint's doc comment on
        // min/max/precision/minexclusive/maxexclusive for why those fields
        // existed but were never actually populated by anything.
        if (['DV_COUNT', 'DV_INTEGER', 'DV_DECIMAL'].includes(node.rmType) && node.inputs?.length) {
          const numberInput = node.inputs.find((i: any) => i.validation);
          if (numberInput?.validation) {
            const constraints: FieldConstraint = { ...(field.constraints || {}) };
            Object.assign(constraints, wtNumericConstraint(numberInput.validation));
            field.constraints = constraints;
          }
        }

        // DV_INTERVAL<DV_QUANTITY>: the WebTemplate never puts a `units`
        // input on the interval node itself - the magnitude/unit
        // constraints live on its `lower`/`upper` children instead (each a
        // full DV_QUANTITY node with its own `inputs`), confirmed against
        // the real, published "Medikationsabgleich" form's "Dose"/at0144
        // field (P0.1 audit, 2026-09-05: DV_INTERVAL was a total gap before
        // this - registered in the flat field catalog but never buildable
        // into an actual layout field, so nobody could wire a dose range
        // in without falling back to free text). `lower` and `upper`
        // usually constrain identically (the same physical unit bounding
        // both ends of one range) but aren't guaranteed to - union rather
        // than pick one arbitrarily, so a unit either child allows is
        // offered, and if both children happen to give the exact same unit
        // different range/precision (a real archetype could do this,
        // however unusual), the child seen first wins for that unit -
        // deterministic, not a spec violation either way since this is a
        // designer-time default a form author can still override.
        if (node.rmType === 'DV_INTERVAL<DV_QUANTITY>' && Array.isArray(node.children)) {
          const seen = new Map<string, ReturnType<typeof unitOptionsFromList>[number]>();
          for (const boundId of ['lower', 'upper']) {
            const child = node.children.find((c: any) => c.id === boundId);
            const unitInput = wtUnitInput(child) as any;
            if (!unitInput?.list?.length) continue;
            for (const opt of unitOptionsFromList(unitInput.list)) {
              if (!seen.has(opt.unit)) seen.set(opt.unit, opt);
            }
          }
          if (seen.size > 0) {
            field.constraints = { ...(field.constraints || {}), intervalUnitOptions: [...seen.values()] };
          }
        }

        if (node.rmType === 'DV_PROPORTION') {
          const [kind, alternative] = wtProportionKinds(node);
          if (kind && !alternative) {
            field.constraints = { ...(field.constraints || {}), proportionType: kind };
          }
        }

        const needsOptions = (node.rmType === 'DV_CODED_TEXT' || node.rmType === 'CODE_PHRASE' || node.rmType === 'DV_ORDINAL');
        if (needsOptions && node.inputs) {
          const listInput = wtCodeListInput(node) as any;
          if (listInput && listInput.list) {
            field.options = listInput.list.map((l: any) => {
              const rmValue = originalLanguageOptionText(l);
              const text = preferredOptionText(l);
              return {
                value: l.value,
                text,
                ...translationsOf('text', l.localizedLabels, l.label, templateLanguage),
                // Only carried when it actually differs from the display
                // text, so English-default templates (rmValue === text)
                // don't bloat every option with a redundant duplicate field.
                ...(rmValue && rmValue !== text ? { rmValue } : {}),
                // The list's own code system. Without it the code is written as
                // terminology "local", which EHRbase rejects for every template
                // bound to an external one (e.g. Person's Versicherungstyp).
                ...(listInput.terminology && listInput.terminology !== 'local' ? { terminology: listInput.terminology } : {}),
                // DV_ORDINAL's per-option archetype-fixed integer (RM:
                // DV_ORDINAL.value, 1..1). Best-effort field name - by
                // direct analogy with DV_SCALE's CONFIRMED WebTemplate
                // convention (ehrbase/ehrbase#706: each list entry carries
                // a numeric `scale` field alongside `value`/`label`, e.g.
                // {"value": "at0005", "label": "No breathlessness",
                // "scale": 0.0}) - DV_ORDINAL is DV_SCALE's integer-only
                // sibling in EHRbase's own WebTemplate generation, so
                // `ordinal` is the natural parallel name, but this
                // specific field name is NOT independently confirmed (no
                // WebTemplate in this system has a populated DV_ORDINAL
                // list to check against - see
                // docs/features/rm-type-spec-conformance.md). Verify
                // against a live get_template_fields result the first
                // time a real enumerated DV_ORDINAL archetype is found.
                ...(node.rmType === 'DV_ORDINAL' && typeof l.ordinal === 'number' ? { ordinal: l.ordinal } : {}),
              };
            });
          }
        }

        if (node.rmType === 'DV_BOOLEAN') {
          // A DV_BOOLEAN archetype slot can be constrained to a SINGLE
          // allowed value ({True} only) - a common openEHR "presence flag"
          // idiom (e.g. ServiceRequest.v1.1.1's "indefinite": "Record as
          // TRUE to record explicitly that the request has no expiry date")
          // rather than a real yes/no toggle. Confirmed live: EHRbase's own
          // WebTemplate export surfaces this exactly like a coded field's
          // option list - `inputs[0].list` contains only
          // `[{value:"true", label:"true"}]`, no "false" entry at all - and
          // EHRbase rejects a submitted `false` with "The value false must
          // be true". Hardcoding both Yes/No unconditionally (the previous
          // behavior) silently hid this constraint from every consumer
          // (widget derivation, validation, this field list) until a live
          // 400 from EHRbase. Read the same `list` this file already reads
          // for DV_CODED_TEXT/DV_ORDINAL above; only fall back to the
          // traditional both-options default when a template genuinely
          // provides no list at all (defensive - not confirmed any real
          // template omits it, but nothing here should ever produce zero
          // options for a boolean field).
          const booleanList: Array<{ value: string; label?: string }> | undefined = node.inputs?.[0]?.list;
          field.options = booleanList && booleanList.length > 0
            ? booleanList.map((l) => yesNoOptions().find(({ value }) => value === l.value) || { value: l.value, text: l.label || l.value })
            : yesNoOptions();
        }

        fields.push(field);
      }
    }

    if (node.children) {
      const childFolder = folderOf(node, folder, nextFlatPath);
      node.children.forEach((child: any) => traverseFlat(child, childFolder, nextFlatPath));
    }
  }

  if (webTemplate.tree) {
    traverseFlat(webTemplate.tree, { name: 'Other', technicalName: alias }, '');
    // Offered as fields, but not part of the generated layout. They come last
    // so that they never take over the name of an already known clinical field.
    for (const context of (webTemplate.tree.children || []).filter((node: any) => node.rmType === 'EVENT_CONTEXT')) {
      const contextPath = [webTemplate.tree.id, context.id].filter(Boolean).join('/');
      for (const child of context.children || []) {
        if (isContextOrIgnoredNode(child)) continue;
        const first = fields.length;
        const outer = { name: CONTEXT_GROUP_LABEL, translations: CONTEXT_GROUP_TRANSLATIONS };
        traverseFlat(child, { ...outer, technicalName: context.id || 'context' }, contextPath);
        const group = child.children?.length ? nameWithin(outer, child) : outer;
        fields.slice(first).forEach((field) => {
          field.parentName = group.name;
          if (group.translations) field.parentTranslations = group.translations;
        });
      }
    }
  }

  // Reset ID counts for layout unique field names mapping
  const layoutIdCounts: Record<string, number> = {};
  function getUniqueFieldName(nodeId: string): string {
    layoutIdCounts[nodeId] = (layoutIdCounts[nodeId] || 0) + 1;
    const count = layoutIdCounts[nodeId];
    return count === 1 ? `${alias}_${nodeId}` : `${alias}_${nodeId}_${count}`;
  }

  // Same disambiguation for CONTAINER ids (OBSERVATION/EVALUATION/CLUSTER/
  // SECTION wrappers, not leaf fields) - a repeatable container's id is also
  // a real runtime key (GroupItems[groupId] in the generated FormScript
  // types), so two different archetype branches whose own container happens
  // to share a technical name (e.g. two EVALUATION.clinical_synopsis
  // sections in one composed document) would collide the same way leaf
  // fields did. Kept as a separate counter/short-id scheme (no `${alias}_`
  // prefix) since containers never had one - only uniqueness changes here.
  const containerIdCounts: Record<string, number> = {};
  function getUniqueContainerId(nodeId: string): string {
    containerIdCounts[nodeId] = (containerIdCounts[nodeId] || 0) + 1;
    const count = containerIdCounts[nodeId];
    return count === 1 ? nodeId : `${nodeId}_${count}`;
  }

  // 2. Second, build the hierarchical layout tree
  function buildLayoutNode(node: any): FormElementLayout | null {
    if (!node) return null;

    if (isContextOrIgnoredNode(node)) {
      return null;
    }

    // Technical wrappers: collapse UNLESS they are repeatable
    // A repeatable technical wrapper (e.g. any_event max:-1) must stay visible
    // so the + button can attach to it
    if (isTechnicalWrapper(node)) {
      if (isRepeatable(node)) {
        // Treat as a visible container (like a cluster) — don't collapse
        const children = buildChildren(node);
        if (children.length === 0) return null;
        return {
          type: 'container',
          id: node.id ? getUniqueContainerId(node.id) : uuidv4(),
          label: preferredLabel(node, node.id || 'Group'),
          ...namesOf(node),
          children: children,
          ...repeatOf(node),
          binding: containerBinding(node, alias, templateId)
        };
      }

      // Non-repeatable technical wrapper: collapse as before
      const children: FormElementLayout[] = [];
      if (node.children) {
        node.children.forEach((child: any) => {
          const parsedChild = buildLayoutNode(child);
          if (parsedChild) {
            if (parsedChild.type === 'technical-wrapper-collapsed') {
              if (parsedChild.children) {
                children.push(...parsedChild.children);
              }
            } else {
              children.push(parsedChild);
            }
          }
        });
      }
      return {
        type: 'technical-wrapper-collapsed',
        children: children
      };
    }

    if (isEntryNode(node)) {
      const children = buildChildren(node);
      if (children.length === 0) return null;
      return {
        type: 'container',
        id: node.id ? getUniqueContainerId(node.id) : uuidv4(),
        label: preferredLabel(node, node.id || 'Section'),
        ...namesOf(node),
        children: children,
        ...repeatOf(node),
        binding: containerBinding(node, alias, templateId)
      };
    }

    if (isClusterLikeNode(node)) {
      const children = buildChildren(node);
      if (children.length === 0) return null;
      
      // If it has exactly 1 child AND is NOT repeatable, collapse
      if (children.length === 1 && !isRepeatable(node)) {
        return children[0];
      }

      return {
        type: 'container',
        id: node.id ? getUniqueContainerId(node.id) : uuidv4(),
        label: preferredLabel(node, node.id || 'Group'),
        ...namesOf(node),
        children: children,
        ...repeatOf(node),
        binding: containerBinding(node, alias, templateId)
      };
    }

    if (isElementNode(node)) {
      const fieldName = getUniqueFieldName(node.id);
      // The place decides, not the name: the registry counts names on its own
      // and leaves out elements with several types. Going by the name bound
      // such an element to another one of the same name.
      const samePlace = fields.filter(f => f.technicalName === node.id && f.openehrPath === node.aqlPath);
      const matchedField = samePlace.find(f => f.fieldName === fieldName) ?? samePlace[0];
      if (!matchedField) return null;

      const inputType = getInputType(matchedField.dataType);

      // The short `id` must be disambiguated exactly like `fieldName` above -
      // otherwise two leaves from different archetype branches that happen
      // to share a technical name (e.g. two different archetypes both
      // having their own "comment" element, common once several components
      // are composed into one document - see compose_document_template)
      // collide on the SAME runtime values key. FormRuntime treats `id` as
      // the field's actual runtime identity whenever it differs from `name`
      // (see readFieldValue/nodeId), so an undeduplicated `id` here silently
      // merges two unrelated fields into one input - confirmed live while
      // building a composed multi-section document. Deriving it from the
      // already-deduplicated `fieldName` (stripping the shared `${alias}_`
      // prefix) keeps `id` and `name` consistent (e.g. "comment_2" /
      // "entlassbrief_comment_2") without a second, independent counter.
      const uniqueId = fieldName.startsWith(`${alias}_`) ? fieldName.slice(alias.length + 1) : fieldName;

      const layoutNode: FormElementLayout = {
        type: inputType,
        id: uniqueId || node.id || uuidv4(),
        name: matchedField.fieldName,
        label: preferredLabel(node, node.id || ''),
        ...namesOf(node),
        ...demands.get(node)!,
        ...repeatOf(node),
        // The leaf's binding, straight from its own FieldRegistryItem -
        // previously never set here at all, only in the separate top-level
        // `bindings` dict populated later by formGenerator.ts, which is
        // what caused the mismatched-key bug this epic fixes.
        binding: {
          templateAlias: matchedField.templateAlias,
          templateId: matchedField.templateId,
          rmType: matchedField.rmType,
          path: matchedField.openehrPath,
          ...(matchedField.flatPath ? { flatPath: matchedField.flatPath } : {}),
          ...(matchedField.archetypeNodeId ? { archetypeNodeId: matchedField.archetypeNodeId } : {}),
          ...(matchedField.archetypeId ? { archetypeId: matchedField.archetypeId } : {}),
          ...(matchedField.rmVersion ? { rmVersion: matchedField.rmVersion } : {}),
        }
      };

      if (inputType === 'input-quantity' && matchedField.constraints?.units) {
        // constraints.unitOptions (built above, per-unit min/max/precision
        // straight from the archetype's own range/precision validation) is
        // always a superset of constraints.units (bare unit strings) when
        // present - prefer it so a generated field keeps the archetype's
        // magnitude/precision limits instead of silently dropping them.
        // Confirmed live (2026-09-02): "Frequenz" (MedicationAdministration)
        // constrains "1/d" to min 1, precision 0 - falling back to units-only
        // discarded both, leaving the field free to accept e.g. 0.5 or -3.
        layoutNode.unitOptions = matchedField.constraints.unitOptions
          ?? matchedField.constraints.units.map(u => ({ unit: u }));
      }
      if (inputType === 'input-proportion' && matchedField.constraints?.proportionType) {
        layoutNode.proportionType = matchedField.constraints.proportionType;
      }
      if (inputType === 'input-number' && matchedField.constraints
        && (matchedField.constraints.min !== undefined || matchedField.constraints.max !== undefined || matchedField.constraints.precision !== undefined)) {
        const { min, max, minexclusive, maxexclusive, precision } = matchedField.constraints;
        layoutNode.numberRange = {
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(minexclusive ? { minexclusive } : {}),
          ...(maxexclusive ? { maxexclusive } : {}),
          ...(precision !== undefined ? { precision } : {}),
        };
      }
      if (inputType === 'input-interval') {
        // Only DV_QUANTITY intervals are supported so far - getDataType()
        // only ever returns 'interval-quantity' (never a bare 'interval')
        // for exactly this reason, so intervalValueType is always
        // 'DV_QUANTITY' whenever inputType reaches this branch at all.
        layoutNode.intervalValueType = 'DV_QUANTITY';
        if (matchedField.constraints?.intervalUnitOptions) {
          layoutNode.unitOptions = matchedField.constraints.intervalUnitOptions;
        }
      }

      if (matchedField.options) {
        layoutNode.options = matchedField.options;
      }

      return layoutNode;
    }

    // Fallback wrapper node
    const children = buildChildren(node);
    if (children.length === 0) return null;
    return {
      type: 'container',
      id: node.id ? getUniqueContainerId(node.id) : uuidv4(),
      label: preferredLabel(node, node.id || ''),
      ...namesOf(node),
      children: children,
      ...repeatOf(node),
      binding: containerBinding(node, alias, templateId)
    };
  }

  function buildChildren(node: any): FormElementLayout[] {
    const children: FormElementLayout[] = [];
    if (node.children) {
      node.children.forEach((child: any) => {
        const parsedChild = buildLayoutNode(child);
        if (parsedChild) {
          if (parsedChild.type === 'technical-wrapper-collapsed') {
            if (parsedChild.children) {
              children.push(...parsedChild.children);
            }
          } else {
            children.push(parsedChild);
          }
        }
      });
    }
    return children;
  }

  let rootLayout: FormElementLayout | null = null;
  if (webTemplate.tree) {
    rootLayout = buildLayoutNode(webTemplate.tree);
  }

  const layoutChildren = rootLayout?.children || [];

  // OPT constraint engine enrichment - additive, best-effort, and isolated:
  // attaches the neutral constraint model's own view (occurrences/value-type
  // union/parsing warnings) onto each already-built FieldRegistryItem, for
  // the Developer Inspector to display. Never allowed to break an import -
  // this is purely extra data on top of everything the rest of this
  // function already computed independently, so any failure here is
  // swallowed (logged) rather than propagated.
  try {
    const constraintModel = buildConstraintModelFromWebTemplate(webTemplate);
    const constraintFieldsByPath = new Map<string, NonNullable<FieldRegistryItem['constraintModel']>>();
    function collect(instance: ArchetypeInstanceDefinition): void {
      for (const field of instance.fields) {
        constraintFieldsByPath.set(field.path, {
          archetypeInstanceKey: field.archetypeInstanceKey,
          occurrences: field.occurrences,
          valueConstraints: field.valueConstraints,
          parsingStatus: field.parsingStatus,
          ...(field.warnings ? { warnings: field.warnings } : {}),
        });
      }
      instance.children.forEach(collect);
    }
    constraintModel.archetypeInstances.forEach(collect);
    for (const field of fields) {
      const match = constraintFieldsByPath.get(field.openehrPath);
      if (match) field.constraintModel = match;
    }
    // Also flag allowFreeText directly on the LAYOUT tree's own leaf nodes
    // (not just the flat field registry) - this is what
    // toOpenEhrFlatComposition/validateRuntimeValues actually read at
    // runtime once a form is generated from this layout, so it's the one
    // piece of constraint-model enrichment with real behavioral effect
    // (closing the "a DV_CODED_TEXT|DV_TEXT union field rejects/mis-
    // serializes free text" gap - see FormElementLayout.allowFreeText).
    // Everything else attached above (occurrences, full value-constraint
    // union, semantic bindings) is inspector-only.
    function flagFreeText(node: FormElementLayout): void {
      const path = node.binding?.path;
      const constraintField = path ? constraintFieldsByPath.get(path) : undefined;
      if (constraintField) {
        const hasCodedText = constraintField.valueConstraints.some((c) => c.rmType === 'DV_CODED_TEXT');
        const hasFreeText = constraintField.valueConstraints.some((c) => c.rmType === 'DV_TEXT');
        if (hasCodedText && hasFreeText) node.allowFreeText = true;
        // Default widget (architecture doc section 19): only ever a
        // PRESENTATION choice on top of the exact same `type: 'input-
        // select'`/`options` this node already had - never changes what RM
        // type/value the field actually binds to or writes. Skipped once a
        // designer has explicitly chosen a uiElement (never true at fresh-
        // parse time, but this function is also called by
        // apply_template_to_form's regeneration - defensive all the same).
        if (node.type === 'input-select' && !node.uiElement) {
          const suggestion = deriveDefaultWidget({ valueConstraints: constraintField.valueConstraints, occurrences: constraintField.occurrences });
          if (suggestion.widget === 'radio') node.uiElement = 'RadioButtons';
          else if (suggestion.widget === 'coded-choice-with-other') node.uiElement = 'CodedWithOther';
          else if (suggestion.widget === 'autocomplete') node.uiElement = 'Autocomplete';
        }
      }
      node.children?.forEach(flagFreeText);
    }
    layoutChildren.forEach(flagFreeText);
  } catch (error) {
    console.warn('[webTemplateParser] OPT constraint model enrichment failed (non-fatal, import continues without it)', JSON.stringify(errorOrigin(error)));
  }

  return {
    templateId,
    alias,
    fields,
    layout: {
      type: 'form',
      children: [
        {
          type: 'container',
          children: layoutChildren
        }
      ]
    }
  };
}
