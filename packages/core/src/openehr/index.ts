import type { Translations } from '../canonical';
import type { Occurrences, ValueConstraint } from '../openehr-constraint';

export interface QuantityUnitOption {
  unit: string;
  min?: number;
  max?: number;
  minexclusive?: boolean;
  maxexclusive?: boolean;
  precision?: number;
}

/** openEHR RM PROPORTION_KIND (data_types.html) - the archetype's own
 * constraint on a DV_PROPORTION node, normally fixed to a single kind per
 * node (e.g. an oxygen-fraction field is always 'unitary', a lab titer is
 * always 'ratio'), not chosen per-submission. Each kind implies a fixed
 * denominator except 'ratio' (free) - 'unitary' => 1, 'percent' => 100 -
 * and 'fraction'/'integer_fraction' additionally require both numerator
 * and denominator to be whole numbers. See form-runtime/index.ts's
 * validateOne 'input-proportion' branch for what actually enforces this. */
export type ProportionKind = 'ratio' | 'unitary' | 'percent' | 'fraction' | 'integer_fraction';

export interface FieldConstraint {
  /** DV_COUNT/DV_INTEGER/DV_DECIMAL's own archetype-derived magnitude range
   * and precision (P0.1 audit, 2026-09-05) - these three fields existed on
   * this interface already but were completely unused anywhere in the
   * codebase before this; a plain numeric field's archetype `validation.
   * range`/`.precision` (confirmed real via "Dosierungsreihenfolge"/at0164
   * on MedicationStatement.v1.1.0: `min: 1, minOp: '>='`) was silently
   * dropped, unlike DV_QUANTITY's equivalent (see unitOptions below) - a
   * Designer had to hand-configure a field.validation.min/max rule
   * (Block 1's Regex-Regel-Editor) to get ANY range check at all, with no
   * indication the archetype itself already constrains it. See
   * webTemplateParser.ts's new DV_COUNT/DV_INTEGER/DV_DECIMAL branch and
   * FormElementLayout.numberRange for where this actually flows through. */
  min?: number;
  max?: number;
  precision?: number;
  /** minOp === '>' / maxOp === '<' on the archetype's own range constraint -
   * see QuantityUnitOption's identical fields for the established meaning. */
  minexclusive?: boolean;
  maxexclusive?: boolean;
  units?: string[];
  unitOptions?: QuantityUnitOption[];
  /** Best-effort - see webTemplateParser.ts's DV_PROPORTION branch for why
   * this is extracted defensively rather than with the same confidence as
   * DV_QUANTITY's unitOptions. Absent (rather than defaulted) when nothing
   * recognizable was found on the WebTemplate node, so a caller can tell
   * "genuinely unconstrained" apart from "couldn't determine it". */
  proportionType?: ProportionKind;
  /** A DV_INTERVAL<DV_QUANTITY> node's per-unit range/precision, read off
   * whichever of its `lower`/`upper` children actually carries `inputs`
   * (the WebTemplate puts magnitude/unit constraints on the bound children,
   * never on the interval node itself) - see webTemplateParser.ts's
   * DV_INTERVAL branch. Same shape as DV_QUANTITY's own unitOptions,
   * deliberately not reusing that field name since a future
   * DV_INTERVAL<DV_DURATION>/DV_INTERVAL<DV_COUNT> would need a differently-
   * shaped constraint here instead. */
  intervalUnitOptions?: QuantityUnitOption[];
}

export interface FieldRegistryItem {
  fieldName: string;
  label: string;
  /** What the template calls this field and its folder in other languages. */
  translations?: Translations;
  parentTranslations?: Translations;
  templateAlias: string;
  templateId: string;
  rmType: string;
  dataType: string;
  openehrPath: string;
  /** Whether every document needs this field, not just a part of it. */
  required: boolean;
  /** See FormElementLayout.requiredWithin. */
  requiredWithin?: string;
  maxOccurrences?: number;
  technicalName?: string;
  /** The palette folder of this field: the nearest node above that is an entry,
   * a cluster or the like, or that can occur several times (a measurement, an
   * activity). `parentPath` is the place of that node, as in `flatPath`. All
   * `parent…` properties are about this one node. */
  parentName?: string;
  parentTechnicalName?: string;
  parentPath?: string;
  constraints?: FieldConstraint;
  options?: Array<{
    value: string;
    text: string;
    translations?: Translations;
  }>;
  flatPath?: string;
  /** This node's own archetype node id, e.g. "at0004" - extracted from
   * openehrPath by openehr-engine's parseOpenEhrAqlPath at parse time, not
   * left for a downstream consumer to regex out later. */
  archetypeNodeId?: string;
  /** The archetype id nearest-enclosing this node, e.g.
   * "openEHR-EHR-OBSERVATION.blood_pressure.v2". */
  archetypeId?: string;
  /** archetypeId's trailing ".vN". */
  rmVersion?: string;
  /** True when the folder's node can occur more than once in the template -
   * i.e. this field is one column of a repeatable group (e.g. one analyte row
   * of a lab panel, one ICD entry of a multiple-coding cluster), not a
   * standalone value. Distinct from this field's own `maxOccurrences`, which
   * is the leaf's own cardinality (almost always 1) and says nothing about its
   * parent. A field in a folder that occurs once inside a repeatable node
   * does not have it: such a folder cannot be repeated on its own. */
  parentRepeatable?: boolean;
  parentRepeatMin?: number;
  parentRepeatMax?: number;
  /** Limits `parentRepeatMin`, see FormElementLayout.requiredWithin. */
  parentRequiredWithin?: string;
  /** The neutral OPT constraint engine's own view of this same field -
   * additive and optional (absent on templates parsed before this existed).
   * Attached at parse time by webTemplateParser.ts, from openehr-engine's
   * buildConstraintModelFromWebTemplate. Powers the Developer Inspector's
   * occurrences/value-constraint-union/semantic-binding display - never
   * used to decide runtime rendering/serialization on its own (see
   * docs/features/opt-constraint-engine-analysis.md for why that wiring is
   * a separate, not-yet-taken step). */
  constraintModel?: {
    archetypeInstanceKey: string;
    occurrences: Occurrences;
    valueConstraints: ValueConstraint[];
    parsingStatus: 'complete' | 'partial';
    warnings?: string[];
  };
}

export interface TemplateImportResult {
  templateId: string;
  alias: string;
  fields: FieldRegistryItem[];
}
