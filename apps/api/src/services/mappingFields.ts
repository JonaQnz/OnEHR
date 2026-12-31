import { currentLanguage, fieldsInLanguage, formInLanguage, msg, t } from 'core';
import type { FormElementLayout, MappingField } from 'core';
import { DOCUMENT_AUTHOR, DOCUMENT_TIME } from 'openehr-engine';
import type { parseWebTemplate } from '../parsers/webTemplateParser';

const VARIANTS: Record<string, string> = {
  DV_TEXT: 'Text', DV_CODED_TEXT: msg('Auswahl'), CODE_PHRASE: 'Code', DV_ORDINAL: msg('Skala'), DV_SCALE: msg('Skala'), DV_BOOLEAN: msg('Ja/Nein'),
  DV_QUANTITY: msg('Messwert'), DV_COUNT: msg('Anzahl'), DV_PROPORTION: msg('Verhältnis'), DV_DURATION: msg('Dauer'),
  DV_DATE_TIME: msg('Zeitpunkt'), DV_DATE: msg('Datum'), DV_TIME: msg('Uhrzeit'), DV_IDENTIFIER: msg('Kennung'),
  DV_URI: 'Link', DV_EHR_URI: msg('Verweis'), DV_MULTIMEDIA: msg('Datei'), DV_PARSABLE: msg('Formatierter Text'),
};
/** Attributes of the reference model, which templates carry without a name of their own. */
const TECHNICAL: Record<string, string> = { math_function: msg('Art der Zusammenfassung'), width: msg('Zusammengefasster Zeitraum') };
const BOUND = /\/(lower|upper)$/;

/** Every document has them, though no template and no form lists them. */
const OF_THE_DOCUMENT: MappingField[] = [
  { flatPath: DOCUMENT_TIME, label: msg('Zeitpunkt des Dokuments'), rmType: 'DV_DATE_TIME', section: [msg('Dokumentkontext')], repeatable: false },
  { flatPath: DOCUMENT_AUTHOR, label: msg('Verfasser des Dokuments'), rmType: 'DV_TEXT', section: [msg('Dokumentkontext')], repeatable: false },
];

const isContext = (flatPath: string): boolean => flatPath.split('/')[1] === 'context';
const isInterval = (rmType: string): boolean => rmType.startsWith('DV_INTERVAL');
const overTime = (rmType: string): boolean => /DATE|TIME/.test(rmType);

function variantOf(rmType: string): string {
  if (!isInterval(rmType)) return t(VARIANTS[rmType] ?? rmType);
  if (overTime(rmType)) return t('Zeitraum');
  return t('{VARIANTS} von … bis', { VARIANTS: t(VARIANTS[rmType.slice('DV_INTERVAL<'.length, -1)] ?? '') }).trim();
}

/** The fields of a template with the headings under which a form would show them, in the language of the reader. */
export function describeTemplateFields(parsed: ReturnType<typeof parseWebTemplate>): MappingField[] {
  const { layout } = formInLanguage({ layout: parsed.layout as FormElementLayout }, currentLanguage());
  const fields = fieldsInLanguage(parsed.fields, currentLanguage()).flatMap((field) => (field.flatPath ? [{ ...field, flatPath: field.flatPath }] : []));
  const sections = new Map<string, string[]>();
  const walk = (node: FormElementLayout, above: string[]): void => {
    if (node.binding?.flatPath) sections.set(node.binding.flatPath, above);
    const own = node.type === 'container' && node.label ? [...above, node.label] : above;
    node.children?.forEach((child) => walk(child, own));
  };
  walk(layout, []);
  // The layout leaves out what belongs to the document as a whole. The parser has names for these groups.
  for (const { flatPath, parentName } of fields) if (isContext(flatPath)) sections.set(flatPath, (parentName ?? t('Dokumentkontext')).split(' · '));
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
    const words = overTime(field.rmType) ? { lower: t('Beginn'), upper: t('Ende') } : { lower: t('von'), upper: t('bis') };
    return {
      flatPath: field.flatPath,
      label: bound ? words[bound as 'lower' | 'upper'] : TECHNICAL[field.label] ? t(TECHNICAL[field.label]) : field.label,
      rmType: field.rmType,
      section: sections.get(field.flatPath) ?? [],
      ...(!bound && (entries.get(field.openehrPath) ?? 0) > 1 ? { variant: variantOf(field.rmType) } : {}),
      repeatable: field.maxOccurrences !== 1,
      ...(field.options?.length ? { options: field.options.map(({ value, text }: { value: string; text: string }) => ({ code: String(value), text: String(text) })) } : {}),
    };
  });
  return [...described.filter(({ flatPath }) => !isContext(flatPath)), ...described.filter(({ flatPath }) => isContext(flatPath)), ...OF_THE_DOCUMENT.map((field) => ({ ...field, label: t(field.label), section: field.section.map((heading) => t(heading)) }))];
}

/** Which kind of openEHR entry each field belongs to, e.g. "OBSERVATION". */
export function entryKindsOf(parsed: ReturnType<typeof parseWebTemplate>): string[] {
  return parsed.fields.flatMap(({ openehrPath }) => /.*openEHR-EHR-(OBSERVATION|EVALUATION|INSTRUCTION|ACTION|ADMIN_ENTRY)\./.exec(openehrPath)?.[1] ?? []);
}
