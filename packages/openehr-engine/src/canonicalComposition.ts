/**
 * Canonical (nested RM JSON) Composition builder - Epic 4.
 *
 * `toOpenEhrFlatComposition` (index.ts) has always been enough for EHRbase's
 * plain `POST /composition?format=FLAT` endpoint, which this app has used
 * exclusively so far. The Contribution endpoint
 * (`POST /ehr/{ehr_id}/contribution`) does NOT accept FLAT/STRUCTURED on
 * this deployment - confirmed live against its OpenAPI schema, which only
 * declares `application/json`/`application/xml` (canonical) request bodies
 * for that endpoint. Building a real openEHR CONTRIBUTION therefore
 * genuinely needs nested RM JSON, which nothing in this codebase produced
 * before this file.
 *
 * Reuse, not a parallel implementation: this walks the exact same WebTemplate
 * tree `buildOpenEhrPathMap`/`toOpenEhrFlatComposition` already consume, and
 * matches its nodes against fields via the same Path Engine identity
 * (`RuntimeFieldDescriptor.aqlPath`, i.e. `node.binding.path` - see
 * `collectRuntimeFields` in core/form-runtime and `getAqlPath` in
 * metadata.ts) rather than a second path-parsing scheme. Per-type DV_*
 * serialization intentionally matches `setFlatValue`'s own scope exactly:
 * real handling for DV_QUANTITY and DV_CODED_TEXT/CODE_PHRASE (the only
 * types EHRbase actually validates strictly), best-effort passthrough for
 * everything else - not an attempt at full RM conformance for types this
 * app doesn't otherwise support as editable fields.
 */
import type { CanonicalForm, RuntimeFieldDescriptor, RuntimeValues } from 'core';
import { formLanguage, isAnswered, t } from 'core';
import { collectAnswers, isWithin, type Answer } from './answers';
import { codeMappedText } from './codeMappedText';
import { RuntimeValueError } from './opt/runtimeValue';
import { booleanValue, countMagnitude, proportionParts } from './rmNumeric';
import { wtProportionKinds } from './webTemplate/normalize';

export interface CanonicalCompositionContext {
  language?: string;
  territory?: string;
  time?: string;
  composerName?: string;
  composerId?: string;
  /** The document version this one was taken over from, stored as a LINK. */
  takenFrom?: { ehrId: string; versionUid: string };
}

/** Marks the LINK to the document a new one was taken over from. */
export const TAKEN_OVER_LINK_TYPE = 'taken over from';

/** The address of one exact document version. */
export const documentUri = (ehrId: string, versionUid: string): string => `ehr:/${ehrId}/compositions/${versionUid}`;

/** The version is named in full, so later versions of the source change nothing. */
function sourceLink({ ehrId, versionUid }: { ehrId: string; versionUid: string }, language: string): Record<string, unknown> {
  return {
    _type: 'LINK',
    meaning: { _type: 'DV_TEXT', value: language === 'de' ? 'Übernommen aus' : 'Taken over from' },
    type: { _type: 'DV_TEXT', value: TAKEN_OVER_LINK_TYPE },
    target: { _type: 'DV_EHR_URI', value: documentUri(ehrId, versionUid) },
  };
}

type Canonical = Record<string, unknown>;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '';

/** Shape of one WebTemplate tree node, as returned by
 * `getRemoteWebTemplate`/EHRbase's own `/definition/template/adl1.4/{id}` -
 * confirmed live (root has no aqlPath; every other node does). */
export interface WebTemplateTreeNode {
  id: string;
  name?: string;
  localizedName?: string;
  rmType: string;
  nodeId?: string;
  min?: number;
  max?: number;
  aqlPath?: string;
  children?: WebTemplateTreeNode[];
  inputs?: Array<{ suffix?: string; type?: string; list?: Array<{ value: string; label?: string }> }>;
  /** The code of a name that is a term of the archetype. The WebTemplate does
   * not show it, see webTemplate/nameCodes. */
  nameCode?: string;
}

const STRUCTURAL_RM_TYPES = new Set([
  'COMPOSITION', 'SECTION', 'ADMIN_ENTRY', 'EVALUATION', 'OBSERVATION',
  'ACTION', 'INSTRUCTION', 'ACTIVITY', 'CLUSTER', 'ITEM_TREE', 'ITEM_LIST',
  'ITEM_TABLE', 'ITEM_SINGLE', 'EVENT_CONTEXT', 'HISTORY', 'EVENT',
  'POINT_EVENT', 'INTERVAL_EVENT',
]);

export function codePhrase(terminologyId: string, code: string): Canonical {
  return { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: terminologyId }, code_string: code };
}

export function dvText(value: string): Canonical {
  return { _type: 'DV_TEXT', value };
}

export function dvDateTime(value: string): Canonical {
  return { _type: 'DV_DATE_TIME', value };
}

/** Coded elements come without a nodeId; their path still ends in it. */
export function nodeIdOf(node: WebTemplateTreeNode): string {
  return node.nodeId || node.aqlPath?.replace(/'[^']*'/g, '').match(/\[([^\],\s]+)[^\]]*\](?:\/value)?$/)?.[1] || node.id;
}

function nodeLabel(node: WebTemplateTreeNode): string {
  return node.localizedName || node.name || node.id;
}

function nodeName(node: WebTemplateTreeNode): Canonical {
  const name = nodeLabel(node);
  return node.nameCode ? { _type: 'DV_CODED_TEXT', value: name, defining_code: codePhrase('local', node.nameCode) } : dvText(name);
}

// A LOCATABLE whose own archetype_node_id IS an archetype id (not merely a
// local at-code) is the root of that archetype, and openEHR requires it to
// carry `archetype_details` - confirmed live (EHRbase rejects a Composition,
// and any archetype-rooted EVALUATION/CLUSTER/etc. within it, with "missing
// mandatory attribute: archetype details" otherwise). A plain at-code alone
// never gets this (it isn't its own archetype root).
const ARCHETYPE_ID_RE = /^openEHR-[A-Z_]+-[A-Z_]+\.[a-zA-Z0-9_-]+\.v\d+(?:\.\d+){0,2}$/;

export function archetypeDetails(archetypeNodeId: string, opts?: { templateId?: string; rmVersion?: string }): Canonical | undefined {
  if (!ARCHETYPE_ID_RE.test(archetypeNodeId)) return undefined;
  return {
    _type: 'ARCHETYPED',
    archetype_id: { _type: 'ARCHETYPE_ID', value: archetypeNodeId },
    ...(opts?.templateId ? { template_id: { _type: 'TEMPLATE_ID', value: opts.templateId } } : {}),
    rm_version: opts?.rmVersion || '1.0.4',
  };
}

/** `{archetype_node_id, archetype_details?}` for one structural WebTemplate
 * node - the one place every structural builder derives its identity from,
 * so archetype_details is never forgotten at a new call site. */
function nodeIdentity(node: WebTemplateTreeNode, opts?: { templateId?: string }): Canonical {
  const archetypeNodeId = nodeIdOf(node);
  const details = archetypeDetails(archetypeNodeId, opts);
  return { archetype_node_id: archetypeNodeId, ...(details ? { archetype_details: details } : {}) };
}

/** Same per-type leaf serialization `setFlatValue` (index.ts) uses, targeting
 * a canonical DV_* object instead of a `key|suffix` flat-map entry. Kept
 * side-by-side deliberately rather than factored into one shared function -
 * the flat and canonical shapes diverge enough (indexed keys vs. nested
 * objects) that a shared helper would need as much branching as either
 * implementation alone; what IS shared is which types get real handling. */
/** RM data_types.text 5.2.2: TERM_MAPPING.match is a `char`, constrained to
 * exactly these four values ('>' broader, '=' equivalent, '<' narrower, '?'
 * unknown) - confirmed against the current openEHR RM Data Types spec while
 * validating this file against it (2026-09-02). Nothing in this app
 * currently sets a custom match value (every caller either omits it or
 * relies on the '=' default), so this has never fired live, but without it
 * a future caller passing any other string - a form script, a future UI
 * that lets a clinician pick a mapping's match type - would silently
 * produce an RM-invalid TERM_MAPPING. */
const VALID_TERM_MAPPING_MATCH = new Set(['>', '=', '<', '?']);

function normalizedTermMappingMatch(value: unknown): string {
  return typeof value === 'string' && VALID_TERM_MAPPING_MATCH.has(value) ? value : '=';
}

/** Shared by both the DV_TEXT and DV_CODED_TEXT codeMappings branches below -
 * builds the TERM_MAPPING list from a codeMappings.enabled field's runtime
 * `{value, mappings?}` shape. Deliberately no `purpose`/`preferred_term` -
 * real-world example compositions for this exact use (a free-text diagnosis
 * tagged with an ICD-10-GM code) only ever carry {match, target:
 * {terminology_id, code_string}}. */
function buildTermMappings(source: Record<string, unknown>): Canonical[] {
  const mappings = Array.isArray(source.mappings) ? source.mappings : [];
  return mappings.flatMap((entry): Canonical[] => {
    if (!isRecord(entry) || isEmpty(entry.terminologyId) || isEmpty(entry.code)) return [];
    return [{
      _type: 'TERM_MAPPING',
      match: normalizedTermMappingMatch(entry.match),
      target: codePhrase(String(entry.terminologyId), String(entry.code)),
    }];
  });
}

function buildLeafDvValue(rmType: string | undefined, field: RuntimeFieldDescriptor | undefined, value: unknown, node?: WebTemplateTreeNode): unknown {
  if (isEmpty(value)) return undefined;
  const source = isRecord(value) ? value : codeMappedText(field, value);
  if (rmType === 'DV_QUANTITY') {
    // RM data_types.quantity 6.2.8: the mandatory (1..1) unit attribute on
    // DV_QUANTITY is named `units` (plural) - `unit` is not a real RM
    // attribute. Confirmed live-path-relevant: this canonical (nested RM
    // JSON) branch is the one actually used for real submissions (see the
    // codeMappings override comment on buildNode above); every DV_QUANTITY
    // field in the app (vitals, lab magnitudes, anything numeric with a
    // unit) was serializing an EHRbase-unrecognized `unit` key instead of
    // the required `units`, which DV_QUANTITY's own invariant makes
    // mandatory. The FLAT-format path (index.ts's setFlatValue) is
    // unaffected - EHRbase's FLAT suffix convention for this is genuinely
    // `|unit` (singular), a different, correct convention from the
    // structured JSON attribute name used here.
    // A record without a number is an unanswered field with its unit preselected.
    const magnitude = isRecord(value) ? value.magnitude : value;
    if (isEmpty(magnitude)) return undefined;
    return { _type: 'DV_QUANTITY', magnitude: typeof magnitude === 'string' ? Number(magnitude) : magnitude, units: source?.unit ?? '1' };
  }
  if (rmType === 'DV_CODED_TEXT' || rmType === 'CODE_PHRASE') {
    // codeMappings.enabled on a DV_CODED_TEXT-bound field is a deliberate
    // dual-encoding some FHIR mapping documents require (e.g.
    // "Problem/Diagnosis name"/at0002 in the real Condition<->Diagnosis
    // mapping: storageClass "DvCodedText" with BOTH `mappings` and
    // `definingCode` populated from the same code, unlike "Diagnostic
    // category"/at0063's storageClass "DvText" which only needed
    // `mappings`). This bends openEHR RM data_types.text 5.2.4's own
    // "Misuse" guidance (free text tagged with a code should be DV_TEXT +
    // TERM_MAPPING, not DV_CODED_TEXT, since DV_CODED_TEXT.value is
    // supposed to be the terminology's own exact rubric) - a deliberate,
    // explicit product decision ("the converter is king") for this one
    // field, not a general pattern. Using an external terminology_id here
    // (never "local") means EHRbase has no registered rubric to validate
    // `value` against, so the free-typed text is accepted regardless.
    if (field?.codeMappings?.enabled && source) {
      const text = source.value;
      if (isEmpty(text)) return undefined;
      const termMappings = buildTermMappings(source);
      const [primary] = termMappings;
      // No code entered yet: DV_CODED_TEXT.defining_code is RM-mandatory
      // (1..1), so there is nothing valid to build - fall back to the
      // plain DV_TEXT the WebTemplate itself would otherwise have used,
      // rather than fabricate a code or drop the diagnosis text entirely.
      if (!primary) return { _type: 'DV_TEXT', value: String(text) };
      return { _type: 'DV_CODED_TEXT', value: String(text), defining_code: primary.target, mappings: termMappings };
    }
    const code = source?.code ?? source?.value ?? value;
    if (isEmpty(code)) return undefined;
    const option = field?.options.find((candidate) => candidate.value === String(code));
    // Same free-text fallback as openehr-engine/src/index.ts's setFlatValue
    // (the FLAT-format live path) - a DV_CODED_TEXT|DV_TEXT union field
    // (field.allowFreeText, from the OPT constraint model) whose value
    // matches no known option is free text being used, not a coded
    // selection missing metadata; writing it into defining_code.code_string
    // would be RM-invalid. CODE_PHRASE has no DV_TEXT equivalent to fall
    // back to, so this only applies to DV_CODED_TEXT itself.
    if (!option && field?.allowFreeText && rmType === 'DV_CODED_TEXT') return { _type: 'DV_TEXT', value: String(code) };
    // option?.rmValue (the archetype's original/default-language term text)
    // must win over option?.text (the UI's preferred-language display text,
    // German-first) - EHRbase's FLAT-composition validator checks
    // DV_CODED_TEXT.value against the former regardless of UI language, and
    // rejects e.g. "Vermutet"/"Aktiv" expecting "Suspected"/"Active". See
    // FormElementLayout.options[].rmValue's doc comment (packages/core).
    const displayValue = source?.value ?? source?.text ?? source?.label ?? option?.rmValue ?? option?.text ?? code;
    // option?.terminology - the field's static, per-option external
    // terminology_id (see FormElementLayout.options[].terminology, packages/core)
    // - must win over the 'local' default for the uncommon fields whose
    // archetype binding requires a hosted terminology (e.g. Person's
    // Vitalstatus, bound to a FHIR-published ValueSet). This mirrors
    // setFlatValue's already-correct fallback chain in this package's
    // index.ts (the FLAT-format path) - this canonical/structured-RM path
    // was missing the same option-level fallback, defaulting straight to
    // 'local' and getting rejected by EHRbase with "terminology_id does not
    // match" on every submission of such a field. Confirmed live (2026-09-02).
    const terminology = source?.terminology ?? source?.terminologyId ?? option?.terminology ?? 'local';
    const definingCode = codePhrase(String(terminology), String(code));
    if (rmType === 'CODE_PHRASE') return definingCode;
    return { _type: 'DV_CODED_TEXT', value: String(displayValue), defining_code: definingCode };
  }
  if (rmType === 'DV_ORDINAL') {
    // RM data_types.quantity 6.2.4 (verified against the actual spec text,
    // not recalled - see docs/features/rm-type-spec-conformance.md):
    // {value: Integer (1..1), symbol: DV_CODED_TEXT (1..1)}. Had no branch
    // here at all before this - fell through to the generic passthrough,
    // `{_type: 'DV_ORDINAL', value: <raw runtime value>}`, missing both
    // the required `symbol` and the archetype-fixed ordinal integer
    // entirely (the raw runtime value is the SYMBOL's code, not the
    // ordinal number - those are two different things this field's
    // `options[].ordinal` now keeps track of separately, see
    // webTemplateParser.ts's DV_ORDINAL extraction).
    const code = source?.code ?? source?.value ?? value;
    if (isEmpty(code)) return undefined;
    const option = field?.options.find((candidate) => candidate.value === String(code));
    // No archetype-fixed ordinal integer for this code: nothing valid to
    // build (RM: value is 1..1) - same "can't fabricate a mandatory
    // attribute" stance as DV_CODED_TEXT's own missing-code case above.
    if (!option || option.ordinal === undefined) return undefined;
    const displayValue = option.rmValue ?? option.text ?? code;
    const terminology = option.terminology ?? 'local';
    return {
      _type: 'DV_ORDINAL',
      value: option.ordinal,
      symbol: { _type: 'DV_CODED_TEXT', value: String(displayValue), defining_code: codePhrase(String(terminology), String(code)) },
    };
  }
  if (rmType === 'DV_BOOLEAN') return { _type: 'DV_BOOLEAN', value: booleanValue(value, field?.label || node?.id || rmType) };
  if (rmType === 'DV_COUNT') {
    return { _type: 'DV_COUNT', magnitude: countMagnitude(value, field?.label || node?.id || rmType) };
  }
  if (rmType === 'DV_DATE') return { _type: 'DV_DATE', value: String(value) };
  if (rmType === 'DV_DATE_TIME') return { _type: 'DV_DATE_TIME', value: String(value) };
  if (rmType === 'DV_DURATION') return { _type: 'DV_DURATION', value: String(value) };
  // A form asks for the text alone. Only the timing of an order has a notation
  // of its own, see buildActivity.
  if (rmType === 'DV_PARSABLE') return { _type: 'DV_PARSABLE', value: String(value), formalism: 'text/plain' };
  if (rmType === 'DV_TEXT') {
    // codeMappings.enabled fields carry {value, mappings?} instead of a
    // plain string (see core's CodeMappedTextValue) - the text itself is
    // unaffected, mappings ride alongside as DV_TEXT.mappings (RM:
    // List<TERM_MAPPING>).
    if (field?.codeMappings?.enabled && source) {
      const text = source.value;
      if (isEmpty(text)) return undefined;
      const termMappings = buildTermMappings(source);
      return { _type: 'DV_TEXT', value: String(text), ...(termMappings.length > 0 ? { mappings: termMappings } : {}) };
    }
    return { _type: 'DV_TEXT', value: String(value) };
  }
  if (rmType === 'DV_PROPORTION') {
    if (isRecord(value) && isEmpty(value.numerator)) return undefined;
    return { _type: 'DV_PROPORTION', ...proportionParts(value, field?.label || node?.id || rmType, field?.proportionType, wtProportionKinds(node)) };
  }
  if (rmType === 'DV_INTERVAL<DV_QUANTITY>') {
    // Had no branch at all before this - DV_INTERVAL was a total gap
    // (P0.1 audit, 2026-09-05): the WebTemplate parser registered these
    // fields in its flat catalog but never built an actual layout widget
    // for them (getDataType had no case matching the full generic string
    // "DV_INTERVAL<DV_QUANTITY>"), confirmed live on the real, published
    // "Medikationsabgleich" form's "Dose"/"Alternate dose" fields (RM:
    // openEHR-EHR-CLUSTER.dosage.v2's dose/alternate_dose, at0144/at0176) -
    // silently unrepresentable, so nobody could enter a dose range through
    // the Designer at all.
    //
    // RM data_types.interval 6.1 (INTERVAL<T>): {lower?, upper?,
    // lower_included?, upper_included?, lower_unbounded, upper_unbounded}.
    // An interval genuinely open on one side omits that bound and sets its
    // *_unbounded flag true - that's valid RM, not a missing-value error
    // (see form-runtime's 'input-interval' validateOne branch: only
    // "neither bound present" trips `required`). *_included both default
    // true here (a closed/inclusive range) since no real archetype example
    // in this system has ever needed an exclusive bound on a dose range -
    // revisit if one does.
    //
    // Reuses this same function's own DV_QUANTITY branch for each bound
    // rather than re-deriving the magnitude/units shape a second time, so
    // the two can never drift apart (e.g. a future DV_QUANTITY fix
    // automatically covers interval bounds too).
    const lower = buildLeafDvValue('DV_QUANTITY', field, source?.lower) as Canonical | undefined;
    const upper = buildLeafDvValue('DV_QUANTITY', field, source?.upper) as Canonical | undefined;
    if (!lower && !upper) return undefined;
    // lower_unbounded/upper_unbounded are RM-mandatory (1..1) - always
    // written explicitly (never omitted), unlike lower_included/
    // upper_included (0..1, default true, so only written when a bound is
    // actually present - an unbounded side has no inclusivity to state).
    return {
      _type: 'DV_INTERVAL',
      ...(lower ? { lower, lower_included: true } : {}),
      lower_unbounded: !lower,
      ...(upper ? { upper, upper_included: true } : {}),
      upper_unbounded: !upper,
    };
  }
  if (rmType === 'DV_IDENTIFIER') {
    if (source) return { _type: 'DV_IDENTIFIER', ...source };
    // A field bound straight to a DV_IDENTIFIER slot with no dedicated
    // compound-value widget (this app has none) still submits a plain
    // string - confirmed live (MedicationAdministration's
    // "ID der Verordnung"/at0103 protocol slot: DV_IDENTIFIER is the ONLY
    // declared alternative, no DV_TEXT to fall back to the way Lab's
    // requester_order_identifier could). `id` is DV_IDENTIFIER's one
    // RM-mandatory (1..1) attribute; `issuer`/`assigner`/`type` are all
    // 0..1 and safely omitted rather than filled with fabricated values.
    return { _type: 'DV_IDENTIFIER', id: String(value) };
  }
  // Best-effort generic passthrough for any other DV_* leaf this app lets a
  // field bind to without dedicated handling - same scope boundary as
  // setFlatValue's `output[key] = value` fallback.
  return { _type: rmType, value };
}

/** Which answers a data value was built from. */
const sources = new WeakMap<object, Answer[]>();

/** The answers that are part of a built structure. */
export function answersIn(built: unknown): Answer[] {
  if (typeof built !== 'object' || built === null) return [];
  return [...(sources.get(built) ?? []), ...Object.values(built).flatMap(answersIn)];
}

/** The data value for the answers at one place. Fields can share a place, as
 * alternatives or by showing the same value. A second, different value has no
 * room there; `buildDocument` reports it as missing. */
function valueFrom(answers: Answer[], build: (answer: Answer) => unknown): Canonical | undefined {
  let value: Canonical | undefined;
  for (const answer of answers) {
    const own = build(answer) as Canonical | undefined;
    if (!own) continue;
    value ??= own;
    if (JSON.stringify(own) === JSON.stringify(value)) sources.set(value, [...(sources.get(value) ?? []), answer]);
  }
  return value;
}

/** What every part of the document is built with. */
interface Build {
  /** Paths of the nodes that stand for the rows of a group. */
  rows: Set<string>;
  /** Keep optional structures without content, so two builds can be compared. */
  keepEmpty: boolean;
  context: CanonicalCompositionContext & { time: string };
}

/** Where a built node comes from; lets canonicalMerge find it in an existing document. */
interface BuiltFrom {
  node: WebTemplateTreeNode;
  siblings: WebTemplateTreeNode[];
  /** One of the rows a repeatable form group produced. */
  row: boolean;
  /** Builds it once more, the way a new document has it. */
  compact: () => Canonical | undefined;
}
const origins = new WeakMap<object, BuiltFrom>();
export const builtFrom = (built: object): BuiltFrom | undefined => origins.get(built);

/** The answers below one node. A WebTemplate can list several RM types for one
 * place, all with the same path. Then the type the field is bound to decides. */
function answersFor(node: WebTemplateTreeNode, siblings: WebTemplateTreeNode[], answers: Answer[]): Answer[] {
  const path = node.aqlPath;
  if (!path) return answers;
  const sharing = siblings.filter((sibling) => sibling.aqlPath === path);
  return answers.filter((answer) => isWithin(answer.path, path)
    && node === (sharing.find((sibling) => sibling.rmType === answer.field.semanticType) ?? sharing[0]));
}

/** The answers of every occurrence of a node. A node without answers occurs
 * once, empty, so that `buildNode` can decide whether the template needs it. */
function occurrences(node: WebTemplateTreeNode, answers: Answer[], build: Build): Answer[][] {
  const path = node.aqlPath ?? '';
  if (!answers.length) return build.rows.has(path) ? [] : [[]];
  const numbers = answers.map((answer) => answer.occurrence.get(path) ?? 0);
  const wanted = build.keepEmpty ? Array.from({ length: Math.max(...numbers) + 1 }, (_, number) => number) : [...new Set(numbers)].sort((a, b) => a - b);
  return wanted.map((number) => answers.filter((_, index) => numbers[index] === number));
}

function buildChildren(children: WebTemplateTreeNode[], answers: Answer[], build: Build): Canonical[] {
  return children.flatMap((child) => occurrences(child, answersFor(child, children, answers), build).flatMap((own) => {
    const built = buildNode(child, own, build);
    if (built === undefined) return [];
    origins.set(built, {
      node: child, siblings: children, row: build.rows.has(child.aqlPath ?? ''),
      compact: () => buildNode(child, own.filter((answer) => isAnswered(answer.value)), { ...build, keepEmpty: false }),
    });
    return [built];
  }));
}

/** An RM attribute that is no ELEMENT of the archetype: the time of an ACTION,
 * the expiry of an INSTRUCTION, the width of an INTERVAL_EVENT. The WebTemplate
 * exports some of them and hides others, a form can bind a field to them all by
 * their conventional path. `openehr` stands for a code from openEHR's own
 * terminology, e.g. the state of an ACTION, which a plain code would never get. */
function attribute(owner: string | undefined, name: string, type: string, answers: Answer[]): Canonical | undefined {
  return valueFrom(answers.filter((answer) => answer.path === `${owner ?? ''}/${name}`), ({ field, value }) => {
    if (type !== 'openehr') return buildLeafDvValue(type, field, value);
    const source = isRecord(value) ? value : undefined;
    const code = String(source?.code ?? source?.value ?? value);
    const option = field.options.find((candidate) => candidate.value === code);
    return { _type: 'DV_CODED_TEXT', value: String(option?.rmValue || option?.text || source?.value || code), defining_code: codePhrase('openehr', code) };
  });
}

type Owner = Pick<WebTemplateTreeNode, 'aqlPath' | 'children'>;

/** What the WebTemplate lists under one attribute of an RM object, e.g. its
 * `data` or its `protocol`. All of them are children of the object itself. */
function structuresOf(owner: Owner, name: string): WebTemplateTreeNode[] {
  return (owner.children ?? []).filter((child) => child.aqlPath && isWithin(child.aqlPath, `${owner.aqlPath ?? ''}/${name}`));
}

/** One ITEM_TREE attribute of an RM object. The WebTemplate usually leaves this
 * single wrapper out (as it does with ELEMENT), so its id is read from the path
 * of what it holds. */
function buildTree(owner: Owner, name: string, answers: Answer[], build: Build, fallbackId: string): Canonical {
  const structures = structuresOf(owner, name);
  const wrapper = structures.find((child) => ['ITEM_TREE', 'ITEM_LIST'].includes(child.rmType));
  const id = structures[0]?.aqlPath?.slice(`${owner.aqlPath ?? ''}/${name}`.length).match(/^\[(at[\d.]+)/)?.[1];
  return {
    _type: 'ITEM_TREE',
    name: wrapper ? nodeName(wrapper) : dvText('Tree'),
    archetype_node_id: id || wrapper?.nodeId || fallbackId,
    items: buildChildren(wrapper?.children ?? structures, answers, build),
  };
}

/** An ITEM_TREE attribute that may be missing: the `protocol` of a CARE_ENTRY,
 * the `state` of an event, the `other_context`. */
function optionalTree(owner: Owner, name: string, answers: Answer[], build: Build, fallbackId: string): Record<string, Canonical> {
  if (!structuresOf(owner, name).length) return {};
  const tree = buildTree(owner, name, answers, build, fallbackId);
  return (tree.items as unknown[]).length > 0 || build.keepEmpty ? { [name]: tree } : {};
}

/** The WebTemplate leaves out the EVENT or ACTIVITY as well where the template
 * allows just one. Its id and path are still part of the path of its content. */
function omittedWrapper(children: WebTemplateTreeNode[], name: 'events' | 'activities'): { id?: string; aqlPath?: string } {
  const pattern = new RegExp(`^.*?/${name}\\[(at[\\d.]+)[^\\]]*\\]`);
  const match = children.map((child) => child.aqlPath?.match(pattern)).find(Boolean);
  return match ? { id: match[1]!, aqlPath: match[0] } : {};
}

/** ENTRY-level attributes (language/encoding/subject) every ADMIN_ENTRY/
 * EVALUATION/OBSERVATION/ACTION/INSTRUCTION requires - not template-bound in
 * this app's forms (no form exposes "who is this entry about" as a field;
 * it's always the composition's own subject), so filled with the same
 * defaults a real composition committed against this deployment used. */
function entryAttributes(context: CanonicalCompositionContext): Canonical {
  return {
    language: codePhrase('ISO_639-1', context.language || 'de'),
    encoding: codePhrase('IANA_character-sets', 'UTF-8'),
    subject: { _type: 'PARTY_SELF' },
  };
}

/** One measurement. `state` holds the circumstances, e.g. the position of the
 * patient; `width` and `math_function` belong to an INTERVAL_EVENT. */
function buildEvent(node: WebTemplateTreeNode, answers: Answer[], build: Build): Canonical {
  const width = attribute(node.aqlPath, 'width', 'DV_DURATION', answers);
  const mathFunction = attribute(node.aqlPath, 'math_function', 'openehr', answers);
  return {
    _type: node.rmType === 'INTERVAL_EVENT' || width || mathFunction ? 'INTERVAL_EVENT' : 'POINT_EVENT',
    name: nodeName(node),
    archetype_node_id: nodeIdOf(node),
    time: attribute(node.aqlPath, 'time', 'DV_DATE_TIME', answers) ?? dvDateTime(build.context.time),
    data: buildTree(node, 'data', answers, build, 'at0001'),
    ...optionalTree(node, 'state', answers, build, 'at0007'),
    ...(width ? { width } : {}),
    ...(mathFunction ? { math_function: mathFunction } : {}),
  };
}

const EVENT_TYPES = new Set(['EVENT', 'POINT_EVENT', 'INTERVAL_EVENT']);

/** The HISTORY of an OBSERVATION: one event for every measurement. */
function buildHistory(node: WebTemplateTreeNode, answers: Answer[], build: Build): Canonical {
  const history = node.children?.find((child) => child.rmType === 'HISTORY');
  const structures = structuresOf({ ...node, children: history?.children ?? node.children ?? [] }, 'data');
  const eventNodes = structures.filter((child) => EVENT_TYPES.has(child.rmType));
  const events = buildChildren(eventNodes, answers, build);
  if (!eventNodes.length) {
    events.push(buildEvent({ ...node, id: 'at0002', name: 'Event', localizedName: 'Event', rmType: 'POINT_EVENT', ...omittedWrapper(structures, 'events'), nodeId: omittedWrapper(structures, 'events').id ?? 'at0002', children: structures }, answers, build));
  } else if (!events.length && !build.keepEmpty) {
    // A HISTORY needs an event, so an entry that states nothing but its
    // protocol gets an empty one. An INTERVAL_EVENT would ask for its width.
    events.push(buildEvent(eventNodes.find((child) => child.rmType !== 'INTERVAL_EVENT') ?? eventNodes[0]!, [], build));
  }
  // The history starts with its earliest measurement.
  const times = events.map((event) => String((event.time as Canonical).value));
  const origin = times.reduce((first, time) => (Date.parse(time) < Date.parse(first) ? time : first), times[0] ?? build.context.time);
  // HISTORY is itself a LOCATABLE (openEHR requires its archetype_node_id,
  // confirmed live): the OBSERVATION's own `data[atXXXX]` slot.
  const id = structures[0]?.aqlPath?.match(/\/data\[(at[\d.]+)/)?.[1] || 'at0001';
  return { _type: 'HISTORY', name: nodeName(node), archetype_node_id: id, origin: dvDateTime(origin), events };
}

/** One order of an INSTRUCTION. */
function buildActivity(node: WebTemplateTreeNode, answers: Answer[], build: Build): Canonical {
  const timing = attribute(node.aqlPath, 'timing', 'DV_PARSABLE', answers) ?? { _type: 'DV_PARSABLE', value: 'R1' };
  timing.formalism = 'timing';
  return {
    _type: 'ACTIVITY',
    name: nodeName(node),
    archetype_node_id: nodeIdOf(node),
    // ACTIVITY.action_archetype_id is RM-mandatory (1..1, RM data_types
    // activity_type - the archetype-id pattern of the ACTION this
    // activity is meant to instantiate) but never modeled as a
    // form-editable field - confirmed live (EHRbase rejects a
    // structured-JSON ACTIVITY with no action_archetype_id at all:
    // "does not match existence 1..1", ServiceRequest.v1.1.1). No
    // form in this app ties an INSTRUCTION's activity to one specific
    // ACTION archetype, so this is openEHR's own default, a pattern that
    // matches any. EHRbase fills in the same for FLAT.
    action_archetype_id: '/.*/',
    description: buildTree(node, 'description', answers, build, 'at0001'),
    timing,
  };
}

/** The ELEMENT at a leaf of the template, if one of its answers can be stored.
 *
 * A polymorphic/union RM slot shows up as the ambiguous rmType 'ELEMENT' at the
 * WebTemplate wrapper level (confirmed live - an at-code typed as "DV_TEXT or
 * DV_IDENTIFIER"). A field is bound either to that wrapper, then its OWN binding
 * type is the only reliable source for what to serialize, or to one of the
 * concrete alternatives below it. These can ALL share the identical aqlPath -
 * confirmed live, Person.v1.1.1's "Versicherungsnummer" (at0006):
 * DV_IDENTIFIER/DV_COUNT/DV_ORDINAL/DV_TEXT/DV_CODED_TEXT, every one ending
 * .../items[at0006]/value. So the alternative of the field's declared type goes
 * first; taking just the first one silently stored a DV_ORDINAL-bound pain-score
 * selection as DV_IDENTIFIER.id instead - confirmed live, a "Mild" selection
 * submitted and read back from EHRbase as {_type:'DV_IDENTIFIER', id:'at0012'}.
 * Either way there is one ELEMENT with the identity of the wrapper, never one
 * inside another (EHRbase rejects that with Inv_null_flavour_indicated). */
function buildElement(node: WebTemplateTreeNode, answers: Answer[]): Canonical | undefined {
  const value = valueFrom(answers, (answer) => {
    const { field } = answer;
    const slots = answer.path === node.aqlPath ? [node] : (node.children ?? []).filter((child) => child.aqlPath === answer.path);
    const typed = slots.filter((slot) => slot.rmType === field.semanticType);
    for (const slot of typed.length ? typed : slots) {
      // A field with codeMappings explicitly enabled is a deliberate
      // form-designer choice to serialize this slot as either
      // DV_TEXT.mappings or DV_CODED_TEXT (with both defining_code and
      // mappings - see buildLeafDvValue) - the specific direction depends on
      // what the target FHIR converter's own mapping document requires per
      // field, which can differ from whatever concrete type the WebTemplate
      // itself reports for the node. Confirmed live both ways: "Diagnostic
      // category" (at0063, WebTemplate rmType DV_CODED_TEXT, binding declares
      // DV_TEXT) and "Problem/Diagnosis name" (at0002, WebTemplate rmType
      // DV_TEXT, binding declares DV_CODED_TEXT for the FHIR Condition
      // mapping's dual-attribute requirement). Everywhere else the concrete
      // type of the WebTemplate wins.
      const type = slot.rmType === 'ELEMENT' || field.codeMappings?.enabled ? field.semanticType || slot.rmType : slot.rmType;
      const built = buildLeafDvValue(type, field, answer.value, slot);
      if (built !== undefined) return built;
    }
    return undefined;
  });
  if (value === undefined) return undefined;
  return { _type: 'ELEMENT', name: nodeName(node), archetype_node_id: nodeIdOf(node), value };
}

function buildNode(node: WebTemplateTreeNode, answers: Answer[], build: Build): Canonical | undefined {
  if (!STRUCTURAL_RM_TYPES.has(node.rmType)) {
    if (!answers.length) return undefined;
    if (node.rmType === 'ELEMENT' || answers.some((answer) => answer.path === node.aqlPath)) return buildElement(node, answers);
  }
  // Without an answer below it, a structure stays only if the template demands
  // it. A mandatory part inside an optional structure does not call for either.
  if (!answers.length && !build.keepEmpty && (node.min ?? 0) === 0) return undefined;
  const identity = { name: nodeName(node), ...nodeIdentity(node) };
  const entry = { ...identity, ...entryAttributes(build.context) };
  switch (node.rmType) {
    case 'ADMIN_ENTRY':
      // ADMIN_ENTRY extends ENTRY directly (not CARE_ENTRY) - it has no
      // `protocol` attribute at all, unlike OBSERVATION/EVALUATION/
      // INSTRUCTION/ACTION below, although it shares its data-tree shape
      // with EVALUATION.
      return { _type: 'ADMIN_ENTRY', ...entry, data: buildTree(node, 'data', answers, build, 'at0001') };
    case 'EVALUATION':
      return { _type: 'EVALUATION', ...entry, data: buildTree(node, 'data', answers, build, 'at0001'), ...optionalTree(node, 'protocol', answers, build, 'at0004') };
    case 'OBSERVATION':
      return { _type: 'OBSERVATION', ...entry, data: buildHistory(node, answers, build), ...optionalTree(node, 'protocol', answers, build, 'at0004') };
    case 'EVENT':
    case 'POINT_EVENT':
    case 'INTERVAL_EVENT':
      return answers.length || build.keepEmpty ? buildEvent(node, answers, build) : undefined;
    case 'ACTION':
      return {
        _type: 'ACTION', ...entry,
        time: attribute(node.aqlPath, 'time', 'DV_DATE_TIME', answers) ?? dvDateTime(build.context.time),
        ism_transition: {
          _type: 'ISM_TRANSITION',
          current_state: attribute(node.aqlPath, 'ism_transition/current_state', 'openehr', answers) ?? { _type: 'DV_CODED_TEXT', value: 'completed', defining_code: codePhrase('openehr', '532') },
        },
        description: buildTree(node, 'description', answers, build, 'at0001'),
        ...optionalTree(node, 'protocol', answers, build, 'at0004'),
      };
    case 'INSTRUCTION': {
      const activityNodes = (node.children ?? []).filter((child) => child.rmType === 'ACTIVITY');
      const activities = activityNodes.length
        ? buildChildren(activityNodes, answers, build)
        : [buildActivity({ ...node, nodeId: `${node.nodeId || node.id}-activity`, ...omittedWrapper(node.children ?? [], 'activities') }, answers, build)];
      const expiryTime = attribute(node.aqlPath, 'expiry_time', 'DV_DATE_TIME', answers);
      return {
        _type: 'INSTRUCTION', ...entry,
        narrative: attribute(node.aqlPath, 'narrative', 'DV_TEXT', answers) ?? dvText(nodeLabel(activityNodes[0] ?? node)),
        ...(activities.length || build.keepEmpty ? { activities } : {}),
        ...optionalTree(node, 'protocol', answers, build, 'at0004'),
        ...(expiryTime ? { expiry_time: expiryTime } : {}),
      };
    }
    case 'ACTIVITY':
      return answers.length || build.keepEmpty ? buildActivity(node, answers, build) : undefined;
    case 'ITEM_LIST':
    case 'ITEM_TABLE':
    case 'ITEM_SINGLE':
      return { _type: 'ITEM_TREE', ...identity, items: buildChildren(node.children ?? [], answers, build) };
    default:
      // SECTION, CLUSTER, ITEM_TREE. An unrecognized structural type is built
      // the same way rather than silently dropping a whole subtree.
      return { _type: node.rmType, ...identity, items: buildChildren(node.children ?? [], answers, build) };
  }
}

function buildEventContext(node: WebTemplateTreeNode | undefined, answers: Answer[], build: Build): Canonical {
  // EVENT_CONTEXT is the one RM structure the WebTemplate tree exposes with
  // direct NAMED properties instead of an items/content array - confirmed
  // live. `setting` is required by openEHR but essentially never
  // form-editable in this app's templates, so it falls back to the same
  // "other care"(238) value a real, successfully committed composition on
  // this deployment used, unless the template genuinely binds a field to it.
  // `start_time` is as mandatory, and a form can bind a field to it directly
  // (confirmed real: ServiceRequest's FHIR mapping targets exactly this
  // path from FHIR `authoredOn`).
  return {
    _type: 'EVENT_CONTEXT',
    start_time: attribute('/context', 'start_time', 'DV_DATE_TIME', answers) ?? dvDateTime(build.context.time),
    setting: attribute('/context', 'setting', 'openehr', answers) ?? { _type: 'DV_CODED_TEXT', value: 'other care', defining_code: codePhrase('openehr', '238') },
    ...optionalTree({ aqlPath: '/context', children: node?.children ?? [] }, 'other_context', answers, build, 'at0001'),
  };
}

function buildCategory(node: WebTemplateTreeNode | undefined): Canonical {
  // Templates typically constrain `category` to exactly one allowed code -
  // confirmed live (Person exposes `persistent`(431) as its only option).
  // Use that when present, since it's the template's own authoritative
  // default; otherwise fall back to the general openEHR default.
  const list = node?.inputs?.find((input) => input.list && input.list.length > 0)?.list;
  const only = list && list.length === 1 ? list[0] : undefined;
  if (only) return { _type: 'DV_CODED_TEXT', value: only.label || 'event', defining_code: codePhrase('openehr', only.value) };
  return { _type: 'DV_CODED_TEXT', value: 'event', defining_code: codePhrase('openehr', '433') };
}

/**
 * Builds the document and names what did not make it into it. The result is
 * checked as it is, so an answer that got lost on the way is found no matter
 * why. canonicalMerge compares two such documents of the same form.
 */
export function buildDocument(
  definition: CanonicalForm,
  values: RuntimeValues,
  webTemplateTree: unknown,
  context: CanonicalCompositionContext = {},
  options: { keepEmpty?: boolean } = {},
): { composition: Canonical; missing: Answer[] } {
  const root = webTemplateTree as WebTemplateTreeNode | undefined;
  if (!root || root.rmType !== 'COMPOSITION') throw new Error('buildCanonicalComposition requires a WebTemplate tree rooted at a COMPOSITION node');
  const keepEmpty = options.keepEmpty === true;
  const { list, rows } = collectAnswers(definition, values, root, keepEmpty);
  // The document is in the language of its form, whoever fills it in.
  const language = context.language || formLanguage(definition);
  // One time for the whole document, not one per entry.
  const build: Build = { rows, keepEmpty, context: { ...context, language, time: context.time || new Date().toISOString() } };
  // A row without room must not end up in the only one there is.
  const answers = list.filter((answer) => !answer.surplus);
  const categoryNode = root.children?.find((child) => child.id === 'category');
  const contextNode = root.children?.find((child) => child.rmType === 'EVENT_CONTEXT' || child.id === 'context');
  // The WebTemplate tree also exposes composer/language/territory as direct
  // children right alongside category/context - confirmed live. These are
  // COMPOSITION-level RM attributes, not clinical content; filled below from
  // context (or the same fixed defaults as everywhere else), so excluded
  // here the same way category/context are, rather than falling through
  // into `content[]` as if they were an entry.
  const skipIds = new Set(['category', 'context', 'composer', 'language', 'territory']);
  const entries = (root.children ?? []).filter((child) => !skipIds.has(child.id) && child !== contextNode);
  const composition: Canonical = {
    _type: 'COMPOSITION',
    name: dvText(root.name || definition.name),
    ...nodeIdentity(root, definition.sourceTemplates[0]?.id ? { templateId: definition.sourceTemplates[0].id } : undefined),
    language: codePhrase('ISO_639-1', language),
    territory: codePhrase('ISO_3166-1', context.territory || 'DE'),
    category: attribute('', 'category', 'openehr', answers) ?? buildCategory(categoryNode),
    composer: context.composerId
      ? { _type: 'PARTY_IDENTIFIED', name: context.composerName || 'Form Builder', external_ref: { _type: 'PARTY_REF', namespace: 'openehr', type: 'PERSON', id: { _type: 'HIER_OBJECT_ID', value: context.composerId } } }
      : { _type: 'PARTY_IDENTIFIED', name: context.composerName || 'Form Builder' },
    ...(context.takenFrom ? { links: [sourceLink(context.takenFrom, language)] } : {}),
    context: buildEventContext(contextNode, answers, build),
    content: buildChildren(entries, answers, build),
  };
  const stored = new Set(answersIn(composition));
  return { composition, missing: list.filter((answer) => isAnswered(answer.value) && !stored.has(answer)) };
}

/** Says which answers a document has no room for, and what to do about it. */
export function refusal(missing: Answer[], composition: Canonical): string {
  const [answer] = missing;
  const name = ({ field, position }: Answer): string => `„${field.label}“${position.length ? t(' (Eintrag {position})', { position: position.map((number) => number + 1).join('.') }) : ''}`;
  if (answer!.surplus) return t('{name} kann nicht gespeichert werden: Das openEHR-Template erlaubt hier nur einen Eintrag.', { name: name(answer!) });
  const place = ({ path, occurrence }: Answer): string => JSON.stringify([path, [...occurrence].filter(([, index]) => index > 0)]);
  const other = answersIn(composition).find((candidate) => place(candidate) === place(answer!));
  if (other) return t('{name} und {name2} gehören an dieselbe Stelle im Dokument. Bitte nur eines davon ausfüllen.', { name: name(other), name2: name(answer!) });
  return t('{value} kann nicht gespeichert werden: Im openEHR-Template gibt es dafür keinen passenden Platz.', { value: [...new Set(missing.map(name))].join(', ') });
}

/**
 * Builds one canonical (nested RM JSON) Composition, ready to hand to
 * `ContributionRepository.commit()` (or, unwrapped, EHRbase's plain
 * `POST /composition` in canonical mode) - the tree-shaped counterpart of
 * `toOpenEhrFlatComposition`, over the exact same inputs.
 *
 * Throws instead of leaving out anything that was filled in.
 */
export function buildCanonicalComposition(
  definition: CanonicalForm,
  values: RuntimeValues,
  webTemplateTree: unknown,
  context: CanonicalCompositionContext = {},
): Canonical {
  const { composition, missing } = buildDocument(definition, values, webTemplateTree, context);
  if (missing.length) throw new RuntimeValueError(refusal(missing, composition));
  return composition;
}
