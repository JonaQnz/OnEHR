/**
 * Reads a FHIR resource as a flat list of "path = value" pairs that people can
 * read: list positions are dropped, and what really tells two list entries
 * apart (code system, extension, LOINC code of a component) is part of the
 * path, e.g. `code.coding(icd-10-gm).code` or `component(8480-6).valueQuantity.value`.
 */
export interface FhirLeaf {
  path: string;
  /** Where exactly it stands in the resource, e.g. `/code/coding/0/code`. */
  pointer: string;
  value: string | number | boolean;
}

/** The code system the test run uses for codes of its own. It says nothing about the target, so no path names it. */
export const PROBE_CODE_SYSTEM = 'http://onehr.example/mapping-test';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Says nothing about the form data: identity, bookkeeping and the human readable summary. */
const NO_CONTENT = /^(?:resourceType|id|language|implicitRules|contained)$|^(?:meta|text)\.|\.url$/;

/** Whether a value at this path can come from what was filled in. */
export const isContentPath = (path: string): boolean => !NO_CONTENT.test(path);

/** The recognisable last part of a system or extension URL: `http://snomed.info/sct` becomes `sct`. */
export function shortUrl(url: string): string {
  const parts = url.replace(/[/#]+$/, '').split(/[/#]/).filter(Boolean);
  const last = parts[parts.length - 1] ?? url;
  return last.startsWith('urn:') ? last.split(':').pop() || last : last;
}

/** What tells this entry apart from its neighbours in the same list, if anything does. */
function discriminator(name: string, entry: Record<string, unknown>): string | undefined {
  if (name === 'extension' || name === 'modifierExtension') {
    const url = text(entry.url);
    return url && shortUrl(url);
  }
  if (name === 'coding') {
    const system = text(entry.system);
    return system && system !== PROBE_CODE_SYSTEM ? shortUrl(system) : undefined;
  }
  if (name === 'component') {
    const coding = isRecord(entry.code) && Array.isArray(entry.code.coding) ? entry.code.coding.find(isRecord) : undefined;
    return coding && text(coding.code);
  }
  return undefined;
}

export function flattenResource(resource: unknown): FhirLeaf[] {
  const leaves: FhirLeaf[] = [];
  const visit = (value: unknown, path: string, pointer: string, name: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        const mark = isRecord(entry) ? discriminator(name, entry) : undefined;
        visit(entry, mark ? `${path}(${mark})` : path, `${pointer}/${index}`, name);
      });
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) visit(child, path ? `${path}.${key}` : key, `${pointer}/${key}`, key);
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      leaves.push({ path, pointer, value });
    }
  };
  visit(resource, '', '', '');
  return leaves;
}

/**
 * The condition paths a mapping service uses, in the same notation:
 * `component[isList: true, where: '… ="8480-6"'].valueQuantity.value` becomes
 * `component(8480-6).valueQuantity.value`.
 */
export function readableConditionPath(condition: string): string {
  const concat = /^\.\[concat:\s*"([^"]*)"\]$/.exec(condition.trim());
  if (concat) return (concat[1] ?? '').split(',').map((part) => part.trim()).filter(Boolean).join(' + ');
  let path = '';
  for (let index = 0; index < condition.length; index += 1) {
    if (condition[index] !== '[') { path += condition[index]; continue; }
    let depth = 0; let end = index;
    for (; end < condition.length; end += 1) {
      if (condition[end] === '[') depth += 1;
      else if (condition[end] === ']' && (depth -= 1) === 0) break;
    }
    const where = /where:\s*(.*)$/.exec(condition.slice(index + 1, end))?.[1];
    // The compared value is the last thing in the filter: …="8480-6" or url='http://…'.
    const compared = where && /=\s*["']([^"']+)["']+\s*$/.exec(where)?.[1];
    if (compared) path += `(${shortUrl(compared)})`;
    index = end;
  }
  return path;
}

const CODE_SYSTEM_NAMES: Record<string, string> = {
  sct: 'SNOMED CT', 'loinc.org': 'LOINC', 'icd-10-gm': 'ICD-10-GM', ops: 'OPS', atc: 'ATC', kdl: 'KDL', 'unitsofmeasure.org': 'UCUM',
  'condition-clinical': 'HL7', 'condition-ver-status': 'HL7', 'condition-category': 'HL7', 'observation-category': 'HL7',
  'allergyintolerance-clinical': 'HL7', 'allergyintolerance-verification': 'HL7', IHEXDSclassCode: 'IHE XDS', IHEXDStypeCode: 'IHE XDS',
};

/** `loinc.org` as people know it: LOINC. Unknown systems keep their short name. */
export function codeSystemName(short: string): string {
  return CODE_SYSTEM_NAMES[short] ?? (/^v[23]-/.test(short) ? 'HL7' : short);
}
