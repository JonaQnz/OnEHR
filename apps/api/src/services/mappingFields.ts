import type { FormElementLayout, MappingField } from 'core';
import { DOCUMENT_AUTHOR, DOCUMENT_TIME } from 'openehr-engine';
import type { parseWebTemplate } from '../parsers/webTemplateParser';

const VARIANTS: Record<string, string> = {
  DV_TEXT: 'Text', DV_CODED_TEXT: 'Auswahl', CODE_PHRASE: 'Code', DV_ORDINAL: 'Skala', DV_SCALE: 'Skala', DV_BOOLEAN: 'Ja/Nein',
  DV_QUANTITY: 'Messwert', DV_COUNT: 'Anzahl', DV_PROPORTION: 'Verhältnis', DV_DURATION: 'Dauer',
  DV_DATE_TIME: 'Zeitpunkt', DV_DATE: 'Datum', DV_TIME: 'Uhrzeit', DV_IDENTIFIER: 'Kennung',
  DV_URI: 'Link', DV_EHR_URI: 'Verweis', DV_MULTIMEDIA: 'Datei', DV_PARSABLE: 'Formatierter Text',
};
/** Attributes of the reference model, which templates carry without a name of their own. */
const TECHNICAL: Record<string, string> = { math_function: 'Art der Zusammenfassung', width: 'Zusammengefasster Zeitraum' };
const BOUND = /\/(lower|upper)$/;

/** Every document has them, though no template and no form lists them. */
const OF_THE_DOCUMENT: MappingField[] = [
  { flatPath: DOCUMENT_TIME, label: 'Zeitpunkt des Dokuments', rmType: 'DV_DATE_TIME', section: ['Dokumentkontext'], repeatable: false },
  { flatPath: DOCUMENT_AUTHOR, label: 'Verfasser des Dokuments', rmType: 'DV_TEXT', section: ['Dokumentkontext'], repeatable: false },
];

const isContext = (flatPath: string): boolean => flatPath.split('/')[1] === 'context';
const isInterval = (rmType: string): boolean => rmType.startsWith('DV_INTERVAL');
const overTime = (rmType: string): boolean => /DATE|TIME/.test(rmType);

function variantOf(rmType: string): string {
  if (!isInterval(rmType)) return VARIANTS[rmType] ?? rmType;
  if (overTime(rmType)) return 'Zeitraum';
  return `${VARIANTS[rmType.slice('DV_INTERVAL<'.length, -1)] ?? ''} von … bis`.trim();
}

/** The fields of a template with the headings under which a form would show them. */
export function describeTemplateFields(parsed: ReturnType<typeof parseWebTemplate>): MappingField[] {
  const fields = parsed.fields.flatMap((field) => (field.flatPath ? [{ ...field, flatPath: field.flatPath }] : []));
  const sections = new Map<string, string[]>();
  const walk = (node: FormElementLayout, above: string[]): void => {
    if (node.binding?.flatPath) sections.set(node.binding.flatPath, above);
    const own = node.type === 'container' && node.label ? [...above, node.label] : above;
    node.children?.forEach((child) => walk(child, own));
  };
  walk(parsed.layout as FormElementLayout, []);
  // The layout leaves out what belongs to the document as a whole. The parser has names for these groups.
  for (const { flatPath, parentName } of fields) if (isContext(flatPath)) sections.set(flatPath, (parentName ?? 'Dokumentkontext').split(' · '));
  // Of an entry with several data types the layout holds one. The others stand under the same heading.
  for (const { flatPath } of fields) {
    for (let path = flatPath; !sections.has(flatPath) && path.includes('/');) {
      path = path.slice(0, path.lastIndexOf('/'));
      const neighbour = [...sections].find(([known]) => known.startsWith(`${path}/`));
      if (neighbour) sections.set(flatPath, neighbour[1]);
    }
  }
  const entries = new Map<string, number>();
  for (const { openehrPath } of fields.filter(({ flatPath }) => !BOUND.test(flatPath))) entries.set(openehrPath, (entries.get(openehrPath) ?? 0) + 1);

  const described = fields.map((field): MappingField => {
    const bound = BOUND.exec(field.flatPath)?.[1];
    const words = overTime(field.rmType) ? { lower: 'Beginn', upper: 'Ende' } : { lower: 'von', upper: 'bis' };
    return {
      flatPath: field.flatPath,
      label: bound ? words[bound as 'lower' | 'upper'] : TECHNICAL[field.label] ?? field.label,
      rmType: field.rmType,
      section: sections.get(field.flatPath) ?? [],
      ...(!bound && (entries.get(field.openehrPath) ?? 0) > 1 ? { variant: variantOf(field.rmType) } : {}),
      repeatable: field.maxOccurrences !== 1,
      ...(field.options?.length ? { options: field.options.map(({ value, text }: { value: string; text: string }) => ({ code: String(value), text: String(text) })) } : {}),
    };
  });
  return [...described.filter(({ flatPath }) => !isContext(flatPath)), ...described.filter(({ flatPath }) => isContext(flatPath)), ...OF_THE_DOCUMENT];
}

/** Which kind of openEHR entry each field belongs to, e.g. "OBSERVATION". */
export function entryKindsOf(parsed: ReturnType<typeof parseWebTemplate>): string[] {
  return parsed.fields.flatMap(({ openehrPath }) => /.*openEHR-EHR-(OBSERVATION|EVALUATION|INSTRUCTION|ACTION|ADMIN_ENTRY)\./.exec(openehrPath)?.[1] ?? []);
}
