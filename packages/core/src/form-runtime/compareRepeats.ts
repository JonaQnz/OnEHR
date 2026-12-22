import { comparableRuntimeValues, type RuntimeValue } from './index';

/** Lines up the rows of a repeatable group for a three-way comparison: what
 * both sides started from, the own input and the current state.
 *
 * Rows have no identity of their own, so a row is only paired with another
 * where the content leaves no doubt. Pairing the wrong rows would mix two
 * medications into one, therefore every ambiguity returns `undefined` and the
 * caller compares the group as a whole. */
export interface RepeatSlot {
  /** Position in the original, 0-based; undefined for an added row. */
  position?: number;
  base?: RuntimeValue;
  /** undefined: this side does not have the row. */
  mine?: RuntimeValue;
  current?: RuntimeValue;
  /** Both sides added similar rows; keeping both may be a duplicate. */
  similar?: boolean;
}

type Row = { value: RuntimeValue; key: string; cells: Map<string, string> };
/** Beyond this the comparison is not readable as single rows anyway. */
const MAX_ROWS = 200;

function toRows(value: RuntimeValue): Row[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS) return undefined;
  const rows: Row[] = [];
  for (const item of value as RuntimeValue[]) {
    const plain = comparableRuntimeValues(item);
    // An empty row the editor shows for typing is no entry.
    if (plain === undefined) continue;
    if (typeof plain !== 'object' || plain === null || Array.isArray(plain)) return undefined;
    rows.push({
      value: item, key: JSON.stringify(plain),
      cells: new Map(Object.entries(plain).map(([name, cell]) => [name, JSON.stringify(cell)])),
    });
  }
  return rows;
}

const similarity = (left: Row, right: Row) => [...left.cells].filter(([name, cell]) => right.cells.get(name) === cell).length;

/** Longest common run of unchanged rows, as pairs of indexes. */
function unchangedPairs(base: Row[], side: Row[]): Array<[number, number]> {
  const width = side.length + 1;
  const length = new Array<number>((base.length + 1) * width).fill(0);
  const at = (i: number, j: number) => length[i * width + j] ?? 0;
  const equal = (i: number, j: number) => base[i]?.key === side[j]?.key;
  for (let i = base.length - 1; i >= 0; i -= 1) {
    for (let j = side.length - 1; j >= 0; j -= 1) {
      length[i * width + j] = equal(i, j) ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < base.length && j < side.length;) {
    if (equal(i, j)) pairs.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return pairs;
}

interface Alignment {
  /** Per original row the row it became; undefined: removed. */
  matched: Array<Row | undefined>;
  /** Added rows by the number of original rows in front of them. */
  added: Map<number, Row[]>;
}

function align(base: Row[], side: Row[]): Alignment | undefined {
  const matched: Alignment['matched'] = base.map(() => undefined);
  const added: Alignment['added'] = new Map();
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [...unchangedPairs(base, side), [base.length, side.length] as [number, number]]) {
    const before = base.slice(i, nextI);
    const after = side.slice(j, nextJ);
    const partner = new Map<number, number>();
    if (before.length === 1 && after.length === 1) partner.set(0, 0);
    else if (before.length && after.length) {
      const score = before.map((row) => after.map((other) => similarity(row, other)));
      for (const [row, scores] of score.entries()) {
        const best = Math.max(...scores);
        if (best === 0) continue;
        const column = scores.indexOf(best);
        // Needs one best partner that has no better match itself.
        if (scores.lastIndexOf(best) !== column || score.some((other, index) => index !== row && (other[column] ?? 0) >= best)) return undefined;
        partner.set(row, column);
      }
      const order = [...partner.values()];
      if (order.some((value, index) => index > 0 && value < (order[index - 1] ?? 0))) return undefined;
      // Between two pairs: one row for one row was rewritten. More rows left
      // on both sides may be rewritten, removed or added - unknown.
      let [row, other] = [0, 0];
      for (const [nextRow, nextOther] of [...partner, [before.length, after.length] as [number, number]]) {
        const [left, right] = [nextRow - row, nextOther - other];
        if (left === 1 && right === 1) partner.set(row, other);
        else if (left && right) return undefined;
        [row, other] = [nextRow + 1, nextOther + 1];
      }
    }
    let done = 0;
    const add = (at: number, until: number) => {
      if (until > done) added.set(at, [...(added.get(at) ?? []), ...after.slice(done, until)]);
    };
    for (const [row, other] of [...partner].sort(([left], [right]) => left - right)) {
      add(i + row, other);
      matched[i + row] = after[other];
      done = other + 1;
    }
    add(nextI, after.length);
    if (nextI < base.length) matched[nextI] = side[nextJ];
    [i, j] = [nextI + 1, nextJ + 1];
  }
  return { matched, added };
}

/** All rows of the three versions in document order, or undefined when they
 * cannot be lined up without guessing. */
export function compareRepeats(base: RuntimeValue, mine: RuntimeValue, current: RuntimeValue): RepeatSlot[] | undefined {
  const [original, own, other] = [toRows(base), toRows(mine), toRows(current)];
  if (!original || !own || !other) return undefined;
  const [ownAlignment, otherAlignment] = [align(original, own), align(original, other)];
  if (!ownAlignment || !otherAlignment) return undefined;
  const slots: RepeatSlot[] = [];
  for (let position = 0; position <= original.length; position += 1) {
    const ownAdded = [...(ownAlignment.added.get(position) ?? [])];
    for (const row of otherAlignment.added.get(position) ?? []) {
      const twin = ownAdded.findIndex((item) => item.key === row.key);
      const [equal] = twin >= 0 ? ownAdded.splice(twin, 1) : [];
      slots.push({ ...(equal ? { mine: equal.value } : {}), current: row.value });
    }
    for (const row of ownAdded) slots.push({ mine: row.value });
    const origin = original[position];
    if (!origin) break;
    slots.push({
      position, base: origin.value,
      mine: ownAlignment.matched[position]?.value, current: otherAlignment.matched[position]?.value,
    });
  }
  // Added on one side only, as [slot, row].
  const added = (side: 'mine' | 'current') => slots.flatMap((slot): Array<[RepeatSlot, Row]> => {
    const [own, other] = side === 'mine' ? [slot.mine, slot.current] : [slot.current, slot.mine];
    const [row] = slot.position === undefined && other === undefined ? toRows([own ?? null]) ?? [] : [];
    return row ? [[slot, row]] : [];
  });
  for (const [left, own] of added('mine')) {
    for (const [right, other] of added('current')) if (similarity(own, other) > 0) left.similar = right.similar = true;
  }
  return slots;
}
