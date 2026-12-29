/**
 * Findings on the body and the text that stands for them in the form.
 *
 * The text is the only thing that is stored. It is written so that a person
 * reads it easily and this file reads it back: the drawing is made from it.
 * A line that would not come out word for word the same is somebody's own and
 * stays as it is.
 *
 *   Schmerz: Knie links, Wade links – Stärke 7/10, stechend, strahlt aus nach Ferse links (hinten)
 *
 * Runs on the server and in the page.
 */
import { REGIONS, type Region } from './body';

export interface WordGroup { title: string; words: readonly string[]; /** Only one of them applies. */ one?: true }
export interface Kind {
  id: string;
  name: string;
  /** Severity from 0 to 10. */
  level?: true;
  /** May spread to other regions. */
  spread?: true;
  size?: true;
  groups: readonly WordGroup[];
}

export const KINDS: readonly Kind[] = [
  { id: 'pain', name: 'Schmerz', level: true, spread: true, groups: [
    { title: 'Art', words: ['stechend', 'brennend', 'dumpf', 'ziehend', 'pochend', 'krampfartig', 'elektrisierend'] },
    { title: 'Wann', words: ['dauerhaft', 'anfallsartig', 'in Ruhe', 'bei Bewegung', 'bei Berührung', 'nachts'] },
  ] },
  { id: 'wound', name: 'Wunde', size: true, groups: [
    { title: 'Art', one: true, words: ['Schürfwunde', 'Schnittwunde', 'Platzwunde', 'Bisswunde', 'Verbrennung', 'Operationswunde', 'Ulkus', 'Dekubitus'] },
    { title: 'Zustand', words: ['trocken', 'nässend', 'blutend', 'eitrig', 'belegt', 'gerötet', 'überwärmt'] },
  ] },
  { id: 'skin', name: 'Hautbefund', size: true, groups: [
    { title: 'Art', words: ['Rötung', 'Ausschlag', 'Blasen', 'Hämatom', 'Schuppung', 'Muttermal'] },
    { title: 'Merkmale', words: ['juckend', 'schmerzhaft', 'nässend', 'überwärmt'] },
  ] },
  { id: 'swelling', name: 'Schwellung', groups: [{ title: 'Merkmale', words: ['weich', 'derb', 'eindrückbar', 'gerötet', 'überwärmt', 'druckschmerzhaft'] }] },
  { id: 'sensation', name: 'Gefühlsstörung', spread: true, groups: [{ title: 'Art', words: ['Taubheit', 'Kribbeln', 'Brennen', 'Überempfindlichkeit'] }, { title: 'Wann', words: ['dauerhaft', 'zeitweise', 'nachts'] }] },
  { id: 'scar', name: 'Narbe', size: true, groups: [{ title: 'Merkmale', words: ['reizlos', 'gerötet', 'verhärtet', 'eingezogen', 'druckschmerzhaft'] }] },
];
/** Pressure ulcers are graded; no other wound uses these words. */
export const GRADED = 'Dekubitus';
export const GRADES = ['Kategorie I', 'Kategorie II', 'Kategorie III', 'Kategorie IV'] as const;
export const SIZES = [['length', 'Länge'], ['width', 'Breite'], ['depth', 'Tiefe']] as const;
export type SizeKey = (typeof SIZES)[number][0];

export interface Finding {
  kind: string;
  regions: string[];
  level?: number;
  words: string[];
  grade?: string;
  /** In cm. */
  size?: Partial<Record<SizeKey, number>>;
  /** Regions it spreads to. */
  to: string[];
  note: string;
}
/** One line: a finding, or a text of the person's own. */
export type Entry = Finding | string;
export const isFinding = (entry: Entry): entry is Finding => typeof entry !== 'string';

const BY_ID = new Map(REGIONS.map((region) => [region.id, region]));
export const regionOf = (id: string): Region | undefined => BY_ID.get(id);
export const kindOf = (id: string): Kind | undefined => KINDS.find((kind) => kind.id === id);

const SIDES = { l: 'links', r: 'rechts' } as const;
const named = (region: Region, side: string | undefined) => [region.name, side, region.detail && `(${region.detail})`].filter(Boolean).join(' ');
export const labelOf = (region: Region): string => named(region, region.side && SIDES[region.side]);
const BY_LABEL = new Map<string, string[]>();
for (const region of REGIONS) {
  BY_LABEL.set(labelOf(region), [region.id]);
  if (region.side === 'l') BY_LABEL.set(named(region, 'beidseits'), [region.id, region.mirror!]);
}

/** "Knie beidseits" instead of naming both. */
export function labelsOf(ids: readonly string[]): string[] {
  const done = new Set<string>();
  return ids.flatMap((id) => {
    const region = BY_ID.get(id);
    if (!region || done.has(id)) return [];
    done.add(id);
    if (!region.mirror || !ids.includes(region.mirror)) return [labelOf(region)];
    done.add(region.mirror);
    return [named(region, 'beidseits')];
  });
}

const decimal = (value: number) => String(value).replace('.', ',');
/** What separates findings and details must not come from a note. */
export const cleanNote = (note: string) => note.replace(/;/g, ',').replace(/\s+/g, ' ').replace(/(?:, ?)+/g, (commas) => (commas.length > 1 ? ', ' : ',')).replace(/^[\s,]+|[\s,]+$/g, '');

export function format(finding: Finding): string {
  const kind = kindOf(finding.kind);
  if (!kind) return '';
  const wordsOf = (group: WordGroup | undefined) => (group ? group.words.filter((word) => finding.words.includes(word)) : []);
  const [first, ...others] = kind.groups;
  const to = kind.spread ? labelsOf(finding.to) : [];
  const details = [
    ...(kind.level && finding.level !== undefined ? [`Stärke ${finding.level}/10`] : []),
    ...wordsOf(first),
    ...(finding.grade && finding.words.includes(GRADED) ? [finding.grade] : []),
    ...(kind.size ? SIZES.flatMap(([key, label]) => (finding.size?.[key] ? [`${label} ${decimal(finding.size[key]!)} cm`] : [])) : []),
    ...others.flatMap(wordsOf),
    ...(to.length ? [`strahlt aus nach ${to.join(' und ')}`] : []),
    ...(cleanNote(finding.note) ? [cleanNote(finding.note)] : []),
  ];
  return `${kind.name}: ${labelsOf(finding.regions).join(', ')}${details.length ? ` – ${details.join(', ')}` : ''}`;
}

const regionsIn = (labels: readonly string[]): string[] | undefined => {
  const found = labels.map((label) => BY_LABEL.get(label));
  return found.every((ids) => ids) ? found.flatMap((ids) => ids!) : undefined;
};

/** Reads one detail into the finding; false if it is none of ours. */
function take(kind: Kind, finding: Finding, detail: string): boolean {
  const level = kind.level && detail.match(/^Stärke (\d|10)\/10$/);
  const size = kind.size && detail.match(/^(Länge|Breite|Tiefe) (\d+(?:,\d+)?) cm$/);
  const to = kind.spread && detail.startsWith('strahlt aus nach ') ? regionsIn(detail.slice(17).split(' und ')) : undefined;
  if (level) finding.level = Number(level[1]);
  else if (kind.groups.some((group) => group.words.includes(detail))) finding.words.push(detail);
  else if ((GRADES as readonly string[]).includes(detail)) finding.grade = detail;
  else if (size) finding.size = { ...finding.size, [SIZES.find(([, label]) => label === size[1])![0]]: Number(size[2].replace(',', '.')) };
  else if (to) finding.to = to;
  else return false;
  return true;
}

/** The most details a finding can have besides its note: all words, severity, grade, sizes and where it spreads to. */
const choicesOf = (kind: Kind) => kind.groups.reduce((sum, group) => sum + group.words.length, 3 + SIZES.length);

function parse(line: string): Finding | undefined {
  const [, name, rest] = line.match(/^([^:]+): (.+)$/) || [];
  const kind = KINDS.find((entry) => entry.name === name);
  if (!kind) return undefined;
  const cut = rest.indexOf(' – ');
  const regions = regionsIn((cut < 0 ? rest : rest.slice(0, cut)).split(', '));
  if (!regions) return undefined;
  const details = cut < 0 ? [] : rest.slice(cut + 3).split(', ');
  // A note may begin with a word that also has a button ("nachts, dumpf"). The most that
  // comes out word for word the same counts as chosen, the rest is the note. Every choice
  // appears once, so a long text never needs more tries than there are choices.
  for (let taken = Math.min(details.length, choicesOf(kind)); taken >= 0; taken -= 1) {
    const finding: Finding = { kind: kind.id, regions, words: [], to: [], note: details.slice(taken).join(', ') };
    if (details.slice(0, taken).every((detail) => take(kind, finding, detail)) && format(finding) === line) return finding;
  }
  return undefined;
}

/** A field of one line keeps its entries side by side. */
const separator = (single: boolean) => (single ? '; ' : '\n');
export function readText(text: string, single: boolean): Entry[] {
  // trimEnd, not a pattern: that would look through every long gap again from each of its blanks.
  const plain = text.replace(/\r\n?/g, '\n').trimEnd();
  return plain ? plain.split(separator(single)).map((line) => parse(line) || line) : [];
}
export function writeText(entries: readonly Entry[], single: boolean): string {
  return entries.map((entry) => (isFinding(entry) ? format(entry) : entry)).join(separator(single)).trimEnd();
}

/**
 * Somebody typed in the form while the drawing changed as well. Their text
 * stays; what the drawing took away since `before` goes, what it added comes.
 */
export function merge(before: readonly Entry[], mine: readonly Entry[], theirs: readonly Entry[]): Entry[] {
  const line = (entry: Entry) => (isFinding(entry) ? format(entry) : entry);
  const [old, now] = [before.map(line), mine.map(line)];
  const kept = theirs.filter((entry) => !old.includes(line(entry)) || now.includes(line(entry)));
  const there = kept.map(line);
  return [...kept, ...mine.filter((entry) => !old.includes(line(entry)) && !there.includes(line(entry)))];
}
