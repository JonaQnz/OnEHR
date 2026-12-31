import { t } from 'plugin-api';
import type { PluginPatientInput } from 'plugin-api';

/** A message onEHR cannot use, with a text for the people who run the sending system. */
export class MessageError extends Error {}

interface Separators { field: string; component: string; repetition: string; escape: string; subcomponent: string }
export interface Message { separators: Separators; segments: string[][]; type: string; event: string; controlId: string; charset: string }

const CHARSETS: Record<string, string> = {
  '': '', ASCII: 'latin1', '8859/1': 'latin1', '8859/15': 'iso-8859-15', 'UNICODE UTF-8': 'utf-8', 'UTF-8': 'utf-8', UTF8: 'utf-8', UNICODE: 'utf-8',
};

/** The header is plain ASCII, so it can be read before the character set is known. */
export function decode(data: Buffer, fallback = 'latin1'): string {
  const header = data.toString('latin1').split(/[\r\n]/, 1)[0];
  const named = (header.split(header[3] || '|')[17] || '').split(header[4] || '^')[0].split('~')[0].trim().toUpperCase();
  const charset = CHARSETS[named] ?? undefined;
  if (charset === undefined) throw new MessageError(t('Der Zeichensatz „{named}“ (MSH-18) wird nicht unterstützt.', { named }));
  const text = new TextDecoder(charset || fallback).decode(data);
  if (text.includes('\ufffd')) throw new MessageError(t('Die Nachricht enthält Zeichen, die nicht zum angegebenen Zeichensatz passen (MSH-18).'));
  return text;
}

export function parse(text: string): Message {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/).map((line) => line.trimStart()).filter(Boolean);
  const header = lines[0] || '';
  if (!/^MSH[^\w\s]{4}/.test(header) && !/^MSH[^\w\s]{5}/.test(header)) throw new MessageError(t('Das ist keine HL7-v2-Nachricht: Sie muss mit MSH beginnen.'));
  const field = header[3];
  const [component = '^', repetition = '~', escape = '\\', subcomponent = '&'] = header.slice(4).split(field, 1)[0];
  const separators = { field, component, repetition, escape, subcomponent };
  // MSH-1 is the separator itself; with it in place, index n is field n everywhere.
  const segments = lines.map((line) => { const fields = line.split(field); return fields[0] === 'MSH' ? ['MSH', field, ...fields.slice(1)] : fields; });
  const [type = '', event = ''] = (segments[0][9] || '').split(component);
  return { separators, segments, type, event: event || (segments.find((segment) => segment[0] === 'EVN')?.[1] || ''), controlId: segments[0][10] || '', charset: segments[0][18] || '' };
}

function unescape(value: string, { escape, field, component, repetition, subcomponent }: Separators): string {
  if (!value.includes(escape)) return value;
  const sign = escape.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return value.replace(new RegExp(`${sign}([^${sign}]*)${sign}`, 'g'), (_all, code: string) => {
    const known: Record<string, string> = { F: field, S: component, T: subcomponent, R: repetition, E: escape, '.br': ' ' };
    return known[code] ?? '';
  });
}
/** Nothing a name or a number consists of, and the database refuses some of it (a zero byte). */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** A field as repetitions of components; only the first subcomponent counts, `""` means "deleted". */
function read(message: Message, segment: string[] | undefined, index: number): string[][] {
  const { repetition, component, subcomponent } = message.separators;
  return (segment?.[index] || '').split(repetition).filter(Boolean).map((part) => part.split(component).map((item) => {
    const value = unescape(item.split(subcomponent, 1)[0], message.separators).trim();
    if (CONTROL.test(value)) throw new MessageError(t('Unerlaubtes Steuerzeichen in {segment}-{index}.', { segment: segment![0], index }));
    return value === '""' ? '' : value;
  }));
}

export interface IdentifierRule { idType?: string; namespace?: string }
export function identifier(message: Message, segment: string[] | undefined, index: number, { idType = 'PI' }: IdentifierRule, where: string): string {
  const entries = read(message, segment, index).filter((entry) => entry[0]);
  if (!entries.length) throw new MessageError(t('Die Patientennummer fehlt ({where}).', { where }));
  const wanted = entries.find((entry) => (entry[4] || '').toUpperCase() === idType.toUpperCase());
  // A single number without a type can only be the one.
  const chosen = wanted || (entries.length === 1 && !entries[0][4] ? entries[0] : undefined);
  if (!chosen) throw new MessageError(t('Keine Patientennummer der Art „{idType}“ ({where}). In der Nachricht: {entries}.', { idType, where, entries: entries.map((entry) => entry[4] || t('ohne Art')).join(', ') }));
  return chosen[0];
}

const GENDERS: Record<string, PluginPatientInput['gender']> = { M: 'male', F: 'female', W: 'female', O: 'other', D: 'other', X: 'other', A: 'other', U: 'unknown', N: 'unknown' };

export function patientOf(message: Message, rule: IdentifierRule = {}): PluginPatientInput {
  const pid = message.segments.find((segment) => segment[0] === 'PID');
  if (!pid) throw new MessageError(t('Die Nachricht hat kein PID-Segment.'));
  const patientId = identifier(message, pid, 3, rule, 'PID-3');
  const names = read(message, pid, 5);
  // The legal name before a maiden or an artist's name.
  const name = names.find((entry) => entry[6] === 'L') || names.find((entry) => !entry[6]) || names[0] || [];
  if (!name[0]) throw new MessageError(t('Der Nachname fehlt (PID-5).'));
  const birth = (read(message, pid, 7)[0]?.[0] || '').match(/^(\d{4})(\d{2})(\d{2})/);
  const gender = GENDERS[(read(message, pid, 8)[0]?.[0] || '').toUpperCase()];
  return {
    patientId, lastName: name[0], firstName: [name[1], name[2]].filter(Boolean).join(' '),
    ...(rule.namespace ? { namespace: rule.namespace } : {}), ...(birth ? { birthDate: birth.slice(1, 4).join('-') } : {}), ...(gender ? { gender } : {}),
  };
}

/** What a merge names as the number that is no longer used. */
export function replacedNumber(message: Message, rule: IdentifierRule = {}): string {
  return identifier(message, message.segments.find((segment) => segment[0] === 'MRG'), 1, rule, 'MRG-1');
}

const stamp = (date: Date) => date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
export type AckCode = 'AA' | 'AE' | 'AR';

/** AA: taken over. AE: something is wrong with this message. AR: not possible right now. */
export function acknowledge(message: Message | undefined, code: AckCode, text = '', now = new Date()): Buffer {
  const { field, component, repetition, escape, subcomponent } = message?.separators || { field: '|', component: '^', repetition: '~', escape: '\\', subcomponent: '&' };
  const head = message?.segments[0] || [];
  const safe = text.replace(/[\r\n]+/g, ' ').split('').map((sign) => (
    sign === escape ? `${escape}E${escape}` : sign === field ? `${escape}F${escape}` : sign === component ? `${escape}S${escape}` : sign === repetition ? `${escape}R${escape}` : sign === subcomponent ? `${escape}T${escape}` : sign)).join('').slice(0, 400);
  const msh = ['MSH', `${component}${repetition}${escape}${subcomponent}`, head[5] || 'onEHR', head[6] || '', head[3] || '', head[4] || '', stamp(now), '',
    ['ACK', message?.event].filter(Boolean).join(component), `ONEHR${now.getTime()}${Math.floor(Math.random() * 1e6)}`, head[11] || 'P', head[12] || '2.5', '', '', '', '', '', message?.charset || ''];
  const body = `${msh.join(field).replace(new RegExp(`\\${field}+$`), '')}\r${['MSA', code, message?.controlId || '', safe].join(field).replace(new RegExp(`\\${field}+$`), '')}\r`;
  return Buffer.from(body, /UTF|UNICODE/i.test(message?.charset || '') ? 'utf8' : 'latin1');
}
