/**
 * The rows of repeatable groups. A group inside a repeatable group keeps its
 * rows in the outer row they belong to: values.befund[0].analyt[1], at the path
 * `befund[0].analyt[1]`. The form and its script worker both go through here.
 */
export type GroupRow = Record<string, unknown>;

/** A row on the way to an inner group, the outermost first. */
export interface RowStep { groupId: string; index: number }

/** The outer group of every inner one. */
export type GroupParents = Record<string, string>;

export function rowsOf(value: unknown): GroupRow[] {
  return Array.isArray(value)
    ? value.filter((item): item is GroupRow => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    : [];
}

/** The path of a field or group, the one its messages have. */
export function pathIn(outer: RowStep[], id: string): string {
  return [...outer.map(({ groupId, index }) => `${groupId}[${index}]`), id].join('.');
}

/** The rows a group has in one outer row, or at the top without any. */
export function rowsIn(values: GroupRow, outer: RowStep[], groupId: string): GroupRow[] {
  const around = outer.reduce<GroupRow | undefined>((scope, step) => rowsOf(scope?.[step.groupId])[step.index], values);
  return rowsOf(around?.[groupId]);
}

/** The values with other rows for a group. As they were if the outer row is gone. */
export function withRows<T extends GroupRow>(values: T, outer: RowStep[], groupId: string, rows: GroupRow[]): T {
  const [step, ...inner] = outer;
  if (!step) return { ...values, [groupId]: rows };
  const around = rowsOf(values[step.groupId]);
  if (!around[step.index]) return values;
  return { ...values, [step.groupId]: around.map((row, index) => (index === step.index ? withRows(row, inner, groupId, rows) : row)) };
}

/** Every row of a group with its path, in the order of the form. */
export function everyRow(values: GroupRow, groupId: string, parents: GroupParents): Array<{ row: GroupRow; path: string }> {
  const parent = parents[groupId];
  const around = parent ? everyRow(values, parent, parents) : [{ row: values, path: '' }];
  return around.flatMap(({ row, path }) => rowsOf(row[groupId]).map((entry, index) => (
    { row: entry, path: `${path && `${path}.`}${groupId}[${index}]` })));
}
