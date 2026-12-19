/** openEHR FLAT-composition codec: writes a CanonicalForm's session values
 * into EHRbase's FLAT key space and reads them back out. */

import type { CanonicalForm, CodeMappingConfig, FormSessionValues, ProportionKind } from 'core';
import { countMagnitude, proportionParts } from '../rmNumeric';
import { fieldBinding, indexFlatPaths } from '../webTemplate/binding';
import { buildOpenEhrPathMap, resolveOpenEhrPath, type OpenEhrPathMapping } from '../webTemplate/pathIndex';

export interface OpenEhrCompositionContext {
  language?: string;
  territory?: string;
  time?: string;
  composerName?: string;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function indexedPath(path: string, index: number | undefined): string {
  return index === undefined ? path : `${path}:${index}`;
}

const STRUCTURAL_RM_TYPES = new Set([
  'ACTIVITY', 'CLUSTER', 'SECTION', 'COMPOSITION', 'INSTRUCTION',
  'OBSERVATION', 'EVALUATION', 'ACTION', 'ADMIN_ENTRY', 'EVENT_CONTEXT',
  'HISTORY', 'EVENT', 'POINT_EVENT', 'INTERVAL_EVENT', 'ITEM_TREE',
  'ITEM_LIST', 'ITEM_TABLE', 'ITEM_SINGLE', 'ITEM_STRUCTURE', 'ELEMENT',
  'PARTY_PROXY', 'PARTY_IDENTIFIED', 'PARTY_RELATED', 'PARTY_SELF',
]);

/** RM data_types.text 5.2.2 (TERM_MAPPING): `match` is a `char` constrained
 * to exactly these four values ('>' broader, '=' equivalent, '<' narrower,
 * '?' unknown) - confirmed against the current openEHR RM Data Types spec
 * while validating this file against it (2026-09-02). Mirrored in
 * canonicalComposition.ts's own normalizedTermMappingMatch, kept in sync by
 * inspection since the two files deliberately don't share code (see
 * setFlatValue's own top comment for why). */
const VALID_TERM_MAPPING_MATCH = new Set(['>', '=', '<', '?']);

/** Shared by both codeMappings.enabled branches below (a DV_TEXT-bound field,
 * and - see the DV_CODED_TEXT branch's own comment - the "HIP converter is
 * king" DV_CODED_TEXT-bound one) so the `_mapping:N` FLAT convention can't
 * drift between them. Mirrors canonicalComposition.ts's buildTermMappings
 * for the same reason that file gives: real example compositions for this
 * use only ever carry {match, target: {terminology_id, code_string}}.
 *
 * Corrected 2026-09-05 (live read-path bug investigation, medication_item_name
 * on vg_medicationstatement.v1.1.0): the previous guess here - `mappings/N`,
 * no leading underscore, slash before the index - was itself never verified
 * against a real EHRbase GET, only checked not to be REJECTED on write
 * (distinguishing it from the `_mappings/N` guess before it, which was
 * rejected wholesale with "Could not consume Parts" - see git history). A
 * live AQL readback of a composition actually committed with a populated
 * `mappings` list (via canonicalComposition.ts's buildLeafDvValue, the path
 * every real submission of a codeMappings.enabled field takes - see
 * ehrbaseDataProvider.ts's `needsCanonicalComposition`) shows EHRbase's own
 * FLAT rendering is `<path>/_mapping:N/...` - singular, underscore-prefixed,
 * colon-indexed, the same `name:index` shape every other repeating FLAT
 * attribute uses (e.g. `any_event:0`), not `mappings/N`. The underscore
 * being present despite `mappings` being a genuine value-bearing RM
 * attribute (data_types.text 5.2.1: DV_TEXT.mappings: List<TERM_MAPPING>,
 * inherited by DV_CODED_TEXT) rather than a LOCATABLE meta-attribute is an
 * EHRbase FLAT-projection implementation detail, not something derivable
 * from the RM spec - only confirmed by this live example. readCodeMappings
 * below is the counterpart read, kept in sync with this on purpose. */
function writeCodeMappingsFlat(output: Record<string, unknown>, key: string, text: unknown, mappings: unknown): boolean {
  if (isEmpty(text)) return false;
  output[key] = text;
  (Array.isArray(mappings) ? mappings : []).forEach((entry, mappingIndex) => {
    if (!isRecord(entry) || isEmpty(entry.terminologyId) || isEmpty(entry.code)) return;
    const prefix = `${key}/_mapping:${mappingIndex}`;
    output[`${prefix}|match`] = typeof entry.match === 'string' && VALID_TERM_MAPPING_MATCH.has(entry.match) ? entry.match : '=';
    output[`${prefix}/target|code`] = entry.code;
    output[`${prefix}/target|terminology`] = entry.terminologyId;
  });
  return true;
}

function setFlatValue(output: Record<string, unknown>, path: string, binding: FieldBinding, value: unknown, index?: number): void {
  const { rmType } = binding;
  if (isEmpty(value) || (rmType && STRUCTURAL_RM_TYPES.has(rmType))) return;
  const key = indexedPath(path, index);
  const source = isRecord(value) ? value : undefined;
  if (rmType === 'DV_QUANTITY') {
    const magnitude = source?.magnitude ?? value;
    if (!isEmpty(magnitude)) output[`${key}|magnitude`] = typeof magnitude === 'string' && magnitude.trim() ? Number(magnitude) : magnitude;
    if (!isEmpty(source?.unit)) output[`${key}|unit`] = source?.unit;
    return;
  }
  if (rmType === 'DV_COUNT') {
    output[key] = countMagnitude(value, path);
    return;
  }
  if (rmType === 'DV_PROPORTION') {
    const { numerator, denominator, type } = proportionParts(value, path, binding.proportionType, binding.proportionKinds);
    output[`${key}|numerator`] = numerator;
    output[`${key}|denominator`] = denominator;
    output[`${key}|type`] = type;
    return;
  }
  if (rmType === 'DV_INTERVAL<DV_QUANTITY>') {
    // Had no branch at all before this - see canonicalComposition.ts's
    // buildLeafDvValue DV_INTERVAL<DV_QUANTITY> branch for the full
    // "this was a total gap" writeup (P0.1 audit, 2026-09-05, confirmed
    // live on "Medikationsabgleich"'s dose-range fields). Unlike
    // DV_QUANTITY's `|magnitude`/`|unit` (bare suffixes on the same key),
    // `lower`/`upper` are real nested paths in the archetype's own aqlPath
    // (confirmed against the real WebTemplate: ".../value/lower",
    // ".../value/upper") - each itself a full DV_QUANTITY, so this writes
    // TWO path segments deep: `key/lower|magnitude`, not `key|lower_magnitude`.
    // An open-ended interval (only one bound given) simply omits that
    // bound's two keys entirely - EHRbase's FLAT format has no explicit
    // way to state lower_unbounded/upper_unbounded (unlike the canonical/
    // structured path, which does), so this can't be round-tripped through
    // FLAT with full fidelity; only the structured Contribution path
    // (canonicalComposition.ts) can. Real submissions in this app go
    // through THAT path for compound types already (see this file's own
    // module comment on codeMappings/FLAT), so this branch mainly matters
    // for the draft-autosave FLAT path, same caveat already documented for
    // codeMappings' own writeCodeMappingsFlat.
    if (!isEmpty(source?.lower)) {
      const lower = isRecord(source?.lower) ? source.lower : undefined;
      const magnitude = lower?.magnitude ?? source?.lower;
      if (!isEmpty(magnitude)) output[`${key}/lower|magnitude`] = typeof magnitude === 'string' && magnitude.trim() ? Number(magnitude) : magnitude;
      if (!isEmpty(lower?.unit)) output[`${key}/lower|unit`] = lower?.unit;
    }
    if (!isEmpty(source?.upper)) {
      const upper = isRecord(source?.upper) ? source.upper : undefined;
      const magnitude = upper?.magnitude ?? source?.upper;
      if (!isEmpty(magnitude)) output[`${key}/upper|magnitude`] = typeof magnitude === 'string' && magnitude.trim() ? Number(magnitude) : magnitude;
      if (!isEmpty(upper?.unit)) output[`${key}/upper|unit`] = upper?.unit;
    }
    return;
  }
  if (rmType === 'DV_IDENTIFIER') {
    // DV_IDENTIFIER (RM: id 1..1, issuer/assigner/type each 0..1, invariant
    // "not id.is_empty") was falling through to the generic `output[key] =
    // value` branch at the bottom of this function, writing a bare string
    // to the plain path with no `|id` suffix at all - not a valid FLAT
    // representation of any DV_IDENTIFIER attribute, since `id` (like
    // DV_QUANTITY's `magnitude`/`unit` above) is always a suffixed sibling
    // key, never the bare path itself. No form binds this rmType to
    // anything richer than a single free-text "id" field today (see
    // "Verordnungs-ID" on "Medikamentengabe (eMAR-Eintrag)"), so `value` is
    // normally just that string - but source?.issuer/assigner/type are
    // still honored if a future field ever supplies them, rather than
    // silently dropping them like the old fallback did for everything.
    const id = source?.id ?? value;
    if (!isEmpty(id)) output[`${key}|id`] = id;
    if (!isEmpty(source?.issuer)) output[`${key}|issuer`] = source?.issuer;
    if (!isEmpty(source?.assigner)) output[`${key}|assigner`] = source?.assigner;
    if (!isEmpty(source?.type)) output[`${key}|type`] = source?.type;
    return;
  }
  if (rmType === 'DV_CODED_TEXT' || rmType === 'CODE_PHRASE' || rmType === 'DV_ORDINAL') {
    // DV_ORDINAL best-effort note: RM-wise this is {value: Integer, symbol:
    // DV_CODED_TEXT} - a strictly richer structure than a plain
    // DV_CODED_TEXT. Reusing this branch's |code/|value/|terminology write
    // for it is a hypothesis, not a confirmed convention: no real
    // WebTemplate example in this system has a populated DV_ORDINAL option
    // list to test the FLAT wire format against (see
    // docs/features/rm-type-spec-conformance.md). The reasoning: the
    // value<->symbol pairing is entirely archetype-fixed per option (same
    // as a DV_CODED_TEXT dropdown, where only the chosen code is ever
    // submitted, never the full option metadata) - so EHRbase plausibly
    // resolves the ordinal integer server-side from the code alone, the
    // same way it already resolves everything else about a DV_CODED_TEXT
    // option from its own WebTemplate value set. buildLeafDvValue's
    // DV_ORDINAL branch (canonicalComposition.ts) is the one actually
    // exercised on a real browser submission - correct there with higher
    // confidence, matching the RM spec's unambiguous {value, symbol} shape
    // directly rather than reusing this FLAT hypothesis.
    // codeMappings.enabled on a DV_CODED_TEXT-bound field must be checked
    // BEFORE the generic CODE_PHRASE handling below, not after - this
    // branch used to live further down as a separate `if`, which a
    // DV_CODED_TEXT-typed field's `return` above always skipped entirely
    // (confirmed live: "Diagnose"/diagnose_name - DV_CODED_TEXT + codeMappings
    // - never took this path at all, so its free-text diagnosis name was
    // instead written into `|code`, an RM-invalid "local" code_string that's
    // actually a sentence, which EHRbase rejected wholesale). Matches
    // buildLeafDvValue's already-correct precedence in canonicalComposition.ts
    // (see its own comment for why this dual-encoding exists at all).
    if (binding.codeMappings?.enabled && source) {
      writeCodeMappingsFlat(output, key, source.value, source.mappings);
      return;
    }
    const code = source?.code ?? source?.value ?? value;
    const option = binding.options?.find((candidate) => candidate.value === String(code));
    // A DV_CODED_TEXT|DV_TEXT union field (binding.allowFreeText, from the
    // OPT constraint model) whose value doesn't match any known option is
    // the free-text alternative being used, not a coded selection that
    // happens to be missing metadata - writing it into `code_string` would
    // be RM-invalid (a "local" terminology code that's actually a
    // sentence). Fall through to the plain DV_TEXT convention instead.
    if (!option && binding.allowFreeText) {
      if (!isEmpty(code)) output[key] = code;
      return;
    }
    // EHRbase requires the full CODE_PHRASE for a DV_CODED_TEXT. Old form
    // sessions keep only the selected option value, so enrich it from the
    // form's option metadata and use the openEHR local terminology by default.
    // option?.rmValue (the archetype's original/default-language term text)
    // must win over option?.text (the UI's preferred-language display text,
    // German-first) - EHRbase's FLAT-composition validator checks
    // DV_CODED_TEXT.value against the former regardless of UI language. See
    // CodedTextOption's rmValue doc comment for the live bug this fixes.
    const displayValue = source?.value ?? source?.text ?? source?.label ?? option?.rmValue ?? option?.text ?? code;
    const terminology = source?.terminology ?? source?.terminologyId ?? option?.terminology ?? 'local';
    if (!isEmpty(code)) {
      output[`${key}|code`] = code;
      output[`${key}|value`] = displayValue;
      output[`${key}|terminology`] = terminology;
    }
    return;
  }
  if (binding.codeMappings?.enabled && source) {
    // EHRbase FLAT format's convention for a LOCATABLE's non-value
    // structural attributes (TERM_MAPPING among them) is an underscore-
    // prefixed segment - `_mappings` here, mirroring the same convention
    // documented for e.g. `_uid`/`_name`. Unverified against a live
    // EHRbase instance for this specific attribute (this app's own FLAT
    // submit path had no prior mappings usage to confirm against) -
    // canonicalComposition.ts's nested-RM-JSON path (used for the
    // Contribution/atomic-commit flow) is the one built directly against
    // the user's own confirmed-real example composition and is the
    // higher-confidence path of the two.
    writeCodeMappingsFlat(output, key, source.value, source.mappings);
    return;
  }
  output[key] = value;
}

interface CodedTextOption {
  value: string;
  /** Display text (UI's preferred language) - never write this into
   * DV_CODED_TEXT.value, see rmValue. */
  text?: string;
  /** The archetype's original/default-language term text - what EHRbase's
   * FLAT-composition validator checks DV_CODED_TEXT.value against. Falls
   * back to `text` when absent (an English-default template with no
   * separate translation, or an older Form Section saved before this field
   * existed - see setFlatValue's DV_CODED_TEXT branch). */
  rmValue?: string;
  terminology?: string;
}

interface FieldBinding {
  path?: string;
  rmType?: string;
  flatPath?: string;
  options?: CodedTextOption[];
  codeMappings?: CodeMappingConfig;
  /** See FormElementLayout.allowFreeText (core/canonical) - must be read
   * together with `options` wherever a DV_CODED_TEXT value is written, or a
   * free-text value would silently get forced into a bogus `code_string`
   * instead of falling back to DV_TEXT (see setFlatValue's DV_CODED_TEXT
   * branch). */
  allowFreeText?: boolean;
  /** The id of the nearest enclosing `repeatable: true` container, if any -
   * mirrors core/form-runtime's own `repeatableGroupId` derivation exactly
   * (a repeatable container's own id, inherited by every descendant until
   * another repeatable container is entered). A hand-authored repeatable
   * *group* container typically has no `.binding` of its own (e.g. a
   * Laborpanel's `laboratory_analyte_result` container carries
   * `repeatMin`/`repeatMax`/`repeatable` but no binding at all) - this
   * per-member marker is what lets toOpenEhrFlatComposition recognise
   * `values[groupId]` as a group's row array instead of silently dropping it
   * as an unbound field.
   *
   * A *generated* repeatable container (webTemplateParser's
   * containerBinding()) DOES carry its own binding, pointing at the
   * repeating archetype node itself - collectFieldBindings keeps that in a
   * separate `groupBindings` map (see below), not here, precisely so this
   * per-member detection keeps working unchanged for either shape. */
  repeatableGroupId?: string;
  /** See FormElementLayout.proportionType (core/canonical) - only ever set
   * for a DV_PROPORTION-bound field. */
  proportionType?: ProportionKind;
  proportionKinds?: ProportionKind[];
}

interface CollectedBindings {
  /** Per-member/leaf-field bindings, keyed by field id - never contains a
   * repeatable group's own container id (see `groupBindings` for that). */
  layoutBindings: Map<string, FieldBinding>;
  /** Every repeatable container's own id, whether or not it carries a
   * binding - the authoritative "is this key in `values` a group?" check.
   * Determining this from `layoutBindings`' absence (the previous approach)
   * broke the moment a container DID have a binding, which is exactly what
   * webTemplateParser's generator always emits (containerBinding()) - a
   * generated Form Section's repeatable groups were silently dropped the
   * same way hand-authored ones used to be, just via the opposite root
   * cause (binding present, not absent). */
  repeatableGroupIds: Set<string>;
  /** A repeatable container's OWN binding, when it has one (generated forms
   * only - hand-authored ones typically omit it). Kept separate from
   * `layoutBindings` so the plain per-field loop never mistakes a group's
   * row array for one leaf field's value, and used to anchor the FLAT `:N`
   * index precisely at the archetype's own repeating node instead of
   * reverse-engineering it from members' common path prefix. */
  groupBindings: Map<string, FieldBinding>;
  parents: Map<string, string | undefined>;
}

function collectFieldBindings(definition: CanonicalForm, pathMap?: Map<string, OpenEhrPathMapping>): CollectedBindings {
  const layoutBindings = new Map<string, FieldBinding>();
  const repeatableGroupIds = new Set<string>();
  const parents = new Map<string, string | undefined>();
  const groupBindings = new Map<string, FieldBinding>();
  const aqlByFlat = pathMap && indexFlatPaths(pathMap);
  // repeatableGroupId threading mirrors core/form-runtime/index.ts's own
  // `walk()` exactly: a `container` node with `repeatable: true` and an id
  // becomes the group id for itself and every descendant, until another
  // repeatable container is entered - not just direct children, since a
  // group's members here sit two levels deeper (container > row > column >
  // field), matching every real repeatable-group form in this app.
  function walk(node: CanonicalForm['layout'], repeatableGroupId?: string): void {
    const nodeType = (node as unknown as Record<string, unknown>).type;
    // A webTemplateParser-generated field (i.e. most real fields in this
    // app - confirmed live across every field on "Medikationsabgleich")
    // only ever carries `.name`, never a separate `.id` - the same id/name
    // ambiguity already fixed elsewhere for form-scripting/form-runtime
    // (see core/form-runtime's and form-scripting's own `node.id ||
    // node.name` helpers, and openehr-engine/metadata.ts's identical one).
    // This function used bare `node.id` only, so it silently registered
    // ZERO layoutBindings for such a field - every one of them was actually
    // reaching EHRbase only via the separate top-level `definition.bindings`
    // fallback loop further down, which happens to carry a matching entry
    // for auto-generated fields. A newly hand-inserted field (added to the
    // layout only, the more natural place to add one) had no such legacy
    // entry and its value silently vanished at submission with no error -
    // found live 2026-09-05 testing the new DV_INTERVAL<DV_QUANTITY>
    // "Dosisbereich" field, which validated and "submitted" successfully
    // while the archetype's whole CLUSTER.dosage.v2 was silently dropped
    // from the actual composition. Fixed at the root instead of only
    // working around it by also adding a bindings-map entry, since the
    // underlying gap affects every field on every form the same way.
    const fieldId = node.id || node.name;
    const isRepeatableContainer = nodeType === 'container' && (node as unknown as Record<string, unknown>).repeatable === true && Boolean(fieldId);
    const childGroupId = isRepeatableContainer ? fieldId : repeatableGroupId;
    const { binding } = fieldBinding(node, definition.bindings);
    const rawOptions = (node as unknown as Record<string, unknown>).options;
    const options = Array.isArray(rawOptions)
      ? rawOptions.flatMap((option): CodedTextOption[] => {
        if (!isRecord(option) || !text(option.value)) return [];
        const value = text(option.value)!;
        const optionText = text(option.text) || text(option.label);
        const rmValue = text(option.rmValue);
        const terminology = text(option.terminology) || text(option.terminologyId);
        return [{
          value,
          ...(optionText ? { text: optionText } : {}),
          ...(rmValue ? { rmValue } : {}),
          ...(terminology ? { terminology } : {}),
        }];
      })
      : undefined;
    const codeMappings = node.codeMappings?.enabled ? node.codeMappings : undefined;
    const allowFreeText = (node as unknown as Record<string, unknown>).allowFreeText === true;
    // Unlike input-quantity's unit (a runtime/user choice, never needed at
    // write time - see setFlatValue's DV_QUANTITY branch, which only ever
    // reads the value's own `unit`), a DV_PROPORTION's type is archetype-
    // fixed and must be known at write time even when the runtime value
    // only supplies `numerator` (a 'percent'/'unitary' field's implied
    // denominator - see setFlatValue's DV_PROPORTION branch).
    const proportionType = text((node as unknown as Record<string, unknown>).proportionType);
    if (isRepeatableContainer && fieldId) {
      if (parents.has(fieldId)) throw new Error(`Duplicate repeatable group: ${fieldId}`);
      parents.set(fieldId, repeatableGroupId);
      repeatableGroupIds.add(fieldId);
      if (binding) groupBindings.set(fieldId, binding);
    } else if (fieldId && binding) {
      const aql = binding.path || (binding.flatPath && aqlByFlat?.get(binding.flatPath));
      const mapping = templateMapping(aql ? { ...binding, path: aql } : binding, pathMap);
      layoutBindings.set(fieldId, {
        ...binding,
        ...(mapping?.proportionKinds && { proportionKinds: mapping.proportionKinds }),
        ...(options?.length ? { options } : {}),
        ...(codeMappings ? { codeMappings } : {}),
        ...(allowFreeText ? { allowFreeText } : {}),
        ...(proportionType ? { proportionType: proportionType as 'ratio' | 'unitary' | 'percent' | 'fraction' | 'integer_fraction' } : {}),
        // The group container's own id never applies to itself as a member -
        // only to its descendants (repeatableGroupId, not childGroupId).
        ...(repeatableGroupId ? { repeatableGroupId } : {}),
      });
    }
    node.children?.forEach((child) => walk(child, childGroupId));
  }
  walk(definition.layout);
  return { layoutBindings, repeatableGroupIds, groupBindings, parents };
}

function templateMapping(binding: FieldBinding, pathMap?: Map<string, OpenEhrPathMapping>) {
  return resolveOpenEhrPath(binding.path ? pathMap?.get(binding.path) : undefined, binding);
}

function resolveFlatPath(binding: FieldBinding, pathMap?: Map<string, OpenEhrPathMapping>): string | undefined {
  return templateMapping(binding, pathMap)?.flatPath || text(binding.flatPath) || text(binding.path);
}

/** Inserts `:index` right after a repeating group's own path segment (its
 * literal id, e.g. "laboratory_analyte_result") - the openEHR FLAT
 * convention for a repeating structural node's occurrence index, confirmed
 * against readFlatValue's own reader (its regex already accepts `:\d+`
 * after ANY segment, generically, to support exactly this). Writing the
 * index at the END of the path instead (indexedPath's plain convention,
 * correct for a simple repeating LEAF field) would misplace it past the
 * leaf - `.../laboratory_analyte_result/analyte_name:0` isn't a group
 * repetition EHRbase's FLAT parser recognises, it's nonsense.
 *
 * The group's own structural path segment is NOT derivable from the
 * groupId string itself - groupId is the form's UI-level field id (e.g.
 * "laboratory_analyte_result"), while flatPath is built from the openEHR
 * archetype's own node ids (e.g. ".../items[CLUSTER.laboratory_test_analyte]
 * /items[at0024]") and has no reason to contain the UI id as a literal
 * substring (an earlier version of this function assumed it did, via
 * `flatPath.indexOf('/${groupId}/')`, and silently never matched on any
 * real form - confirmed live, this is why the first fix attempt still
 * produced `undefined` for every indexed lookup). Instead the insertion
 * point is derived structurally: the longest common path prefix shared by
 * every member field's flatPath is exactly the group's own repeating
 * segment, since sibling members diverge only in their leaf-level archetype
 * code (`items[at0024]` vs `items[at0001]` etc.) after that point. */
function commonPathPrefix(paths: string[]): string {
  const segmentsList = paths.filter((path) => path.length > 0).map((path) => path.split('/'));
  const first = segmentsList[0];
  if (!first) return '';
  let end = first.length;
  for (let i = 1; i < segmentsList.length; i++) {
    const segs = segmentsList[i] ?? [];
    let j = 0;
    while (j < end && j < segs.length && segs[j] === first[j]) j++;
    end = j;
  }
  // A single-member group (or, degenerately, members that share an
  // identical path) makes the "common prefix" the whole path, which would
  // place the index inside the leaf's own segment rather than the group's.
  // Back off one segment so it lands on the group's structural node instead.
  if (end === first.length && segmentsList.every((segs) => segs.length === first.length && segs.every((seg, i) => seg === first[i]))) {
    end = Math.max(0, end - 1);
  }
  return first.slice(0, end).join('/');
}

interface Group {
  id: string;
  prefix: string;
  fields: Array<{ id: string; path: string; binding: FieldBinding }>;
  children: Group[];
}

// Use the same structural anchors in both directions. A nested group
// contributes its own prefix when inferring an unbound parent's path.
function groupsFor(bindings: CollectedBindings, pathMap?: Map<string, OpenEhrPathMapping>, parent?: string): Group[] {
  const groups: Group[] = [];
  for (const [id, parentId] of bindings.parents) {
    if (parentId !== parent) continue;
    const children = groupsFor(bindings, pathMap, id);
    const fields: Group['fields'] = [];
    for (const [key, binding] of bindings.layoutBindings) {
      if (binding.repeatableGroupId !== id) continue;
      const path = resolveFlatPath(binding, pathMap);
      if (path) fields.push({ id: key, binding, path });
    }
    const paths = [...fields.map(field => field.path), ...children.map(child => child.prefix)];
    if (!paths.length) continue;
    const own = bindings.groupBindings.get(id);
    const prefix = (own && resolveFlatPath(own, pathMap)) || commonPathPrefix(paths);
    if (!prefix || paths.some(path => !path.startsWith(prefix + '/'))) {
      throw new Error(`Inconsistent FLAT paths for repeatable group ${id}`);
    }
    groups.push({ id, prefix, fields, children });
  }
  return groups;
}

function writeGroups(flat: UnknownRecord, scope: UnknownRecord, groups: Group[], qualify = (path: string) => path): void {
  for (const group of groups) {
    const rows = scope[group.id];
    if (!Array.isArray(rows)) continue;
    rows.forEach((row, index) => {
      if (!isRecord(row)) return;
      const indexed = (path: string) => qualify(group.prefix + ':' + index + path.slice(group.prefix.length));
      for (const field of group.fields) {
        const value = row[field.id];
        const path = indexed(field.path);
        if (Array.isArray(value)) value.forEach((item, i) => setFlatValue(flat, path, field.binding, item, i));
        else setFlatValue(flat, path, field.binding, value);
      }
      writeGroups(flat, row, group.children, indexed);
    });
  }
}

export function toOpenEhrFlatComposition(definition: CanonicalForm, values: FormSessionValues, context: OpenEhrCompositionContext = {}, webTemplateTree?: unknown): Record<string, unknown> {
  const templateId = definition.sourceTemplates[0]?.id;
  const flat: Record<string, unknown> = {
    'ctx/language': context.language || 'en',
    'ctx/territory': context.territory || 'DE',
    'ctx/time': context.time || new Date().toISOString(),
    'ctx/composer_name': context.composerName || 'Form Builder',
    ...(templateId ? { 'ctx/template_id': templateId } : {}),
  };
  const pathMap = webTemplateTree === undefined ? undefined : buildOpenEhrPathMap(webTemplateTree);
  const bindings = collectFieldBindings(definition, pathMap);
  const { layoutBindings, repeatableGroupIds } = bindings;
  const processed = new Set<string>();
  writeGroups(flat, values, groupsFor(bindings, pathMap));
  for (const [fieldId, value] of Object.entries(values)) {
    if (repeatableGroupIds.has(fieldId)) continue;
    const binding = layoutBindings.get(fieldId);
    const flatPath = binding && resolveFlatPath(binding, pathMap);
    if (!binding || binding.repeatableGroupId || !flatPath) continue;
    if (Array.isArray(value)) value.forEach((entry, index) => setFlatValue(flat, flatPath, binding, entry, index));
    else setFlatValue(flat, flatPath, binding, value);
    processed.add(flatPath);
  }
  for (const [fieldId, value] of Object.entries(values)) {
    if (layoutBindings.has(fieldId) || repeatableGroupIds.has(fieldId)) continue;
    const binding = definition.bindings[fieldId]?.openehr;
    const flatPath = binding && resolveFlatPath(binding, pathMap);
    if (!binding || !flatPath || processed.has(flatPath)) continue;
    if (Array.isArray(value)) value.forEach((entry, index) => setFlatValue(flat, flatPath, binding, entry, index));
    else setFlatValue(flat, flatPath, binding, value);
    processed.add(flatPath);
  }
  return flat;
}

/** Escapes `path` for embedding in a RegExp, AND makes every internal `/`
 * tolerant of an optional `:N` occurrence-index immediately before it (e.g.
 * `any_event/foo` also matches `any_event:0/foo`) - shared by readFlatValue
 * and readCodeMappings so an ancestor's own repeat index (any_event, a
 * repeatable group's own structural node, ...) never has to be known ahead
 * of time to find a field nested underneath it. */
function escapeFlatPathForMatching(path: string): string {
  return path.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&').replace(/\\\//g, '(?::\\d+)?/');
}

/** DV_INTERVAL<DV_QUANTITY>'s own read - split out from the main
 * readFlatValue body below because its FLAT keys have an extra `/lower` or
 * `/upper` path SEGMENT after the field's own base path (confirmed against
 * the real WebTemplate's own aqlPath convention: ".../value/lower",
 * ".../value/upper" - see setFlatValue's sibling comment), which the
 * generic matcher there (only tolerant of a trailing `:N` then `|suffix`,
 * never an extra `/segment`) can't express without risking a regression to
 * every other rmType's already-hardened matching. An open-ended interval
 * (only one bound ever written - see setFlatValue) correctly reconstructs
 * with only that one key present; returns undefined only when NEITHER
 * bound is present at all, matching setFlatValue's own "write nothing for
 * an entirely empty interval" behavior. Not repeat-aware (always returns a
 * single object, never an array of them) - fine for every real interval
 * field in this system today (all three on "Medikationsabgleich" are
 * min:1/max:1, non-repeating), but a genuinely repeatable
 * DV_INTERVAL<DV_QUANTITY> field would need this extended, same as the
 * generic path below already is for isGroupMember. */
function readIntervalQuantityFlatValue(flat: Record<string, unknown>, path: string): { lower?: { magnitude: unknown; unit?: unknown }; upper?: { magnitude: unknown; unit?: unknown } } | undefined {
  const escaped = escapeFlatPathForMatching(path);
  const result: { lower?: { magnitude: unknown; unit?: unknown }; upper?: { magnitude: unknown; unit?: unknown } } = {};
  for (const bound of ['lower', 'upper'] as const) {
    const matcher = new RegExp(`^${escaped}(?::\\d+)?/${bound}\\|magnitude$`);
    const magnitudeKey = Object.keys(flat).find((key) => matcher.test(key));
    if (!magnitudeKey) continue;
    result[bound] = { magnitude: flat[magnitudeKey], unit: flat[magnitudeKey.replace('|magnitude', '|unit')] };
  }
  return result.lower || result.upper ? result : undefined;
}

function readFlatValue(flat: Record<string, unknown>, path: string, rmType?: string, codeMappingsEnabled?: boolean): unknown {
  if (rmType === 'DV_INTERVAL<DV_QUANTITY>') return readIntervalQuantityFlatValue(flat, path);
  const escaped = escapeFlatPathForMatching(path);
  const matcher = new RegExp(`^${escaped}(?::\\d+)?(?:\\|.*)?$`);
  const matches = Object.keys(flat).filter((key) => matcher.test(key));
  if (matches.length === 0) return undefined;
  const values: unknown[] = [];
  for (const key of matches) {
    // Structural indices belong to enclosing groups or events. Only a
    // trailing occurrence index repeats the leaf itself.
    const trailing = key.match(/:(\d+)(?:\|.*)?$/);
    let value: unknown;
    if (rmType === 'DV_QUANTITY') {
      if (!key.endsWith('|magnitude')) continue;
      value = { magnitude: flat[key], unit: flat[key.replace('|magnitude', '|unit')] };
    } else if (rmType === 'DV_COUNT') {
      if (key.includes('|') && !key.endsWith('|magnitude')) continue;
      value = flat[key];
    } else if (rmType === 'DV_PROPORTION') {
      // Counterpart read for setFlatValue's DV_PROPORTION branch. Always
      // reconstructs both numerator and denominator when both are present
      // in the flat data (mirrors DV_QUANTITY's {magnitude, unit} above) -
      // even for a 'percent'/'unitary' field whose single-field widget
      // never asks the user for a denominator, the value it wrote still
      // has one (implied at write time), and prefilling should show the
      // real committed value, not silently drop it back to numerator-only.
      if (!key.endsWith('|numerator')) continue;
      const denominator = flat[key.replace('|numerator', '|denominator')];
      value = isEmpty(denominator) ? { numerator: flat[key] } : { numerator: flat[key], denominator };
    } else if (rmType === 'DV_IDENTIFIER') {
      // Counterpart read for setFlatValue's DV_IDENTIFIER branch. Updated
      // 2026-09-05 (P0.1 audit) alongside adding the real input-identifier
      // widget, which reads/writes the full {id, issuer?, assigner?, type?}
      // shape - but this rmType-keyed dispatch has no way to tell "a field
      // rendered as the new input-identifier widget" apart from "the
      // pre-existing 'Verordnungs-ID' field on 'Medikamentengabe
      // (eMAR-Eintrag)', which is bound to this same DV_IDENTIFIER rmType
      // but rendered as plain input-text and has always read/written a bare
      // id string" (see setFlatValue's own DV_IDENTIFIER comment - both
      // fields share this ONE read function purely by rmType). Returning an
      // object unconditionally would silently break that existing field's
      // reload (String({id:'x'}) renders "[object Object]" in a plain text
      // input). Only build the richer object when issuer/assigner/type
      // actually carry data - the id-only case (both fields' actual
      // real-world usage today) stays a bare string either way, so neither
      // field's contract changes; input-identifier's own validateOne/widget
      // code normalizes a bare string the same as `{id: string}`.
      if (!key.endsWith('|id')) continue;
      const base = key.slice(0, -'|id'.length);
      const issuer = flat[`${base}|issuer`];
      const assigner = flat[`${base}|assigner`];
      const type = flat[`${base}|type`];
      value = (isEmpty(issuer) && isEmpty(assigner) && isEmpty(type))
        ? flat[key]
        : {
          id: flat[key],
          ...(isEmpty(issuer) ? {} : { issuer }),
          ...(isEmpty(assigner) ? {} : { assigner }),
          ...(isEmpty(type) ? {} : { type }),
        };
    } else if (rmType === 'DV_CODED_TEXT' || rmType === 'CODE_PHRASE' || rmType === 'DV_ORDINAL') {
      // A fixed-options DV_CODED_TEXT select's runtime value IS the code
      // (matched against field.options[].value), so |code correctly wins
      // there whenever both siblings exist - true for DV_ORDINAL too (its
      // codeMappingsEnabled is always undefined, so this always falls to
      // the |code branch below; see setFlatValue's DV_ORDINAL comment for
      // the FLAT-convention caveat this read side shares). A
      // codeMappings.enabled field is
      // the opposite case: rmType is still reported as DV_CODED_TEXT (it's
      // written to the RM as one, defining_code and all - see
      // buildLeafDvValue), but the field's own runtime semantic is "free
      // text with an optional code annotation" (see unwrapCodeMappedValue,
      // core/form-runtime) - readOne below wraps this into {value,
      // mappings}, and `value` must be the human-readable text, not the
      // code, or prefilling from a patient's own previously-submitted data
      // silently swaps a diagnosis name for its ICD code in the visible
      // field. Confirmed live (2026-09-02): re-prefilling "Kodierte
      // Diagnose" from a "Diagnose (Basis)" submission of "Arterielle
      // Hypertonie" (mapped to ICD I10) showed "I10" in the Diagnose text
      // field instead of the diagnosis name.
      if (codeMappingsEnabled) {
        if (key.endsWith('|value')) value = flat[key];
        else if (key.endsWith('|code') && !matches.includes(key.replace('|code', '|value'))) value = flat[key];
        else continue;
      } else if (key.endsWith('|code')) value = flat[key];
      else if (key.endsWith('|value') && !matches.includes(key.replace('|value', '|code'))) value = flat[key];
      else continue;
    } else {
      // A field bound as plain DV_TEXT (no |code/|value/|terminology
      // suffixes in our own write convention - see code-mappings-flat.
      // test.js) can still meet data on read that WAS committed as
      // DV_CODED_TEXT: this archetype's node is a genuine union type
      // (free text OR coded text - see coded-text-free-text-fallback.
      // test.js), and another form bound to the very same path chose the
      // coded alternative. EHRbase's FLAT rendering of that committed node
      // is then the ordinary DV_CODED_TEXT |value/|code/|terminology
      // triple, not a bare path. |code/|terminology never belong in a
      // plain-DV_TEXT runtime value - skip them and take |value (or the
      // bare, unsuffixed key for a genuinely plain DV_TEXT node) so the
      // human-readable text prefills either way. Confirmed live
      // (2026-09-02): "Kodierte Diagnose" (bound DV_TEXT, no codeMappings)
      // prefilling from "Diagnose (Basis)"'s DV_CODED_TEXT-bound
      // submission of "Arterielle Hypertonie" (ICD I10) showed "I10"
      // instead, because Object.keys() order put `|code` before `|value`
      // and this branch took whichever matched first.
      if (key.endsWith('|code') || key.endsWith('|terminology')) continue;
      value = flat[key];
    }
    if (!trailing) return value;
    values[Number(trailing[1])] = value;
  }
  return values.length > 0 ? values : undefined;
}

/** Reconstructs a codeMappings.enabled field's `_mapping:N` group of flat
 * keys (see writeCodeMappingsFlat) back into CodeMappingValue[] - the
 * counterpart read half of that write convention. Silently returns []
 * rather than throwing on a malformed/partial group (a `target|code` with
 * no matching `target|terminology`, say) - this is enrichment on top of
 * the field's own already-valid text value, never something that should
 * fail the whole read.
 *
 * Unlike the old `${path}/mappings/` plain-string-prefix check this
 * replaced, matching goes through the same ancestor-index-tolerant regex
 * readFlatValue uses (escapeFlatPathForMatching) - `path` itself never
 * contains a literal ancestor occurrence index (e.g. `any_event:0`), only
 * the real flat keys do, so a plain `startsWith` never matched a
 * codeMappings.enabled field nested under any repeating structural node.
 * Confirmed live (2026-09-05): medication_item_name sits under
 * `any_event:0`, so `_mapping:0`'s own key was
 * `.../any_event:0/medication_item_name/_mapping:0/target|code` - no
 * substring of that starts with the un-indexed `path` alone. Each match's
 * own literal prefix (ancestor index and all) is read directly off the
 * matched key, not reconstructed from `path` + index, so the follow-up
 * `|match`/`/target|...` lookups stay exact. */
function readCodeMappings(flat: Record<string, unknown>, path: string): Array<{ terminologyId: string; code: string; match?: string }> {
  const escaped = escapeFlatPathForMatching(path);
  const matcher = new RegExp(`^${escaped}(?::\\d+)?/_mapping:(\\d+)(?=[/|])`);
  const entryPrefixes = new Map<number, string>();
  for (const key of Object.keys(flat)) {
    const found = key.match(matcher);
    if (!found) continue;
    const index = Number(found[1]);
    if (!entryPrefixes.has(index)) entryPrefixes.set(index, key.slice(0, found[0].length));
  }
  return Array.from(entryPrefixes.entries()).sort(([a], [b]) => a - b).flatMap(([, entryPrefix]) => {
    const code = flat[`${entryPrefix}/target|code`];
    const terminologyId = flat[`${entryPrefix}/target|terminology`];
    if (isEmpty(code) || isEmpty(terminologyId)) return [];
    const match = flat[`${entryPrefix}|match`];
    return [{ terminologyId: String(terminologyId), code: String(code), ...(typeof match === 'string' && match ? { match } : {}) }];
  });
}

export function fromOpenEhrFlatComposition(definition: CanonicalForm, composition: Record<string, unknown>, webTemplateTree?: unknown): FormSessionValues {
  const values: FormSessionValues = {};
  const pathMap = webTemplateTree === undefined ? undefined : buildOpenEhrPathMap(webTemplateTree);
  const bindings = collectFieldBindings(definition, pathMap);
  const { layoutBindings } = bindings;
  const processedPaths = new Set<string>();
  function readOne(binding: FieldBinding, flatPath: string, source = composition): unknown {
    const value = readFlatValue(source, flatPath, binding.rmType, binding.codeMappings?.enabled);
    if (isEmpty(value) || !binding.codeMappings?.enabled) return value;
    const mappings = readCodeMappings(source, flatPath);
    return { value, ...(mappings.length > 0 ? { mappings } : {}) };
  }
  function readGroups(source: UnknownRecord, scope: UnknownRecord, groups: Group[]): void {
    for (const group of groups) {
      const byIndex = new Map<number, UnknownRecord>();
      const matcher = new RegExp('^' + escapeFlatPathForMatching(group.prefix) + '(?::([0-9]+))?(/.*)$');
      for (const [key, value] of Object.entries(source)) {
        const match = matcher.exec(key);
        if (!match) continue;
        const index = Number(match[1] ?? 0);
        const row = byIndex.get(index) ?? {};
        row[group.prefix + match[2]] = value;
        byIndex.set(index, row);
      }
      const rows: UnknownRecord[] = [];
      for (const [index, flatRow] of byIndex) {
        const row: UnknownRecord = {};
        for (const field of group.fields) {
          const value = readOne(field.binding, field.path, flatRow);
          if (!isEmpty(value)) row[field.id] = value;
        }
        readGroups(flatRow, row, group.children);
        if (Object.keys(row).length) rows[index] = row;
      }
      if (rows.length) scope[group.id] = rows;
    }
  }
  readGroups(composition, values, groupsFor(bindings, pathMap));
  for (const [fieldId, binding] of layoutBindings) {
    const flatPath = resolveFlatPath(binding, pathMap);
    if (flatPath) processedPaths.add(flatPath);
    if (binding.repeatableGroupId) continue;
    const value = flatPath ? readOne(binding, flatPath) : undefined;
    if (!isEmpty(value)) values[fieldId] = value;
  }
  for (const [fieldId, wrapped] of Object.entries(definition.bindings)) {
    if (layoutBindings.has(fieldId) || bindings.repeatableGroupIds.has(fieldId)) continue;
    const binding = wrapped.openehr;
    const flatPath = resolveFlatPath(binding, pathMap);
    if (flatPath && processedPaths.has(flatPath)) continue;
    const value = flatPath ? readOne(binding, flatPath) : undefined;
    if (!isEmpty(value)) values[fieldId] = value;
  }
  return values;
}
