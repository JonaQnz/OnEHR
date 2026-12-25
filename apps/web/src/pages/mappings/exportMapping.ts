import { describeFhirPath, fhirResourceLabel, type MappingTemplateDetail } from 'core';
import { sectionOf, type FlowField } from './flowModel';
import { formNames, templateTitle, typeTitle } from './titles';

const OUTCOME = { arrives: 'kommt an', lost: 'geht verloren', unclear: 'unklar', untested: 'nicht geprüft' } as const;
const PLAN = { open: 'noch offen', done: 'umgesetzt', differs: 'kommt woanders an' } as const;
const nameOf = ({ label, variant }: FlowField): string => (variant ? `${label} (${variant})` : label);

/** A cell that spreadsheets read as text, also when it starts like a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** All fields as a table for Excel: semicolons and a byte order mark, as German Excel expects them. */
export function mappingCsv(detail: Pick<MappingTemplateDetail, 'templateId' | 'resourceType'>, fields: readonly FlowField[]): string {
  const head = ['Gruppe', 'Feld', 'Datentyp', 'Formulare', 'Ergebnis', 'FHIR-Ziel', 'FHIR-Ziel in Worten', 'Übersetzung', 'Geplantes Ziel', 'Stand der Planung', 'Hinweis', 'openEHR-Pfad'];
  const rows = fields.map((field) => {
    const targets = field.result?.targets ?? [];
    return [
      sectionOf(field), nameOf(field), typeTitle(field.rmType), formNames(field.forms).join(', '), OUTCOME[field.outcome],
      targets.map(({ path }) => `${detail.resourceType}.${path}`).join('\n'), targets.map(({ path }) => describeFhirPath(detail.resourceType ?? '', path)).join('\n'),
      targets.flatMap(({ translations }) => translations ?? []).map(({ text, values }) => `${text} → ${values.join(', ') || 'nichts'}`).join('\n'),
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
  const now = (field: FlowField): string => (field.outcome === 'arrives' ? field.result?.targets.map(({ path }) => `\`${path}\``).join(', ') || 'kommt an' : OUTCOME[field.outcome]);
  return [
    `# Mapping-Wünsche: ${templateTitle(detail.templateId)} nach FHIR ${type}`,
    '',
    `- Template: \`${detail.templateId}\``,
    `- FHIR-Ressource: \`${type}\` (${fhirResourceLabel(type)})`,
    detail.resourceType ? `- Heutiges Mapping: ${detail.run?.mappingVersion ? `Version ${detail.run.mappingVersion}` : 'vorhanden'}` : '- Heutiges Mapping: keines, es muss neu angelegt werden',
    ...(detail.run ? [`- Geprüft am ${new Date(detail.run.startedAt).toLocaleDateString('de-DE')} mit einem Probelauf`] : []),
    '',
    '| Feld | Soll nach | Heute | Hinweis | openEHR-Pfad |',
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
