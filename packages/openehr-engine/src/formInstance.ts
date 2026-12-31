/**
 * The document of a filled-in form: which form it was, in which version, and
 * which document each of its sections wrote. With it a filled-in form can be
 * opened again from EHRbase alone. It holds no clinical data.
 *
 * Node ids and terms are those of templates/form-instance.js; a test compares
 * the two. See docs/concepts/formularinstanzen.md.
 */
import { archetypeDetails, codePhrase, documentUri, dvDateTime, dvText } from './canonicalComposition';

export const FORM_INSTANCE_TEMPLATE = 'onehr_form_instance.v1';

/** What every version of the template has in common. */
export const FORM_INSTANCE_ARCHETYPE = 'openEHR-EHR-COMPOSITION.form_instance.v0';
const COMPOSITION = FORM_INSTANCE_ARCHETYPE;
const ENTRY = 'openEHR-EHR-ADMIN_ENTRY.form_instance.v0';
const PART = 'openEHR-EHR-CLUSTER.form_component_reference.v0';
const TITLE = 'Form instance';
const TREE = ['at0001', 'Data'] as const;
const FORM_ID = ['at0002', 'Form ID'] as const;
const FORM_VERSION = ['at0003', 'Form version'] as const;
const FORM_NAME = ['at0004', 'Form name'] as const;
const CHECKSUM = ['at0005', 'Checksum'] as const;
const CREATED_WITH = ['at0006', 'Created with'] as const;
const PART_NAME = 'Form component';
const BLOCK_ID = ['at0001', 'Block ID'] as const;
const SEQUENCE = ['at0002', 'Sequence number'] as const;
const PART_FORM_ID = ['at0003', 'Form ID'] as const;
const PART_FORM_VERSION = ['at0004', 'Form version'] as const;
const DOCUMENT = ['at0005', 'Document'] as const;
const OUTCOME = ['at0006', 'Outcome'] as const;
const OUTCOMES = {
  created: ['at0010', 'Created'],
  changed: ['at0011', 'Changed'],
  unchanged: ['at0012', 'Unchanged'],
  displayed: ['at0013', 'Only displayed'],
  'left-out': ['at0014', 'Left out'],
} as const;

/** What saving the form did with the document of a section. */
export type FormInstanceOutcome = keyof typeof OUTCOMES;

export interface FormInstancePart {
  /** With the document this identifies the part. A block can occur several times. */
  blockId: string;
  /** For the order only. */
  sequence: number;
  formId: string;
  formVersion: string;
  /** The exact version. Missing for a part that was left out. */
  document?: { ehrId: string; versionUid: string };
  outcome: FormInstanceOutcome;
}

export interface FormInstance {
  /** Of the document itself, once it is stored. EHRbase or the save assigns it. */
  versionUid?: string;
  /** The ID and checksum the form has on every installation. */
  formId: string;
  formVersion: string;
  /** What the form was called when it was saved. */
  formName: string;
  checksum: string;
  /** Such as "onEHR 1.0.0". */
  createdWith?: string;
  savedAt: string;
  author: { name: string; id?: string; issuer?: string };
  parts: FormInstancePart[];
}

export class FormInstanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormInstanceError';
  }
}

type Canonical = Record<string, unknown>;
type Node = readonly [at: string, name: string];

const codedText = (terminology: string, code: string, value: string): Canonical => ({ _type: 'DV_CODED_TEXT', value, defining_code: codePhrase(terminology, code) });
const element = ([at, name]: Node, value: Canonical): Canonical => ({ _type: 'ELEMENT', name: dvText(name), archetype_node_id: at, value });
const textElement = (node: Node, value: string): Canonical => element(node, dvText(value));

/** Writes the document. The exact counterpart of `readFormInstance`. */
export function buildFormInstance(instance: FormInstance, context: { language?: string; territory?: string } = {}): Canonical {
  const language = codePhrase('ISO_639-1', context.language || 'en');
  const { author } = instance;
  return {
    _type: 'COMPOSITION',
    name: dvText(TITLE),
    archetype_node_id: COMPOSITION,
    archetype_details: archetypeDetails(COMPOSITION, { templateId: FORM_INSTANCE_TEMPLATE }),
    language,
    territory: codePhrase('ISO_3166-1', context.territory || 'DE'),
    category: codedText('openehr', '433', 'event'),
    composer: {
      _type: 'PARTY_IDENTIFIED',
      name: author.name,
      ...(author.id ? { identifiers: [{ _type: 'DV_IDENTIFIER', id: author.id, ...(author.issuer ? { issuer: author.issuer } : {}) }] } : {}),
    },
    context: { _type: 'EVENT_CONTEXT', start_time: dvDateTime(instance.savedAt), setting: codedText('openehr', '238', 'other care') },
    content: [{
      _type: 'ADMIN_ENTRY',
      name: dvText(TITLE),
      archetype_node_id: ENTRY,
      archetype_details: archetypeDetails(ENTRY),
      language,
      encoding: codePhrase('IANA_character-sets', 'UTF-8'),
      subject: { _type: 'PARTY_SELF' },
      data: {
        _type: 'ITEM_TREE',
        name: dvText(TREE[1]),
        archetype_node_id: TREE[0],
        items: [
          textElement(FORM_ID, instance.formId),
          textElement(FORM_VERSION, instance.formVersion),
          textElement(FORM_NAME, instance.formName),
          textElement(CHECKSUM, instance.checksum),
          ...(instance.createdWith ? [textElement(CREATED_WITH, instance.createdWith)] : []),
          ...instance.parts.map(buildPart),
        ],
      },
    }],
  };
}

function buildPart(part: FormInstancePart): Canonical {
  // Only a part that was left out has no document. Any other would be lost without anyone noticing.
  if (!part.document && part.outcome !== 'left-out') throw new FormInstanceError(`Part ${part.blockId} names no document`);
  const [code, term] = OUTCOMES[part.outcome];
  return {
    _type: 'CLUSTER',
    name: dvText(PART_NAME),
    archetype_node_id: PART,
    archetype_details: archetypeDetails(PART),
    items: [
      textElement(BLOCK_ID, part.blockId),
      element(SEQUENCE, { _type: 'DV_COUNT', magnitude: part.sequence }),
      textElement(PART_FORM_ID, part.formId),
      textElement(PART_FORM_VERSION, part.formVersion),
      ...(part.document ? [element(DOCUMENT, { _type: 'DV_EHR_URI', value: documentUri(part.document.ehrId, part.document.versionUid) })] : []),
      element(OUTCOME, codedText('local', code, term)),
    ],
  };
}

const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/**
 * Reads the document back. Fields it does not know are left alone. Any other
 * document gives undefined; one that lacks something throws, because leaving
 * out a part would hide a document that belongs to the form.
 */
export function readFormInstance(document: unknown): FormInstance | undefined {
  if (!isRecord(document) || document.archetype_node_id !== COMPOSITION) return undefined;
  const entry = list(document.content).find((node) => node.archetype_node_id === ENTRY);
  const items = list(entry?.data?.items);
  const versionUid = text(document.uid?.value);
  const createdWith = text(valueOf(items, CREATED_WITH)?.value);
  const identifier = list(document.composer?.identifiers)[0];
  const [id, issuer] = [text(identifier?.id), text(identifier?.issuer)];
  return {
    ...(versionUid ? { versionUid } : {}),
    formId: required(items, FORM_ID),
    formVersion: required(items, FORM_VERSION),
    formName: required(items, FORM_NAME),
    checksum: required(items, CHECKSUM),
    ...(createdWith ? { createdWith } : {}),
    savedAt: present(document.context?.start_time?.value, 'time'),
    author: { name: present(document.composer?.name, 'author'), ...(id ? { id } : {}), ...(issuer ? { issuer } : {}) },
    parts: items.filter((node) => node.archetype_node_id === PART).map((node) => readPart(list(node.items))),
  };
}

function readPart(items: Record<string, any>[]): FormInstancePart {
  const blockId = required(items, BLOCK_ID);
  const sequence = valueOf(items, SEQUENCE)?.magnitude;
  if (typeof sequence !== 'number') throw new FormInstanceError(`Part ${blockId}: ${SEQUENCE[1]} is missing`);
  const code = valueOf(items, OUTCOME)?.defining_code?.code_string;
  const outcome = (Object.keys(OUTCOMES) as FormInstanceOutcome[]).find((key) => OUTCOMES[key][0] === code);
  if (!outcome) throw new FormInstanceError(`Part ${blockId}: ${OUTCOME[1]} is missing or unknown`);
  const uri = text(valueOf(items, DOCUMENT)?.value);
  const [, ehrId, versionUid] = uri?.match(/^ehr:\/{1,2}([^/]+)\/compositions\/([^/]+)$/) ?? [];
  const document = ehrId && versionUid ? { ehrId, versionUid } : undefined;
  if (uri && !document) throw new FormInstanceError(`Part ${blockId}: ${DOCUMENT[1]} has an unknown address`);
  return {
    blockId, sequence, formId: required(items, PART_FORM_ID), formVersion: required(items, PART_FORM_VERSION),
    ...(document ? { document } : {}), outcome,
  };
}

const valueOf = (items: Record<string, any>[], [at]: Node): Record<string, any> | undefined => items.find((node) => node.archetype_node_id === at)?.value;
const required = (items: Record<string, any>[], node: Node): string => present(valueOf(items, node)?.value, node[1]);

function present(value: unknown, name: string): string {
  const found = text(value);
  if (!found) throw new FormInstanceError(`${name} is missing`);
  return found;
}
