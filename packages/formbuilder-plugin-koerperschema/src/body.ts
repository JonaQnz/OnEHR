/**
 * The drawing: one body from the front, one from the back, and both soles.
 *
 * Only one half is described; the other one is its mirror image. A region is a
 * rough cell that the outline of the body cuts to shape, so neighbours share a
 * border and the outline stays smooth. Everything is in one coordinate system
 * (`VIEW`); left and right are always the patient's.
 *
 * Runs on the server and in the page, so it must not import anything.
 */
/** x, y and optionally 1 for a sharp corner. */
type Point = readonly [number, number, 1?];
export type Side = 'l' | 'r';
export type ViewName = 'front' | 'back' | 'sole';

export interface Region {
  id: string;
  /** "Knie" */
  name: string;
  side?: Side;
  /** Tells apart what has the same name in front and behind: "vorn". */
  detail?: string;
  view: ViewName;
  /** Outline of the cell, before the body cuts it. */
  path: string;
  /** Where a number sits and arrows start. */
  at: readonly [number, number];
  /** Too small to hit in the overview: a tap there zooms in first. */
  zoom?: string;
  /** The same place on the other side of the body. */
  mirror?: string;
}
export interface Zoom { id: string; label: string; box: readonly [number, number, number, number] }

export const VIEW = [0, 0, 460, 500] as const;
const CENTRE = { front: 112, back: 348 } as const;
const TOP = 14;
const SOLE = { x: 230, y: 398 } as const;

const round = (value: number) => Math.round(value * 100) / 100;

/** A closed, smooth line through all points (Catmull-Rom). */
function smooth(points: readonly Point[], closed = true): string {
  const count = points.length;
  const at = (index: number) => (closed ? points[(index + count) % count] : points[Math.max(0, Math.min(count - 1, index))]);
  let path = `M${round(points[0][0])} ${round(points[0][1])}`;
  for (let index = 0; index < (closed ? count : count - 1); index += 1) {
    const [before, from, to, after] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const start = from[2] ? [(to[0] - from[0]) / 3, (to[1] - from[1]) / 3] : [(to[0] - before[0]) / 6, (to[1] - before[1]) / 6];
    const end = to[2] ? [(to[0] - from[0]) / 3, (to[1] - from[1]) / 3] : [(after[0] - from[0]) / 6, (after[1] - from[1]) / 6];
    path += `C${round(from[0] + start[0])} ${round(from[1] + start[1])} ${round(to[0] - end[0])} ${round(to[1] - end[1])} ${round(to[0])} ${round(to[1])}`;
  }
  return closed ? `${path}Z` : path;
}
/** A finger or toe: round at the tip, open towards the hand. */
function digit(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number): Point[] {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const side = (x: number, y: number, r: number, s: number, along = 0): Point => [x - uy * r * s + ux * along, y + ux * r * s + uy * along];
  return [side(x1, y1, r1, 1), side(x1 + (x2 - x1) * 0.55, y1 + (y2 - y1) * 0.55, (r1 + r2) / 2, 1), side(x2, y2, r2, 1, -r2 * 0.4), side(x2, y2, r2 * 0.72, 1, r2 * 0.55), [x2 + ux * r2, y2 + uy * r2],
    side(x2, y2, r2 * 0.72, -1, r2 * 0.55), side(x2, y2, r2, -1, -r2 * 0.4), side(x1 + (x2 - x1) * 0.55, y1 + (y2 - y1) * 0.55, (r1 + r2) / 2, -1), side(x1, y1, r1, -1)];
}
/** The nail on such a digit. */
function nail(x1: number, y1: number, _r1: number, x2: number, y2: number, r2: number): Point[] {
  const at = (share: number): [number, number] => [x1 + (x2 - x1) * share, y1 + (y2 - y1) * share];
  const reach = Math.hypot(x2 - x1, y2 - y1);
  return digit(...at(1 - (r2 * 1.1) / reach), r2 * 0.58, ...at(1 + (r2 * 0.3) / reach), r2 * 0.56);
}
const oval = (x: number, y: number, rx: number, ry: number): Point[] => [0, 45, 90, 135, 180, 225, 270, 315].map((angle) => [x + rx * Math.cos((angle * Math.PI) / 180), y + ry * Math.sin((angle * Math.PI) / 180)]);

/** A cut across a limb, from its inner to its outer edge; `sag` bends it downwards. */
type Cut = readonly [number, number, number, number, number];
/** The piece of a limb between two cuts. */
function between(upper: Cut, lower: Cut): Point[] {
  const middle = ([x1, y1, x2, y2, sag]: Cut): Point => [(x1 + x2) / 2, (y1 + y2) / 2 + sag];
  return [[upper[0], upper[1], 1], middle(upper), [upper[2], upper[3], 1], [lower[2], lower[3], 1], middle(lower), [lower[0], lower[1], 1]];
}

// ---- Outline, right half of the picture, relative to the middle and the top of the head ----
const HEAD: Point[] = [[0, 0], [10, 1.6], [17.5, 7.5], [21.4, 17], [21.8, 28], [20.2, 40], [16.6, 50.5], [10.5, 58.6], [4.5, 62.4], [0, 63]];
const EAR = oval(22.3, 33, 3.2, 6.4);
const TORSO: Point[] = [[0, 50], [10.6, 50], [10.8, 62], [12.6, 71], [19, 77.5], [30, 82], [41, 86.5], [47, 98], [45, 118], [42.6, 134], [40.5, 152], [37, 170], [34.4, 186], [35.2, 200], [39, 214], [43.4, 230], [45, 246], [34, 262], [12, 262], [0, 256]];
const ARM: Point[] = [[34, 98, 1], [38.5, 87.4], [46, 88.6], [53.6, 93], [59.6, 101.4], [62.6, 114], [64.6, 130], [68, 148], [71.4, 163], [76.4, 178], [80.6, 194], [83, 210], [85.2, 224], [87.4, 233], [77, 236], [74.4, 226], [68.4, 212], [62.4, 196], [58, 180], [55, 166], [50.6, 150], [46.4, 134], [42.6, 118], [36, 108]];
const LEG: Point[] = [[2, 240], [30, 236, 1], [43.2, 238], [46, 252], [46.2, 272], [43.6, 296], [39.4, 320], [35.4, 338], [34.2, 350], [35.6, 364], [36.8, 380], [35, 398], [31, 416], [27.4, 430], [27.6, 440], [14.8, 440], [14.4, 430], [13.2, 414], [10.4, 396], [9, 380], [10.2, 364], [11.4, 350], [10.8, 338], [8.6, 318], [5.4, 292], [2.4, 268], [1.6, 252]];
const PALM: Point[] = [[78, 230], [85.8, 229], [90.6, 238], [95.4, 249], [95.6, 259], [92.2, 264], [84.6, 265.4], [78.8, 262.4], [76.4, 252], [76, 240]];
const FOOT_FRONT: Point[] = [[14.8, 434], [27.6, 434], [30, 443], [34.6, 452], [36.6, 459], [33, 463], [24, 464], [15.4, 463], [12.6, 457], [13.4, 446]];
const FOOT_BACK: Point[] = [[14.8, 432], [27.6, 432], [28.4, 442], [30.4, 450], [30, 458], [24, 461.6], [17, 461], [13, 456.6], [13.4, 446]];
/** The outer toes that show beside the heel. */
const FOOT_BACK_SIDE: Point[] = [[25, 444], [33, 450], [38.6, 456.6], [36.6, 461], [28, 461.4]];
// The thumb points outwards, as the palm does to the front: anatomical position.
type Digit = [number, number, number, number, number, number];
const DIGITS_SHAPE: [string, Digit][] = [
  ['Daumen', [90.6, 241.4, 4, 104.4, 260.6, 2.9]],
  ['Zeigefinger', [93.2, 258, 3, 99.8, 285, 2.4]],
  ['Mittelfinger', [88.4, 260, 3, 92, 290.4, 2.4]],
  ['Ringfinger', [83.6, 260, 2.8, 84.6, 287, 2.3]],
  ['Kleiner Finger', [79.2, 257, 2.6, 77.4, 278.4, 2.1]],
];
const DIGITS: [string, Point[]][] = DIGITS_SHAPE.map(([name, shape]) => [name, digit(...shape)]);
const TOES_SHAPE: [string, Digit][] = [
  ['Großzehe', [17, 458, 3.8, 16.8, 467.6, 3.7]],
  ['2. Zehe', [22.4, 459, 2.5, 23.2, 467.8, 2.4]],
  ['3. Zehe', [26.7, 458.6, 2.3, 28, 466.4, 2.2]],
  ['4. Zehe', [30.6, 457.6, 2.1, 32.2, 464.2, 2]],
  ['Kleine Zehe', [34, 455.6, 2, 36, 461.2, 1.9]],
];
const TOES: [string, Point[]][] = TOES_SHAPE.map(([name, shape]) => [name, digit(...shape)]);
// The soles as one sees them from the foot of the bed: big toes in the middle, toes up.
const SOLE_PAD: Point[] = [[5, 22], [10, 17], [20, 17.6], [28, 22], [31, 30], [29.4, 42], [26.8, 54], [26, 66], [21.4, 74.4], [14, 75], [9, 69], [8.6, 58], [9.4, 46], [6, 34]];
const SOLE_TOES: [string, Point[]][] = [
  ['Großzehe', digit(9.4, 19, 3.8, 9, 7.4, 4.3)],
  ['2. Zehe', digit(16, 18, 2.5, 16.4, 8.2, 2.7)],
  ['3. Zehe', digit(20.8, 18.6, 2.3, 21.8, 10.4, 2.5)],
  ['4. Zehe', digit(25, 20.4, 2.1, 26.6, 13.6, 2.3)],
  ['Kleine Zehe', digit(28.6, 23.6, 2, 30.6, 18, 2.2)],
];

// ---- Regions, same coordinates ----
interface Cell { id: string; name: string; points: Point[]; at: readonly [number, number]; detail?: string; /** On the middle line, so there is only one. */ middle?: true; zoom?: 'head' | 'hand' | 'foot' }

const ARM_CUTS: Cut[] = [[43.8, 120.6, 74, 112, 2.5], [49, 157, 80, 150, 1.5], [48, 177, 86, 169, 1.5], [62, 221, 96, 214, 1], [68, 234, 100, 227, 0.5]];
const armpit: Point[] = [[33, 78], [38.4, 90], [42, 104], [43.6, 118]];
const arm = (names: [string, string | undefined][]): Cell[] => [
  { id: 'shoulder', name: names[0][0], detail: names[0][1], at: [51.5, 101], points: [[33, 74, 1], [76, 74, 1], [78, 111, 1], [58, 119], [43.6, 121, 1], ...armpit.slice(1, 3).reverse()] },
  ...(['upperarm', 'elbow', 'forearm', 'wrist'] as const).map((id, index): Cell => ({
    id, name: names[index + 1][0], detail: names[index + 1][1], points: between(ARM_CUTS[index], ARM_CUTS[index + 1]), at: ([[57.4, 136], [64.4, 164], [73.6, 198], [80.4, 225]] as const)[index],
  })),
];
const hand = (name: string, detail: string): Cell[] => [
  { id: 'hand', name, zoom: 'hand', at: [85.4, 247], points: [[70, 233.4, 1], [84, 231.4], [98, 227.6, 1], [100, 246, 1], [96, 257], [87, 261], [74, 257.6, 1]] },
  // The ball of the thumb belongs to the palm.
  ...DIGITS.map(([finger, points], index): Cell => ({ id: `finger${index + 1}`, name: finger, detail, zoom: 'hand', points: index ? points : digit(95.4, 247.6, 4, 104.4, 260.6, 3.2), at: ([[100, 254.6], [97.4, 275], [90.8, 279], [84.3, 276], [78, 270]] as const)[index] })),
];
const LEG_CUTS: Cut[] = [[4, 326, 48, 326, 2], [4, 352, 48, 352, 2]];

const FRONT: Cell[] = [
  { id: 'crown', name: 'Scheitel', middle: true, zoom: 'head', at: [0, 5.4], points: [[-28, -6, 1], [28, -6, 1], [24, 12, 1], [0, 9.4], [-24, 12, 1]] },
  { id: 'forehead', name: 'Stirn', middle: true, zoom: 'head', at: [0, 16.6], points: [[-24, 12, 1], [0, 9.4], [24, 12, 1], [15.4, 17], [13.4, 24, 1], [0, 23], [-13.4, 24, 1], [-15.4, 17]] },
  { id: 'temple', name: 'Schläfe', zoom: 'head', at: [18, 21.6], points: [[25, 11, 1], [15.4, 17], [13.6, 24, 1], [15.6, 31, 1], [20, 31.6], [25, 26, 1]] },
  { id: 'eye', name: 'Auge', zoom: 'head', at: [8.8, 28], points: [[2.8, 24.2, 1], [13.6, 24.2, 1], [15.6, 31, 1], [9.4, 33.2], [2.8, 31, 1]] },
  { id: 'cheek', name: 'Wange', zoom: 'head', at: [12.4, 39.4], points: [[3, 31.4, 1], [9.4, 33.4], [15.6, 31.2, 1], [21, 32, 1], [19, 46], [9.4, 47, 1], [3.6, 41]] },
  { id: 'mouth', name: 'Mund', middle: true, zoom: 'head', at: [0, 47.2], points: [[-9, 46.6, 1], [-4.6, 42], [0, 41.4], [4.6, 42], [9, 46.6, 1], [5, 51.6], [-5, 51.6]] },
  { id: 'jaw', name: 'Kiefer', zoom: 'head', at: [12.8, 51.6], points: [[9.4, 47.2, 1], [22, 45, 1], [20, 60], [9, 64, 1], [6.8, 52]] },
  { id: 'chin', name: 'Kinn', middle: true, zoom: 'head', at: [0, 57.4], points: [[-6.6, 52, 1], [0, 53], [6.6, 52, 1], [9, 64, 1], [0, 65.4], [-9, 64, 1]] },
  { id: 'nose', name: 'Nase', middle: true, zoom: 'head', at: [0, 36], points: [[-2.8, 24, 1], [2.8, 24, 1], [2.8, 32], [5.2, 40], [0, 43], [-5.2, 40], [-2.8, 32]] },
  { id: 'ear', name: 'Ohr', zoom: 'head', at: [23.2, 33], points: oval(23.6, 33, 3.4, 7.4) },
  { id: 'throat', name: 'Hals', middle: true, at: [0, 71], points: [[-14, 58, 1], [-9, 63.4], [0, 65], [9, 63.4], [14, 58, 1], [14, 72, 1], [0, 82, 1], [-14, 72, 1]] },
  { id: 'ribs', name: 'Rippen', detail: 'vorn', at: [34, 144], points: [[21, 132.4, 1], [32, 131.6], [44.6, 122, 1], [46.4, 138], [48, 158, 1], [30, 158, 1], [25, 146]] },
  { id: 'epigastrium', name: 'Oberbauch Mitte', middle: true, at: [0, 147], points: [[-10.4, 131.6, 1], [0, 131.6], [10.4, 131.6, 1], [12, 146], [12, 160, 1], [0, 161], [-12, 160, 1], [-12, 146]] },
  { id: 'upperbelly', name: 'Oberbauch', at: [20.4, 150], points: [[10.4, 131.8, 1], [21, 132.4, 1], [25, 146], [30, 160, 1], [12.4, 160, 1], [12.4, 146]] },
  { id: 'sternum', name: 'Brustbein', middle: true, at: [0, 108], points: [[-4.6, 89], [0, 87], [4.6, 89], [5, 110], [4, 131, 1], [0, 134], [-4, 131, 1], [-5, 110]] },
  { id: 'chest', name: 'Brust', at: [24, 109], points: [[5.2, 92, 1], [20, 91], [37.8, 90.4, 1], [42, 104], [43.8, 118], [42, 126, 1], [32, 133], [16, 134], [4.6, 129, 1]] },
  { id: 'collarbone', name: 'Schlüsselbein', at: [23, 84.6], points: [[0, 82, 1], [14, 72, 1], [33, 76, 1], [37.6, 90, 1], [20, 91], [4.6, 92, 1], [0, 90, 1]] },
  { id: 'navel', name: 'Nabelregion', middle: true, at: [0, 174], points: [[-12, 160.4, 1], [0, 161.4], [12, 160.4, 1], [13, 190, 1], [0, 191], [-13, 190, 1]] },
  { id: 'flank', name: 'Flanke', detail: 'vorn', at: [25, 175], points: [[12.4, 160.4, 1], [48, 158.4, 1], [46, 192, 1], [13.4, 190, 1]] },
  { id: 'lowerbellymiddle', name: 'Unterbauch Mitte', middle: true, at: [0, 206], points: [[-13, 190.4, 1], [0, 191.4], [13, 190.4, 1], [13, 219, 1], [0, 226], [-13, 219, 1]] },
  { id: 'lowerbelly', name: 'Unterbauch', at: [21.4, 202], points: [[13.4, 190.4, 1], [30, 191.4, 1], [31, 206, 1], [13.4, 219, 1]] },
  { id: 'thigh', name: 'Oberschenkel', detail: 'vorn', at: [28.6, 284], points: [[39.8, 233, 1], [54, 239, 1], [54, 326, 1], [26, 328], [17.4, 327.6, 1], [15.4, 296], [16.4, 262], [21, 246]] },
  { id: 'innerthigh', name: 'Oberschenkel', detail: 'Innenseite', at: [9.8, 284], points: [[7, 249, 1], [15, 247.6, 1], [16.2, 262], [15.2, 296], [17, 327.4, 1], [4, 326, 1], [-1, 262, 1]] },
  { id: 'hip', name: 'Hüfte', detail: 'vorn', at: [38, 215], points: [[30.4, 191.4, 1], [50, 192.4, 1], [54, 240, 1], [40, 234], [31.4, 206, 1]] },
  { id: 'groin', name: 'Leiste', at: [22.6, 226], points: [[13.4, 219.6, 1], [31, 206.6, 1], [39.6, 234, 1], [22, 247], [10, 250, 1], [9.4, 234]] },
  { id: 'genital', name: 'Genitalbereich', middle: true, at: [0, 241], points: [[-13, 219.6, 1], [0, 226.6], [13, 219.6, 1], [9.4, 234], [7.6, 252], [0, 262], [-7.6, 252], [-9.4, 234]] },
  { id: 'knee', name: 'Knie', at: [23, 340], points: between(...(LEG_CUTS as [Cut, Cut])) },
  { id: 'shin', name: 'Unterschenkel', detail: 'vorn', at: [23, 386], points: between(LEG_CUTS[1], [8, 420, 40, 420, 2]) },
  { id: 'ankle', name: 'Sprunggelenk', detail: 'vorn', at: [21.4, 431], points: between([8, 420, 40, 420, 2], [8, 439, 40, 439, 2]) },
  { id: 'instep', name: 'Fußrücken', zoom: 'foot', at: [23.4, 451], points: [[8, 439.4, 1], [22, 441.4], [40, 439.4, 1], [42, 452, 1], [30, 457.4], [20, 459.6], [8, 459.6, 1]] },
  ...TOES.map(([name, points], index): Cell => ({ id: `toe${index + 1}`, name, detail: 'Oberseite', zoom: 'foot', points, at: ([[16.8, 465.6], [23, 465.4], [27.7, 464.2], [31.8, 462], [35.6, 459.4]] as const)[index] })),
  ...arm([['Schulter', 'vorn'], ['Oberarm', 'vorn'], ['Ellenbeuge', undefined], ['Unterarm', 'vorn'], ['Handgelenk', 'vorn']]),
  ...hand('Handfläche', 'Beugeseite'),
];

const BACK: Cell[] = [
  { id: 'occiput', name: 'Hinterkopf', middle: true, at: [0, 25], points: [[-30, -6, 1], [30, -6, 1], [30, 46, 1], [12, 50], [0, 51], [-12, 50], [-30, 46, 1]] },
  { id: 'nape', name: 'Nacken', middle: true, at: [0, 63], points: [[-26, 48, 1], [-12, 50.4], [0, 51.4], [12, 50.4], [26, 48, 1], [13, 70, 1], [7, 79, 1], [0, 80], [-7, 79, 1], [-13, 70, 1]] },
  { id: 'trapezius', name: 'Schulter-Nacken-Bereich', at: [22, 82], points: [[7.4, 79, 1], [13.4, 70, 1], [33, 74, 1], [37.8, 89, 1], [22, 92], [7, 94, 1]] },
  { id: 'thoracicspine', name: 'Brustwirbelsäule', middle: true, at: [0, 114], points: [[-6.4, 80, 1], [0, 80.6], [6.4, 80, 1], [5.8, 116], [5.8, 156, 1], [0, 157], [-5.8, 156, 1], [-5.8, 116]] },
  { id: 'scapula', name: 'Schulterblatt', at: [23.6, 109], points: [[7, 94.4, 1], [22, 92.4], [38, 89.4, 1], [42, 104], [43.8, 118], [40, 128, 1], [22, 132], [6.2, 127, 1]] },
  { id: 'backribs', name: 'Rippen', detail: 'hinten', at: [24, 143], points: [[6.2, 127.4, 1], [22, 132.4], [44.4, 122, 1], [46.4, 138], [48, 157, 1], [26, 158], [6.2, 156, 1]] },
  { id: 'lumbarspine', name: 'Lendenwirbelsäule', middle: true, at: [0, 176], points: [[-6, 156.4, 1], [0, 157.4], [6, 156.4, 1], [7, 178], [8, 198, 1], [0, 199], [-8, 198, 1], [-7, 178]] },
  { id: 'loin', name: 'Lende', at: [23, 178], points: [[6.4, 156.4, 1], [26, 158.4], [48, 157.4, 1], [48, 197, 1], [26, 200], [8.4, 198, 1], [7.4, 178]] },
  { id: 'sacrum', name: 'Kreuzbein', middle: true, at: [0, 210], points: [[-11, 198.4, 1], [0, 199.4], [11, 198.4, 1], [7, 214], [4, 224, 1], [-4, 224, 1], [-7, 214]] },
  { id: 'coccyx', name: 'Steißbein', middle: true, at: [0, 230], points: [[-4, 224.4, 1], [4, 224.4, 1], [3.4, 232], [0, 238], [-3.4, 232]] },
  { id: 'buttock', name: 'Gesäß', at: [22.6, 229], points: [[11.4, 198.4, 1], [26, 200.4], [50, 198, 1], [52, 252, 1], [30, 262], [10, 260], [0, 254, 1], [0.4, 238, 1], [3.8, 232], [4.4, 224, 1], [7.4, 214]] },
  { id: 'backthigh', name: 'Oberschenkel', detail: 'hinten', at: [24.4, 292], points: [[-1, 255, 1], [10, 260.4], [30, 262.4], [52, 252.4, 1], [52, 326, 1], [26, 328], [2, 326, 1]] },
  { id: 'popliteal', name: 'Kniekehle', at: [23, 340], points: between(...(LEG_CUTS as [Cut, Cut])) },
  { id: 'calf', name: 'Wade', at: [23, 378], points: between(LEG_CUTS[1], [8, 406, 42, 406, 3]) },
  { id: 'achilles', name: 'Achillessehne', at: [21.6, 422], points: between([8, 406, 42, 406, 3], [8, 440, 40, 440, 1.5]) },
  { id: 'heel', name: 'Ferse', detail: 'hinten', at: [22, 451], points: [[8, 440.4, 1], [24, 441.9], [44, 440.4, 1], [44, 468, 1], [8, 468, 1]] },
  ...arm([['Schulter', 'hinten'], ['Oberarm', 'hinten'], ['Ellenbogen', undefined], ['Unterarm', 'hinten'], ['Handgelenk', 'hinten']]),
  ...hand('Handrücken', 'Streckseite'),
];

const SOLES: Cell[] = ([
  { id: 'ball', name: 'Fußballen', points: [[-2, 19.6, 1], [13, 18.8], [23, 20], [34, 26, 1], [34, 37, 1], [18, 39], [-2, 36, 1]], at: [17.4, 28] },
  { id: 'arch', name: 'Fußgewölbe', points: [[-2, 36.4, 1], [18, 39.4], [34, 37.4, 1], [34, 57, 1], [18, 58.6], [-2, 57, 1]], at: [17.8, 48] },
  { id: 'heelpad', name: 'Ferse', detail: 'Unterseite', points: [[-2, 57.4, 1], [18, 59], [34, 57.4, 1], [34, 80, 1], [-2, 80, 1]], at: [17.4, 66.6] },
  ...SOLE_TOES.map(([name, points], index): Cell => ({ id: `soletoe${index + 1}`, name, detail: 'Unterseite', points, at: ([[9, 9], [16.4, 10], [21.7, 12], [26.4, 15], [30.3, 19]] as const)[index] })),
] as Cell[]).map((cell) => ({ ...cell, zoom: 'foot' }));

// ---- Putting the halves together ----
type Place = (point: Point) => Point;
const place = (x: number, y: number, flip: 1 | -1): Place => ([px, py, corner]) => [x + px * flip, y + py, corner];

/** In the front view the right half of the picture is the patient's left, from behind it is the right. The soles are seen from the foot of the bed, like the front. */
const HALVES: { view: ViewName; cells: Cell[]; x: number; y: number }[] = [
  { view: 'front', cells: FRONT, x: CENTRE.front, y: TOP }, { view: 'back', cells: BACK, x: CENTRE.back, y: TOP }, { view: 'sole', cells: SOLES, x: SOLE.x, y: SOLE.y },
];

export const REGIONS: readonly Region[] = HALVES.flatMap(({ view, cells, x, y }) => cells.flatMap((cell) => (cell.middle ? [1 as const] : [1 as const, -1 as const]).map((flip): Region => {
  const side: Side | undefined = cell.middle ? undefined : (flip === 1) === (view !== 'back') ? 'l' : 'r';
  const put = place(x, y, flip);
  const [atX, atY] = put(cell.at);
  return {
    id: [view, cell.id, side].filter(Boolean).join('.'), name: cell.name, view, path: smooth(cell.points.map(put)), at: [round(atX), round(atY)],
    ...(side ? { side, mirror: `${view}.${cell.id}.${side === 'l' ? 'r' : 'l'}` } : {}),
    ...(cell.detail ? { detail: cell.detail } : {}),
    ...(cell.zoom ? { zoom: cell.zoom === 'head' ? 'head' : view === 'sole' ? 'sole' : `${view}.${cell.zoom}.${side}` } : {}),
  };
})));

const half = (points: Point[], put: Place) => smooth(points.map(put));
const whole = (points: Point[], x: number, y: number) => smooth([...points.map(place(x, y, 1)), ...points.slice(1, -1).reverse().map(place(x, y, -1))]);
const pair = (shapes: Point[][], x: number, y: number) => shapes.flatMap((points) => [half(points, place(x, y, 1)), half(points, place(x, y, -1))]);

/** The parts that together make the outline; also what cuts the regions to shape. */
export const OUTLINE: readonly string[] = [
  whole(TORSO, CENTRE.front, TOP), ...pair([LEG, FOOT_FRONT, ...TOES.map(([, points]) => points), ARM, PALM, ...DIGITS.map(([, points]) => points), EAR], CENTRE.front, TOP), whole(HEAD, CENTRE.front, TOP),
  whole(TORSO, CENTRE.back, TOP), ...pair([LEG, FOOT_BACK_SIDE, FOOT_BACK, ARM, PALM, ...DIGITS.map(([, points]) => points), EAR], CENTRE.back, TOP), whole(HEAD, CENTRE.back, TOP),
  ...pair([SOLE_PAD, ...SOLE_TOES.map(([, points]) => points)], SOLE.x, SOLE.y),
];

/** Fine lines that make the outline a body. Only decoration. */
const strokes = (x: number, y: number, lines: Point[][]) => lines.flatMap((points) => [1 as const, -1 as const].map((flip) => smooth(points.map(place(x, y, flip)), false)));
export const LINES: readonly string[] = [
  ...strokes(CENTRE.front, TOP, [
    [[4, 25], [8.6, 23], [13.4, 25]], [[4.6, 29], [8.8, 26.6], [13, 29], [8.8, 30.6], [4.6, 29]], [[1.6, 30], [2.4, 37], [3.6, 40.4], [0, 42]], [[0, 47.4], [4, 46.6], [7.4, 47.4]], [[0, 50.8], [3.6, 50.2]],
    [[3, 87], [14, 83.6], [28, 84.6], [39, 88.6]], [[1.6, 128], [12, 132], [26, 131.4], [36, 125], [41, 114]], [[0, 90], [0, 127]], [[0, 138], [0, 168]], [[13, 138], [14.6, 156], [13, 176], [10, 200]],
    [[0, 173.4], [1.6, 175], [0, 176.8]], [[37, 208], [27, 224], [14, 239]], [[16, 332], [23, 329.6], [30, 332.6]], [[16.4, 346], [23, 350.4], [29.6, 346]], [[18.6, 364], [17.4, 388], [19, 412]], [[43, 116], [47, 104], [46, 94]], [[57, 166], [63, 168.6], [70, 164.6]],
    ...TOES_SHAPE.map(([, shape]) => [...nail(...shape), nail(...shape)[0]]),
    [[80, 251], [85, 248], [93, 249.6]], [[79.6, 256.4], [86, 254.6], [93.4, 256.6]], [[90, 241.6], [86.6, 247], [86.4, 255]],
  ]),
  ...strokes(CENTRE.back, TOP, [
    [[0, 82], [0, 222]], [[11, 98], [9.6, 116], [18, 128], [31, 122], [37, 108]], [[12, 97], [24, 95], [37, 98]], [[8, 160], [10, 180], [8, 200]], [[0, 232], [0.4, 246], [2, 256]], [[4, 257], [18, 261], [34, 254]],
    [[15, 336], [23, 339], [31, 335.6]], [[13, 372], [18, 394], [22, 400], [28, 393], [33, 374]], [[18.6, 412], [19.4, 432]], [[25, 412], [24.4, 432]], [[60.6, 163], [65, 167.6], [71, 162]], [[43, 116], [47, 104], [46, 94]],
    ...DIGITS_SHAPE.map(([, shape]) => [...nail(...shape), nail(...shape)[0]]),
  ]),
  ...strokes(SOLE.x, SOLE.y, [[[8, 34], [16, 30], [27, 33]], [[12, 50], [15, 44], [14, 38]], [[11.4, 62], [17.4, 58.6], [24, 62]]]),
];

const [front, back] = [CENTRE.front, CENTRE.back];
export const ZOOMS: readonly Zoom[] = [
  { id: 'head', label: 'Kopf', box: [front - 46, 4, 92, 100] },
  ...([['front', front, 1, 'Handfläche links'], ['front', front, -1, 'Handfläche rechts'], ['back', back, 1, 'Handrücken rechts'], ['back', back, -1, 'Handrücken links']] as const)
    .map(([view, x, flip, label]): Zoom => ({ id: `${view}.hand.${(flip === 1) === (view === 'front') ? 'l' : 'r'}`, label, box: [x + 90 * flip - 36, 234, 72, 78] })),
  ...([[1, 'l', 'Fuß links'], [-1, 'r', 'Fuß rechts']] as const).map(([flip, side, label]): Zoom => ({ id: `front.foot.${side}`, label, box: [front + 25 * flip - 27, 432, 54, 58.7] })),
  { id: 'sole', label: 'Fußsohlen', box: [SOLE.x - 45, SOLE.y - 10, 90, 97.8] },
];

/** Letters and captions around the figures. */
export const CAPTIONS: readonly { text: string; x: number; y: number; small?: true }[] = [
  { text: 'Vorderseite', x: front, y: 495 }, { text: 'Rückseite', x: back, y: 495 }, { text: 'Fußsohlen', x: SOLE.x, y: 495 },
  { text: 'R', x: front - 84, y: 120, small: true }, { text: 'L', x: front + 84, y: 120, small: true }, { text: 'L', x: back - 84, y: 120, small: true }, { text: 'R', x: back + 84, y: 120, small: true },
];
