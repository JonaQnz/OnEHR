import { currentLocale, describeFhirPath, fhirResourceLabel, type MappingTemplateDetail, t } from 'core';
import { sectionOf, type FlowField } from './flowModel';
import { formNames, templateTitle, typeTitle } from './titles';

const OUTCOME = { arrives: t('kommt an'), lost: t('geht verloren'), unclear: t('unklar'), untested: t('nicht geprüft') } as const;
const PLAN = { open: t('noch offen'), done: t('umgesetzt'), differs: t('kommt woanders an') } as const;
const nameOf = ({ label, variant }: FlowField): string => (variant ? `${label} (${variant})` : label);

/** A cell that spreadsheets read as text, also when it starts like a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** All fields as a table for Excel: semicolons and a byte order mark, as German Excel expects them. */
export function mappingCsv(detail: Pick<MappingTemplateDetail, 'templateId' | 'resourceType'>, fields: readonly FlowField[]): string {
  const head = [t('Gruppe'), t('Feld'), t('Datentyp'), t('Formulare'), t('Ergebnis'), t('FHIR-Ziel'), t('FHIR-Ziel in Worten'), t('Übersetzung'), t('Geplantes Ziel'), t('Stand der Planung'), t('Hinweis'), t('openEHR-Pfad')];
  const rows = fields.map((field) => {
    const targets = field.result?.targets ?? [];
    return [
      sectionOf(field), nameOf(field), typeTitle(field.rmType), formNames(field.forms).join(', '), OUTCOME[field.outcome],
      targets.map(({ path }) => `${detail.resourceType}.${path}`).join('\n'), targets.map(({ path }) => describeFhirPath(detail.resourceType ?? '', path)).join('\n'),
      targets.flatMap(({ translations }) => translations ?? []).map(({ text, values }) => `${text} → ${values.join(', ') || t('nichts')}`).join('\n'),
      field.plan ? `${field.plan.resourceType}.${field.plan.targetPath}` : '', field.plan ? PLAN[field.plan.state] : '', field.plan?.note ?? '', field.flatPath,
    ];
  });
  return `\uFEFF${[head, ...rows].map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`;
}

const line = (value: string): string => value.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/** What still has to be built in the connected system, as a request that can go into a ticket. */
export function mappingWishes(detail: Pick<MappingTemplateDetail, 'templateId' | 'resourceType' | 'run'>, fields: readonly FlowField[]): string {
  const open = fields.flatMap((field) => (field.plan && field.plan.state !== 'done' ? [{ field, plan: field.plan }] : []));
  const type = detail.resourceType ?? open[0]?.plan.resourceType ?? '';
  const now = (field: FlowField): string => (field.outcome === 'arrives' ? field.result?.targets.map(({ path }) => `\`${path}\``).join(', ') || t('kommt an') : OUTCOME[field.outcome]);
  return [
    t('# Mapping-Wünsche: {templateTitle} nach FHIR {type}', { templateTitle: templateTitle(detail.templateId), type }),
    '',
    `- Template: \`${detail.templateId}\``,
    t('- FHIR-Ressource: `{type}` ({fhirResourceLabel})', { type, fhirResourceLabel: fhirResourceLabel(type) }),
    detail.resourceType ? t('- Heutiges Mapping: {value}', { value: detail.run?.mappingVersion ? `Version ${detail.run.mappingVersion}` : t('vorhanden') }) : t('- Heutiges Mapping: keines, es muss neu angelegt werden'),
    ...(detail.run ? [t('- Geprüft am {toLocaleDateString} mit einem Probelauf', { toLocaleDateString: new Date(detail.run.startedAt).toLocaleDateString(currentLocale()) })] : []),
    '',
    t('| Feld | Soll nach | Heute | Hinweis | openEHR-Pfad |'),
    '| --- | --- | --- | --- | --- |',
    ...open.map(({ field, plan }) => `| ${[line(`${sectionOf(field)} › ${nameOf(field)}`), `\`${plan.targetPath}\` (${describeFhirPath(plan.resourceType, plan.targetPath)})`, now(field), line(plan.note ?? ''), `\`${field.flatPath}\``].join(' | ')} |`),
    '',
  ].join('\n');
}

export function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
