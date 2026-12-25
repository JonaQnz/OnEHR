import { flattenResource } from 'core';

/** One line of a printed JSON document. */
export interface JsonLine {
  depth: number;
  key?: string;
  text: string;
  kind: 'open' | 'close' | 'string' | 'number' | 'literal';
  /** Where the value stands, e.g. `/code/coding/0/code`. */
  pointer: string;
}

/** Prints a document line by line and remembers which line holds which value. */
export function jsonLines(value: unknown): JsonLine[] {
  const lines: JsonLine[] = [];
  const print = (entry: unknown, key: string | undefined, depth: number, pointer: string, comma: string): void => {
    const own = { depth, ...(key === undefined ? {} : { key }), pointer };
    if (typeof entry === 'object' && entry !== null) {
      const children = Array.isArray(entry) ? entry.map((child, index) => [String(index), child] as const) : Object.entries(entry);
      const [open, close] = Array.isArray(entry) ? ['[', ']'] : ['{', '}'];
      if (!children.length) { lines.push({ ...own, text: `${open}${close}${comma}`, kind: 'open' }); return; }
      lines.push({ ...own, text: open, kind: 'open' });
      children.forEach(([name, child], index) => print(child, Array.isArray(entry) ? undefined : name, depth + 1, `${pointer}/${name}`, index < children.length - 1 ? ',' : ''));
      lines.push({ depth, text: `${close}${comma}`, kind: 'close', pointer });
    } else {
      lines.push({ ...own, text: `${JSON.stringify(entry) ?? 'null'}${comma}`, kind: typeof entry === 'string' ? 'string' : typeof entry === 'number' ? 'number' : 'literal' });
    }
  };
  print(value, undefined, 0, '', '');
  return lines;
}

/** What people would call the content of these places. The code system is named beside the path already. */
export const contentAt = (resource: unknown, paths: Iterable<string>): string[] =>
  [...new Set(valuesAt(resource, new Set([...paths].filter((path) => !path.endsWith('.system')))).map(({ value }) => value))];

/** The values of a resource that stand at one of the given paths. */
export function valuesAt(resource: unknown, paths: ReadonlySet<string>): Array<{ pointer: string; value: string }> {
  return flattenResource(resource).filter(({ path }) => paths.has(path)).map(({ pointer, value }) => ({ pointer, value: String(value) }));
}
