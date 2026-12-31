import { currentLocale, codeSystemName, describeFhirPath, fhirElementOf, fhirElements, fhirPlaceOf, readableConditionPath, shortUrl,
  type ConnectionMapping, type FhirElement } from 'core';

/** What the list of the connected system says about one conversion, in words. */
export interface MappingConditions {
  /** Values by which an incoming message is recognised, with the code system they come from. */
  recognised: Array<{ label: string; values: string[]; system?: string }>;
  /** Looked at as well. The list does not say how: most probably have to be filled in, but a few look as if they had to be missing. */
  others: string[];
}

/** A place in the resource that the list names, although not which field leads there. */
export interface NamedPlace { path: string; label: string; element: FhirElement }

/** In the order in which the resource is usually read, whatever the list came in. */
const inOrder = (resourceType: string) => {
  const elements = fhirElements(resourceType).map(({ path }) => path);
  const rank = (path: string) => { const at = elements.indexOf(fhirElementOf(resourceType, path)?.path ?? ''); return at < 0 ? elements.length : at; };
  return (a: { path: string; label: string }, b: { path: string; label: string }) => rank(a.path) - rank(b.path) || a.label.localeCompare(b.label, currentLocale());
};

export function readConditions({ source, conditions }: Pick<ConnectionMapping, 'source' | 'conditions'>): MappingConditions {
  const fhir = source.protocol === 'FHIR';
  const places = new Map<string, { path: string; label: string; values: string[]; system?: string }>();
  for (const { path: condition, values } of conditions) {
    if (condition === 'resourceType') continue;
    const readable = readableConditionPath(condition);
    // A code and its system, or a reference and whom it points to, are one entry to a reader.
    const path = fhir ? fhirPlaceOf(readable).replace(/\.reference$/, '') : readable;
    const place = places.get(path) ?? { path, label: fhir ? describeFhirPath(source.type, path) : path, values: [] };
    if (!fhir || !readable.endsWith('.system')) place.values.push(...values);
    else if (values.length) place.system = codeSystemName(shortUrl(values[0]));
    places.set(path, place);
  }
  const list = [...places.values()].sort(fhir ? inOrder(source.type) : (a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
  const recognised = list.filter(({ values }) => values.length).map(({ label, values, system }) => ({ label, values, ...(system ? { system } : {}) }));
  const said = new Set(recognised.map(({ label }) => label));
  return { recognised, others: [...new Set(list.map(({ label }) => label))].filter((label) => !said.has(label)) };
}

export function namedPlaces(mapping: ConnectionMapping | undefined): NamedPlace[] {
  if (mapping?.source.protocol !== 'FHIR') return [];
  const { type } = mapping.source;
  const places = new Map<string, NamedPlace>();
  for (const { path: condition } of mapping.conditions) {
    const path = fhirPlaceOf(readableConditionPath(condition));
    const element = fhirElementOf(type, path);
    if (!element) continue;
    const key = `${element.path}|${/component\(([^)]*)\)/.exec(path)?.[1] ?? ''}`;
    // `code.coding` and, for a single code, `code.coding(33732-9)` are the same place. The short one says enough.
    if (path.length < (places.get(key)?.path.length ?? Infinity)) places.set(key, { path, label: describeFhirPath(type, path), element });
  }
  return [...places.values()].sort(inOrder(type));
}
