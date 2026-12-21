/**
 * The result columns of an AQL query's top-level SELECT list, as EHRbase
 * names them in a result set: a column with `AS alias` is called `alias`,
 * one without is called `#<position>` (`#0`, `#1`, ...) - EHRbase's own
 * technical name for an unaliased column. Widgets map their value/label/time
 * columns onto these keys, so a stored query without aliases can still be
 * mapped (positionally) until someone gives the column a real alias.
 *
 * Pure and dependency-free: used by the widget editor (apps/web) and by the
 * widget mapping validation (apps/api), so both agree on the same keys.
 */

export interface AqlSelectColumn {
  /** Position in the SELECT list, 0-based. */
  index: number;
  /** The column expression without its alias, e.g. `c/context/start_time/value`. */
  expression: string;
  /** The `AS` alias, if the column has one. */
  alias?: string;
  /** The name of this column in an EHRbase result set: the alias, else `#<index>`. */
  key: string;
  /** Offset just past the expression (and its alias, if any) in the query text. */
  end: number;
}

export const AQL_COLUMN_ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const AQL_TECHNICAL_COLUMN = /^#(0|[1-9][0-9]*)$/;

export function technicalAqlColumnName(index: number): string {
  return `#${index}`;
}

const isWordChar = (char: string | undefined) => Boolean(char && /[A-Za-z0-9_]/.test(char));

/** Walks the query once, calling `visit` for every character outside string
 * literals with the current bracket/parenthesis depth. Returning true stops. */
function scan(query: string, from: number, visit: (index: number, depth: number) => boolean | void): void {
  let depth = 0;
  let quote: string | undefined;
  for (let i = from; i < query.length; i += 1) {
    const char = query[i];
    if (quote) {
      if (char === quote) {
        if (query[i + 1] === quote) i += 1; // doubled quote inside a literal
        else quote = undefined;
      }
      continue;
    }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === '(' || char === '[') { depth += 1; continue; }
    if (char === ')' || char === ']') { depth = Math.max(0, depth - 1); continue; }
    if (visit(i, depth)) return;
  }
}

function keywordAt(query: string, index: number, keyword: string): boolean {
  return query.substr(index, keyword.length).toUpperCase() === keyword
    && !isWordChar(query[index - 1]) && !isWordChar(query[index + keyword.length]);
}

/** Parses the top-level SELECT list. Returns [] if the query has no
 * recognisable `SELECT ... FROM`. */
export function parseAqlSelectColumns(query: string | undefined): AqlSelectColumn[] {
  if (!query) return [];
  let selectEnd = -1;
  scan(query, 0, (i, depth) => {
    if (depth === 0 && keywordAt(query, i, 'SELECT')) { selectEnd = i + 'SELECT'.length; return true; }
  });
  if (selectEnd < 0) return [];

  let fromStart = -1;
  const separators: number[] = [];
  scan(query, selectEnd, (i, depth) => {
    if (depth !== 0) return;
    if (query[i] === ',') separators.push(i);
    else if (keywordAt(query, i, 'FROM')) { fromStart = i; return true; }
  });
  if (fromStart < 0) return [];

  let listStart = selectEnd;
  const modifiers = /^\s*(?:DISTINCT\b\s*)?(?:TOP\s+\d+\b\s*)?/i.exec(query.slice(listStart, fromStart));
  if (modifiers) listStart += modifiers[0].length;
  const bounds = [listStart, ...separators.filter((index) => index > listStart).map((index) => index + 1)];
  const ends = [...separators.filter((index) => index > listStart), fromStart];

  const columns: AqlSelectColumn[] = [];
  bounds.forEach((start, index) => {
    const raw = query.slice(start, ends[index]);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const end = start + raw.replace(/\s+$/, '').length;
    const aliasMatch = /\s+AS\s+([A-Za-z_][A-Za-z0-9_]*)$/i.exec(trimmed);
    const alias = aliasMatch?.[1];
    const expression = aliasMatch ? trimmed.slice(0, aliasMatch.index).trim() : trimmed;
    const position = columns.length;
    columns.push({
      index: position,
      expression,
      ...(alias ? { alias } : {}),
      key: alias ?? technicalAqlColumnName(position),
      end,
    });
  });
  return columns;
}

/** Gives the SELECT column at `index` the alias `alias` (adding `AS alias`,
 * or replacing an existing alias). Throws on an invalid or duplicate alias. */
export function setAqlSelectColumnAlias(query: string, index: number, alias: string): string {
  const name = alias.trim();
  if (!AQL_COLUMN_ALIAS.test(name)) throw new Error(`"${alias}" is not a valid AQL alias (letters, digits, underscore; not starting with a digit)`);
  const columns = parseAqlSelectColumns(query);
  const column = columns[index];
  if (!column) throw new Error(`The query has no SELECT column at position ${index}`);
  if (columns.some((other) => other.index !== index && other.alias?.toLowerCase() === name.toLowerCase())) {
    throw new Error(`The alias "${name}" is already used by another column`);
  }
  if (column.alias) {
    const head = query.slice(0, column.end);
    const replaced = head.replace(/(\s+AS\s+)[A-Za-z_][A-Za-z0-9_]*$/i, `$1${name}`);
    return replaced + query.slice(column.end);
  }
  return `${query.slice(0, column.end)} AS ${name}${query.slice(column.end)}`;
}
