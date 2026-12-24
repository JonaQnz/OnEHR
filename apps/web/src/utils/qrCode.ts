/**
 * Draws a text as a QR code (ISO/IEC 18004: byte mode, error correction M,
 * versions 1 to 10, i.e. up to 213 bytes) - enough for a link, and without
 * sending it to a service that would draw it. `undefined` if it is too long.
 */
const EC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Product in the field GF(2^8) the error correction is defined over. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) product = ((product << 1) ^ ((product >>> 7) * 0x11d)) ^ (((b >>> bit) & 1) * a);
  return product & 0xff;
}

function errorCorrection(data: number[], degree: number): number[] {
  const divisor = [...Array<number>(degree - 1).fill(0), 1];
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  const rest = Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    divisor.forEach((coefficient, i) => { rest[i] ^= multiply(coefficient, factor); });
  }
  return rest;
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const index = version - 1;
  const ec = EC_PER_BLOCK[index]; const blocks = BLOCKS[index]; const total = CODEWORDS[index];
  const capacity = total - ec * blocks;
  const bits: number[] = [];
  const put = (value: number, length: number) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
  put(4, 4); put(bytes.length, version < 10 ? 8 : 16); bytes.forEach((byte) => put(byte, 8));
  put(0, Math.min(4, capacity * 8 - bits.length)); put(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const short = Math.floor(capacity / blocks); const longer = capacity % blocks;
  const parts = Array.from({ length: blocks }, (_, i) => { const start = i * short + Math.max(0, i - (blocks - longer)); return data.slice(start, start + short + (i >= blocks - longer ? 1 : 0)); });
  const corrections = parts.map((part) => errorCorrection(part, ec));
  const result: number[] = [];
  for (let i = 0; i <= short; i += 1) for (const part of parts) if (i < part.length) result.push(part[i]);
  for (let i = 0; i < ec; i += 1) for (const part of corrections) result.push(part[i]);
  return result;
}

/** How hard a pattern is to read, by the four rules of the standard; the mask with the lowest value wins. */
function penalty(dark: boolean[][]): number {
  const size = dark.length;
  let score = 0; let filled = 0;
  const lines = [...dark, ...dark.map((_, x) => dark.map((row) => row[x]))].map((line) => line.map((cell) => (cell ? '1' : '0')).join(''));
  for (const line of lines) {
    for (const run of line.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
    for (let i = 0; i + 11 <= size; i += 1) if (['10111010000', '00001011101'].includes(line.slice(i, i + 11))) score += 40;
  }
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    if (dark[y][x]) filled += 1;
    if (x && y && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y - 1][x - 1]) score += 3;
  }
  return score + Math.floor(Math.abs(filled * 20 - size * size * 10) / (size * size)) * 10;
}

export function qrCode(text: string): boolean[][] | undefined {
  const bytes = new TextEncoder().encode(text);
  const index = CODEWORDS.findIndex((total, i) => 4 + (i < 9 ? 8 : 16) + bytes.length * 8 <= (total - EC_PER_BLOCK[i] * BLOCKS[i]) * 8);
  if (index < 0) return undefined;
  const version = index + 1; const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, value: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) { dark[y][x] = value; fixed[y][x] = true; } };
  const square = (cx: number, cy: number, radius: number) => { for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) {
    const ring = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, ring !== 2 && ring !== 4 ? true : false);
  } };
  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  square(3, 3, 4); square(size - 4, 3, 4); square(3, size - 4, 4);
  const centres = ALIGNMENT[index]; const last = centres.length - 1;
  centres.forEach((cy, i) => centres.forEach((cx, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i += 1) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const value = (version << 12) | rest;
    for (let i = 0; i < 18; i += 1) { const a = size - 11 + (i % 3); const b = Math.floor(i / 3); set(a, b, ((value >>> i) & 1) === 1); set(b, a, ((value >>> i) & 1) === 1); }
  }
  const format = (mask: number) => {
    let rest = mask; // error correction M is 00
    for (let i = 0; i < 10; i += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const value = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((value >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0); // reserves the cells

  const stream = codewords(bytes, version);
  let position = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) for (let j = 0; j < 2; j += 1) {
      const x = right - j; const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
      if (fixed[y][x] || position >= stream.length * 8) continue;
      dark[y][x] = ((stream[position >>> 3] >>> (7 - (position & 7))) & 1) === 1;
      position += 1;
    }
  }
  const flip = (mask: number) => { for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (!fixed[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x]; };
  let best = 0; let lowest = Infinity;
  for (let mask = 0; mask < 8; mask += 1) { flip(mask); format(mask); const score = penalty(dark); if (score < lowest) { lowest = score; best = mask; } flip(mask); }
  flip(best); format(best);
  return dark;
}
