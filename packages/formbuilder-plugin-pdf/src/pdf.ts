/**
 * Lays out a form or a doctor's letter on A4 with pdf-lib. Uses the PDF
 * standard fonts, so nothing needs to be embedded; characters they cannot
 * show are replaced (see `printable`).
 */
import { currentLocale, t } from 'plugin-api';
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import type { DocumentSection } from './document';

export interface Letterhead {
  organisation?: string;
  department?: string;
  address?: string;
  contact?: string;
}
export interface Signature { name?: string; role?: string; place?: string }
export interface PatientInfo { name?: string; birthDate?: string; gender?: string; identifier?: string }
export interface PdfInput {
  kind: 'form' | 'letter';
  title: string;
  letterhead: Letterhead;
  signature: Signature;
  footer?: string;
  patient?: PatientInfo;
  recipient?: string;
  draft: boolean;
  date: Date;
  sections: DocumentSection[];
}

const A4: [number, number] = [595.28, 841.89];
const MM = 72 / 25.4;
const LEFT = 25 * MM; const RIGHT = 20 * MM; const TOP = 15 * MM; const BOTTOM = 22 * MM;
const WIDTH = A4[0] - LEFT - RIGHT;
const INK = rgb(0.1, 0.12, 0.16); const MUTED = rgb(0.38, 0.42, 0.48); const RULE = rgb(0.75, 0.78, 0.82);

// WinAnsi (the standard fonts' encoding) beyond Latin-1.
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const REPLACE: Record<string, string> = { '≥': '>=', '≤': '<=', '→': '->', '←': '<-', '≠': '!=', '±': '±', '×': 'x', '·': '·', '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ', '−': '-', '‐': '-', '‑': '-', '✓': 'x', '✔': 'x',
  'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'ħ': 'h', 'Ħ': 'H', 'ŧ': 't', 'Ŧ': 'T', 'ə': 'e', 'Ə': 'E', 'ẞ': 'SS',
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'Δ': 'Delta', 'κ': 'kappa', 'λ': 'lambda', 'μ': 'µ', 'ω': 'omega', '\u200b': '', '\ufeff': '' };

const drawable = (char: string) => { const code = char.codePointAt(0)!; return char === '\n' || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(char); };

function drawn(char: string): string | undefined {
  if (REPLACE[char] !== undefined) return REPLACE[char];
  if (drawable(char)) return char;
  // "Ş" is an "S" with a mark, "₂" a small "2": the plain letter reads better than a gap in a name.
  const plain = [...char.normalize('NFKD')].filter((part) => !/\p{M}/u.test(part)).join('');
  return plain && plain !== char && [...plain].every(drawable) ? plain : undefined;
}

const tidy = (text: string) => [...text.replace(/\t/g, '    ').replace(/\r\n?/g, '\n').normalize('NFC')];

/** Only what the standard fonts can draw. */
export function printable(text: string): string {
  return tidy(text).map((char) => drawn(char) ?? '?').join('');
}

/** Characters that come out as "?", e.g. Cyrillic or Arabic ones. */
export function undrawable(text: string): string[] {
  return [...new Set(tidy(text).filter((char) => drawn(char) === undefined && !/\p{C}/u.test(char)))];
}

const shownDate = (date: Date) => date.toLocaleDateString(currentLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of printable(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(/ +/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue; }
      if (line) lines.push(line);
      // A word longer than the line is cut.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        lines.push(rest.slice(0, cut)); rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

class Writer {
  page!: PDFPage;
  y = 0;
  readonly pages: PDFPage[] = [];
  constructor(private readonly pdf: PDFDocument, readonly regular: PDFFont, readonly bold: PDFFont, private readonly header: (writer: Writer, first: boolean) => void) { this.newPage(); }

  newPage() {
    this.page = this.pdf.addPage(A4);
    this.pages.push(this.page);
    this.y = A4[1] - TOP;
    this.header(this, this.pages.length === 1);
  }
  need(height: number) { if (this.y - height < BOTTOM) this.newPage(); }
  text(value: string, { x = LEFT, size = 10, font = this.regular, color = INK, width = WIDTH, gap = 1.35, right = false } = {}) {
    for (const line of wrap(value, font, size, width)) {
      this.need(size * gap);
      this.y -= size * gap;
      const drawX = right ? x + width - font.widthOfTextAtSize(line, size) : x;
      this.page.drawText(line, { x: drawX, y: this.y + size * 0.25, size, font, color });
    }
  }
  space(height: number) { this.y -= height; }
  rule(x = LEFT, width = WIDTH) { this.page.drawLine({ start: { x, y: this.y }, end: { x: x + width, y: this.y }, thickness: 0.6, color: RULE }); }
}

function drawLetterhead(writer: Writer, input: PdfInput, first: boolean) {
  const { organisation, department, address, contact } = input.letterhead;
  const lines = [department, address, contact].filter(Boolean).join('\n');
  const startY = writer.y;
  if (organisation) writer.text(organisation, { size: first ? 14 : 10, font: writer.bold });
  if (first && lines) writer.text(lines, { size: 8.5, color: MUTED, gap: 1.3 });
  if (input.draft) {
    const label = t('ENTWURF');
    writer.page.drawText(label, { x: LEFT + WIDTH - writer.bold.widthOfTextAtSize(label, 10), y: startY - 12, size: 10, font: writer.bold, color: rgb(0.7, 0.33, 0.04) });
    writer.y = Math.min(writer.y, startY - 13); // without a letterhead nothing else has moved the line below the mark
  }
  if (organisation || (first && lines) || input.draft) { writer.space(6); writer.rule(); writer.space(10); }
}

function drawPatient(writer: Writer, patient: PatientInfo | undefined) {
  if (!patient) return;
  const parts = [
    [t('Patient/in'), patient.name], [t('Geboren am'), patient.birthDate], [t('Geschlecht'), patient.gender], [t('Patienten-ID'), patient.identifier],
  ].filter(([, value]) => value) as Array<[string, string]>;
  if (!parts.length) return;
  const top = writer.y;
  const height = 8 + Math.ceil(parts.length / 2) * 13 + 6;
  writer.need(height);
  writer.page.drawRectangle({ x: LEFT, y: writer.y - height, width: WIDTH, height, color: rgb(0.96, 0.97, 0.98), borderColor: RULE, borderWidth: 0.6 });
  writer.space(8);
  for (let i = 0; i < parts.length; i += 2) {
    writer.space(13);
    parts.slice(i, i + 2).forEach(([label, value], column) => {
      const x = LEFT + 8 + column * (WIDTH / 2);
      writer.page.drawText(printable(`${label}:`), { x, y: writer.y + 3, size: 8.5, font: writer.regular, color: MUTED });
      writer.page.drawText(printable(value), { x: x + 64, y: writer.y + 3, size: 10, font: writer.bold, color: INK });
    });
  }
  writer.y = top - height - 12;
}

function drawSections(writer: Writer, sections: DocumentSection[], kind: PdfInput['kind'], depth = 0) {
  const labelWidth = WIDTH * 0.36;
  for (const section of sections) {
    if (section.title) {
      writer.need(40);
      writer.space(depth || section.title.endsWith('.') ? 4 : 10);
      writer.text(section.title, { size: depth || section.title.endsWith('.') ? 10 : 11.5, font: writer.bold, x: LEFT + depth * 10, width: WIDTH - depth * 10 });
      if (!depth && !section.title.endsWith('.')) { writer.space(3); writer.rule(); writer.space(2); }
    }
    for (const line of section.lines) {
      const indent = LEFT + depth * 10;
      const available = WIDTH - depth * 10;
      if (line.long) {
        writer.text(line.label, { size: 9, font: writer.bold, x: indent, width: available, color: kind === 'letter' ? INK : MUTED });
        writer.text(line.value || '–', { x: indent, width: available });
        writer.space(4);
        continue;
      }
      const labelLines = wrap(line.label, writer.regular, 9, labelWidth - 8);
      const valueLines = wrap(line.value || '–', writer.regular, 10, available - labelWidth);
      const rows = Math.max(labelLines.length, valueLines.length);
      writer.need(rows * 13.5 + 2);
      for (let i = 0; i < rows; i += 1) {
        writer.space(13.5);
        if (labelLines[i]) writer.page.drawText(labelLines[i], { x: indent, y: writer.y + 3, size: 9, font: writer.regular, color: MUTED });
        if (valueLines[i]) writer.page.drawText(valueLines[i], { x: indent + labelWidth, y: writer.y + 3, size: 10, font: writer.regular, color: INK });
      }
      writer.space(2);
    }
    if (section.entries?.length) drawSections(writer, section.entries, kind, depth + 1);
  }
}

function drawSignature(writer: Writer, input: PdfInput) {
  const { name, role, place } = input.signature;
  const half = (WIDTH - 24) / 2;
  if (input.kind === 'letter') {
    // The date is already at the top of a letter: room to sign, then the name.
    writer.need(76);
    writer.space(40);
    writer.page.drawLine({ start: { x: LEFT, y: writer.y }, end: { x: LEFT + half, y: writer.y }, thickness: 0.8, color: INK });
    if (name) writer.text(name, { width: half, size: 10, font: writer.bold });
    if (role) writer.text(role, { width: half, size: 9, color: MUTED });
    return;
  }
  writer.need(110);
  writer.space(28);
  const lineY = writer.y - 34;
  const placeDate = [place, shownDate(input.date)].filter(Boolean).join(', ');
  writer.page.drawText(printable(placeDate), { x: LEFT, y: lineY + 5, size: 10, font: writer.regular, color: INK });
  for (const x of [LEFT, LEFT + half + 24]) writer.page.drawLine({ start: { x, y: lineY }, end: { x: x + half, y: lineY }, thickness: 0.8, color: INK });
  writer.page.drawText(t('Ort, Datum'), { x: LEFT, y: lineY - 11, size: 8, font: writer.regular, color: MUTED });
  writer.page.drawText(t('Unterschrift'), { x: LEFT + half + 24, y: lineY - 11, size: 8, font: writer.regular, color: MUTED });
  writer.y = lineY - 14;
  if (name) writer.text(name, { x: LEFT + half + 24, width: half, size: 10, font: writer.bold });
  if (role) writer.text(role, { x: LEFT + half + 24, width: half, size: 9, color: MUTED });
}

function drawFooters(writer: Writer, input: PdfInput) {
  const total = writer.pages.length;
  writer.pages.forEach((page, index) => {
    const y = BOTTOM - 12;
    page.drawLine({ start: { x: LEFT, y: y + 10 }, end: { x: LEFT + WIDTH, y: y + 10 }, thickness: 0.4, color: RULE });
    const footer = printable(input.footer || [input.letterhead.organisation, input.title].filter(Boolean).join(' · '));
    const pageLabel = t('Seite {index} von {total}', { index: index + 1, total });
    const pageWidth = writer.regular.widthOfTextAtSize(pageLabel, 7.5);
    const lines = wrap(footer, writer.regular, 7.5, WIDTH - pageWidth - 16).slice(0, 2);
    lines.forEach((line, row) => page.drawText(line, { x: LEFT, y: y - row * 9, size: 7.5, font: writer.regular, color: MUTED }));
    page.drawText(pageLabel, { x: LEFT + WIDTH - pageWidth, y, size: 7.5, font: writer.regular, color: MUTED });
  });
}

export async function renderPdf(input: PdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(printable(input.title));
  pdf.setLanguage(currentLocale());
  if (input.letterhead.organisation) pdf.setAuthor(printable(input.letterhead.organisation));
  pdf.setCreator('onEHR');
  pdf.setProducer('onEHR formbuilder-plugin-pdf');
  pdf.setCreationDate(input.date);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const writer = new Writer(pdf, regular, bold, (w, first) => drawLetterhead(w, input, first));

  if (input.kind === 'letter') {
    // DIN 5008: sender line and recipient field on the left, date on the right.
    const sender = [input.letterhead.organisation, input.letterhead.address?.replace(/\n+/g, ', ')].filter(Boolean).join(' · ');
    const fieldTop = writer.y;
    if (sender) writer.text(sender, { size: 7, color: MUTED, width: 85 * MM });
    writer.space(4);
    writer.text(input.recipient || t('An die weiterbehandelnde Ärztin\nbzw. den weiterbehandelnden Arzt'), { width: 85 * MM, size: 10.5 });
    const after = writer.y;
    writer.y = fieldTop;
    writer.text([input.signature.place, shownDate(input.date)].filter(Boolean).join(', '), { size: 10, right: true });
    writer.y = Math.min(after, fieldTop - 40 * MM) - 6;
    writer.text(input.title, { size: 12, font: bold });
    if (input.patient?.name) writer.text(t('Patient/in: {value}', { value: [input.patient.name, input.patient.birthDate && `geb. ${input.patient.birthDate}`].filter(Boolean).join(', ') }), { size: 10.5, font: bold });
    writer.space(12);
    writer.text(t('Sehr geehrte Kollegin, sehr geehrter Kollege,'));
    writer.space(6);
    writer.text(input.patient?.name ? t('wir berichten über {name}{value}.', { name: input.patient.name, value: input.patient.birthDate ? t(', geboren am {birthDate}', { birthDate: input.patient.birthDate }) : '' }) : t('wir berichten über unsere gemeinsame Patientin bzw. unseren gemeinsamen Patienten.'));
    writer.space(6);
    drawSections(writer, input.sections, 'letter');
    writer.space(10);
    writer.need(100);
    writer.text(t('Mit freundlichen kollegialen Grüßen'));
  } else {
    writer.text(input.title, { size: 15, font: bold });
    writer.text(t('Erstellt am {germanDate}', { germanDate: shownDate(input.date) }), { size: 8.5, color: MUTED });
    writer.space(10);
    drawPatient(writer, input.patient);
    if (!input.sections.length) writer.text(t('Das Formular enthält noch keine Angaben.'), { color: MUTED });
    drawSections(writer, input.sections, 'form');
  }
  drawSignature(writer, input);
  drawFooters(writer, input);
  return pdf.save();
}
