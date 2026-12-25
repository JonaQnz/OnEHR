/** Turns body and findings into SVG. Colours and arrows also serve the printed sheet (pdf.ts). Runs on the server and in the page. */
import { CAPTIONS, LINES, OUTLINE } from './body';
import { isFinding, regionOf, type Entry, type Finding } from './text';

const COLOURS: Record<string, string> = { pain: '#f0803c', wound: '#a21caf', skin: '#e0559b', swelling: '#0e8fc4', sensation: '#3f5fe0', scar: '#64748b' };
/** From a warm yellow to a dark red; strong pain is to be seen at once. */
const HEAT: [number, number[]][] = [[0, [247, 205, 84]], [3, [249, 164, 60]], [6, [238, 92, 56]], [8, [214, 40, 66]], [10, [138, 14, 72]]];
export function heat(level: number): string {
  const next = Math.max(1, HEAT.findIndex(([at]) => at >= level));
  const [[from, a], [to, b]] = [HEAT[next - 1], HEAT[next]];
  const share = (level - from) / (to - from);
  return `rgb(${a.map((value, index) => Math.round(value + (b[index] - value) * share)).join(',')})`;
}
export const colourOf = ({ kind, level }: Pick<Finding, 'kind' | 'level'>): string => (kind === 'pain' && level !== undefined ? heat(level) : COLOURS[kind] || '#64748b');

const paths = (list: readonly string[]) => list.map((path) => `<path d="${path}"/>`).join('');

/** The body without findings. */
export const body = (): string => `<defs>
<clipPath id="shape">${paths(OUTLINE)}</clipPath>
<linearGradient id="skin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f1f5fc"/><stop offset="1" stop-color="#dfe7f4"/></linearGradient>
<filter id="volume" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur in="SourceAlpha" stdDeviation="4.6" result="soft"/><feComposite in="SourceAlpha" in2="soft" operator="arithmetic" k2="1" k3="-1" result="edge"/><feFlood flood-color="#5a74a8"/><feComposite in2="edge" operator="in" result="shade"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="shade"/></feMerge></filter>
<filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5"/></filter>
<filter id="floor" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="4"/></filter>
</defs>
<g fill="#8ea3cb" opacity=".34" filter="url(#floor)">${[112, 230, 348].map((x, index) => `<ellipse cx="${x}" cy="480" rx="${index === 1 ? 34 : 46}" ry="4.6"/>`).join('')}</g>
<g class="fine" stroke="#93a6ca" stroke-width="1.5" stroke-linejoin="round">${paths(OUTLINE)}</g>
<g filter="url(#volume)" fill="#e8eef8">${paths(OUTLINE)}</g>
<g class="fine" fill="none" stroke="#6f86b3" stroke-width=".65" stroke-linecap="round" stroke-linejoin="round" opacity=".62">${paths(LINES)}</g>
<g class="captions" font-family="Inter,system-ui,sans-serif" text-anchor="middle" fill="#7a88a3">${CAPTIONS.map(({ text, x, y, small }) => `<text x="${x}" y="${y}" font-size="${small ? 9 : 8}" font-weight="${small ? 700 : 600}"${small ? ' opacity=".6"' : ''}>${text}</text>`).join('')}</g>`;

export interface Numbered { finding: Finding; number: number }
export function numbered(entries: readonly Entry[]): Numbered[] {
  return entries.filter(isFinding).map((finding, index) => ({ finding, number: index + 1 }));
}

/** The coloured regions. */
export function marks(findings: readonly Numbered[], active?: Finding): string {
  const shapes = findings.flatMap(({ finding }) => finding.regions.flatMap((id) => {
    const region = regionOf(id);
    return region ? [{ path: region.path, colour: colourOf(finding), hot: finding.kind === 'pain' && (finding.level ?? 0) >= 7, active: finding === active }] : [];
  }));
  return `<g filter="url(#glow)" opacity=".55">${shapes.map(({ path, colour, hot }) => `<g clip-path="url(#shape)"><path d="${path}" fill="${colour}"${hot ? ' class="hot"' : ''}/></g>`).join('')}</g>
<g clip-path="url(#shape)">${shapes.map(({ path, colour, active: on }) => `<path d="${path}" fill="${colour}" fill-opacity="${on ? '.86' : '.7'}" stroke="${on ? '#fff' : colour}" stroke-width="${on ? 1.6 : 0.6}" stroke-linejoin="round"/>`).join('')}</g>`;
}

type Spot = readonly [number, number];
export interface Arrow { from: Spot; middle: Spot; to: Spot; colour: string; /** Ends of the two strokes that make the head. */ head: readonly [Spot, Spot] }
/** Where it spreads to. */
export function arrows(findings: readonly Numbered[], scale = 1): Arrow[] {
  return findings.flatMap(({ finding }) => finding.to.flatMap((id): Arrow[] => {
    const from = regionOf(finding.regions[0])?.at; const to = regionOf(id)?.at;
    if (!from || !to) return [];
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const length = Math.hypot(dx, dy) || 1;
    const bend = Math.min(26, length * 0.22) * (dx > 0 ? 1 : -1);
    const middle: Spot = [(from[0] + to[0]) / 2 + (dy / length) * bend * -1, (from[1] + to[1]) / 2 + (dx / length) * bend];
    const angle = Math.atan2(to[1] - middle[1], to[0] - middle[0]);
    const tip = (turn: number): Spot => [to[0] - 8 * scale * Math.cos(angle + turn), to[1] - 8 * scale * Math.sin(angle + turn)];
    return [{ from, middle, to, colour: colourOf(finding), head: [tip(0.5), tip(-0.5)] }];
  }));
}
export interface Badge { at: Spot; number: number; finding: Finding }
/** The numbers. Several in one region stand side by side. */
export function badges(findings: readonly Numbered[], scale = 1): Badge[] {
  const taken = new Map<string, number>();
  return findings.flatMap(({ finding, number }) => finding.regions.flatMap((id): Badge[] => {
    const at = regionOf(id)?.at;
    if (!at) return [];
    const before = taken.get(id) || 0;
    taken.set(id, before + 1);
    return [{ at: [at[0] + before * 11 * scale, at[1]], number, finding }];
  }));
}

/** Arrows and numbers. `scale` keeps both readable when the drawing is enlarged. */
export function labels(findings: readonly Numbered[], scale = 1, active?: Finding): string {
  const lines = arrows(findings, scale).map(({ from, middle, to, colour, head }) => {
    const line = `M${from.join(' ')}Q${middle.join(' ')} ${to.join(' ')}`;
    const tip = `M${head[0].join(' ')}L${to.join(' ')}L${head[1].join(' ')}`;
    return `<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${line}" stroke="#fff" stroke-width="${4.4 * scale}" opacity=".9"/><path d="${line}" class="flow" stroke="${colour}" stroke-width="${2.1 * scale}" stroke-dasharray="${5 * scale} ${3.4 * scale}"/><path d="${tip}" stroke="#fff" stroke-width="${4.4 * scale}"/><path d="${tip}" stroke="${colour}" stroke-width="${2.2 * scale}"/></g>`;
  });
  const numbers = badges(findings, scale).map(({ at, number, finding }) => `<g><circle cx="${at[0]}" cy="${at[1]}" r="${(finding === active ? 6.4 : 5.4) * scale}" fill="#fff" stroke="${colourOf(finding)}" stroke-width="${1.7 * scale}"/><text x="${at[0]}" y="${at[1] + 2.5 * scale}" font-size="${7 * scale}" font-weight="750" text-anchor="middle" font-family="Inter,system-ui,sans-serif" fill="#172035">${number}</text></g>`);
  return lines.join('') + numbers.join('');
}
