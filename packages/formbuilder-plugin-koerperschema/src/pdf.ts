/**
 * Drawing and findings as one PDF page, drawn with lines, so it prints sharp.
 * PDF knows the same curves as SVG; nothing else is needed for it.
 */
import { t } from 'plugin-api';
import { deflateSync } from 'node:zlib';
import { CAPTIONS, LINES, OUTLINE, VIEW } from './body';
import { arrows, badges, colourOf, numbered } from './draw';
import { format, regionOf, type Finding } from './text';

const [WIDTH, HEIGHT] = [595, 842]; // A4
const MARGIN = 48;
const SCALE = 0.98;
const TOP = 96;
/** From drawing to page; PDF counts upwards. */
const X = (x: number) => (WIDTH - VIEW[2] * SCALE) / 2 + x * SCALE;
const Y = (y: number) => HEIGHT - TOP - y * SCALE;
const n = (value: number) => String(Math.round(value * 100) / 100);

function rgb(colour: string, towardsWhite = 0): string {
  const parts = colour.startsWith('#') ? [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)) : colour.match(/\d+/g)!.map(Number);
  return parts.slice(0, 3).map((value) => n((value + (255 - value) * towardsWhite) / 255)).join(' ');
}

/** The paths of the drawing consist of M, C and Z only (see body.ts). */
function path(d: string): string {
  return [...d.matchAll(/([MCZ])([^MCZ]*)/g)].map(([, command, numbers]) => {
    if (command === 'Z') return 'h';
    const points = numbers.trim().split(/\s+/).map(Number);
    return `${points.map((value, index) => n(index % 2 ? Y(value) : X(value))).join(' ')} ${command === 'M' ? 'm' : 'c'}`;
  }).join(' ');
}
/** Whether two paths can touch at all, by the frame around their points. */
function near(a: string, b: string): boolean {
  const [one, two] = [a, b].map((d) => {
    const values = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const [xs, ys] = [0, 1].map((rest) => values.filter((_, index) => index % 2 === rest));
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  });
  return one[0] < two[1] && two[0] < one[1] && one[2] < two[3] && two[2] < one[3];
}
function circle(x: number, y: number, r: number): string {
  const k = r * 0.5523;
  return `${n(x + r)} ${n(y)} m ${[[x + r, y + k, x + k, y + r, x, y + r], [x - k, y + r, x - r, y + k, x - r, y], [x - r, y - k, x - k, y - r, x, y - r], [x + k, y - r, x + r, y - k, x + r, y]].map((points) => `${points.map(n).join(' ')} c`).join(' ')}`;
}

// The standard fonts know Western European text; anything else becomes a question mark.
const EXTRA: Record<string, number> = { '€': 0x80, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const SPELLED: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', '≥': '>=', '≤': '<=', '→': '->', '−': '-', '\u202f': ' ' };
/** Letters the fonts lack lose their mark ("Dvořák" becomes "Dvorák"), so names stay readable. */
const spelled = (text: string) => [...text.normalize('NFC')].map((char) => (char <= '\xff' || EXTRA[char] ? char : SPELLED[char] ?? char.normalize('NFD')[0])).join('');
const encode = (text: string) => [...text].map((char) => {
  const code = EXTRA[char] ?? char.codePointAt(0)!;
  return code < 0x20 ? '' : (code > 0xff || (code > 0x7e && code < 0xa0 && !EXTRA[char]) ? '?' : String.fromCharCode(code)).replace(/[\\()]/g, '\\$&');
}).join('');
/** Close to the widths of Helvetica; only used for line breaks and centring. */
const widthOf = (text: string, size: number) => [...text].reduce((sum, char) => sum + (/[ijltfI.,:;|!'()[\]/ ]/.test(char) ? 0.29 : /[mwMW–]/.test(char) ? 0.86 : /[A-ZÄÖÜ]/.test(char) ? 0.7 : 0.56), 0) * size;
const text = (raw: string, x: number, y: number, size: number, { bold = false, colour = '#172035', centre = false } = {}) => {
  const value = spelled(raw);
  return `BT /${bold ? 'B' : 'F'} ${size} Tf ${rgb(colour)} rg ${n(centre ? x - widthOf(value, size) / 2 : x)} ${n(y)} Td (${encode(value)}) Tj ET`;
};

function wrap(value: string, size: number, width: number): string[] {
  const lines = [''];
  for (const word of value.split(' ')) {
    const last = lines[lines.length - 1];
    if (last && widthOf(`${last} ${word}`, size) > width) lines.push(word); else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

export function sheet(entries: readonly Finding[], subtitle: string): Buffer {
  const findings = numbered(entries);
  const outline = OUTLINE.map(path);
  const drawing = [
    '1 J 1 j',
    `${rgb('#8ea1c6')} RG 1.5 w ${outline.map((part) => `${part} S`).join(' ')}`,
    `${rgb('#edf2fa')} rg ${outline.map((part) => `${part} f`).join(' ')}`,
    // Each part cuts for itself: mirrored parts turn the other way round and would cancel each other out.
    ...findings.flatMap(({ finding }) => finding.regions.map((id) => regionOf(id)!.path).flatMap((region) => OUTLINE.filter((part) => near(part, region)).map((part) => `q ${path(part)} W n ${rgb(colourOf(finding), 0.18)} rg ${path(region)} f Q`))),
    `${rgb('#7f93bb')} RG 0.5 w ${LINES.map((line) => `${path(line)} S`).join(' ')}`,
    ...arrows(findings).flatMap(({ from, middle, to, colour, head }) => {
      // PDF has cubic curves only.
      const third = (a: readonly [number, number]) => [a[0] + (2 / 3) * (middle[0] - a[0]), a[1] + (2 / 3) * (middle[1] - a[1])];
      const points = [third(from), third(to), to].flatMap(([x, y]) => [n(X(x)), n(Y(y))]).join(' ');
      const line = `${n(X(from[0]))} ${n(Y(from[1]))} m ${points} c S`;
      const tip = `${n(X(head[0][0]))} ${n(Y(head[0][1]))} m ${n(X(to[0]))} ${n(Y(to[1]))} l ${n(X(head[1][0]))} ${n(Y(head[1][1]))} l S`;
      return [`1 1 1 RG 4 w ${line} ${tip}`, `${rgb(colour)} RG 1.9 w [5 3.4] 0 d ${line} [] 0 d ${tip}`];
    }),
    ...badges(findings).map(({ at, number, finding }) => `1 1 1 rg ${rgb(colourOf(finding))} RG 1.5 w ${circle(X(at[0]), Y(at[1]), 5.6)} b ${text(String(number), X(at[0]), Y(at[1]) - 2.5, 7, { bold: true, centre: true })}`),
    ...CAPTIONS.map((caption) => text(caption.text, X(caption.x), Y(caption.y), 8, { colour: '#65718a', centre: true })),
  ].join('\n');

  const pages: string[][] = [[text(t('Körperschema'), MARGIN, HEIGHT - 56, 18, { bold: true }), text(subtitle, MARGIN, HEIGHT - 72, 9.5, { colour: '#65718a' }), drawing]];
  let y = Y(VIEW[3]) - 30;
  for (const { finding, number } of findings) {
    const lines = wrap(format(finding), 10, WIDTH - 2 * MARGIN - 20);
    if (y - lines.length * 13.5 < 60) { pages.push([]); y = HEIGHT - 60; }
    pages[pages.length - 1].push(`1 1 1 rg ${rgb(colourOf(finding))} RG 1.5 w ${circle(MARGIN + 6, y + 3.4, 6)} b ${text(String(number), MARGIN + 6, y + 0.8, 7.5, { bold: true, centre: true })}`,
      ...lines.map((line, index) => text(line, MARGIN + 20, y - index * 13.5, 10)));
    y -= lines.length * 13.5 + 5;
  }
  for (const [index, page] of pages.entries()) page.push(text(t('Rechts und links aus Sicht des Patienten{value}', { value: pages.length > 1 ? t(' · Seite {index} von {count}', { index: index + 1, count: pages.length }) : '' }), MARGIN, 36, 8, { colour: '#65718a' }));

  const objects: Buffer[] = [];
  const put = (content: string | Buffer) => objects.push(typeof content === 'string' ? Buffer.from(content, 'latin1') : content);
  put('<</Type/Catalog/Pages 2 0 R/Lang(de-DE)>>');
  put(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, index) => `${5 + index * 2} 0 R`).join(' ')}]>>`);
  put('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
  put('<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>');
  pages.forEach((page, index) => {
    const data = deflateSync(Buffer.from(page.join('\n'), 'latin1'));
    put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${WIDTH} ${HEIGHT}]/Resources<</Font<</F 3 0 R/B 4 0 R>>>>/Contents ${6 + index * 2} 0 R>>`);
    put(Buffer.concat([Buffer.from(`<</Length ${data.length}/Filter/FlateDecode>>stream\n`), data, Buffer.from('\nendstream')]));
  });
  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0].length;
  const offsets = objects.map((content, index) => {
    const object = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), content, Buffer.from('\nendobj\n')]);
    const at = offset;
    parts.push(object); offset += object.length;
    return at;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(parts);
}
