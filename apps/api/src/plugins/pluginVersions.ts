const parts = (version: string) => (/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version)?.slice(1) ?? []).map((part) => Number(part ?? 0));

function compare(a: string, b: string): number {
  const left = parts(a), right = parts(b);
  for (let index = 0; index < 3; index += 1) if ((left[index] ?? 0) !== (right[index] ?? 0)) return (left[index] ?? 0) - (right[index] ?? 0);
  return 0;
}

export const newerVersion = (a: string, b: string) => compare(a, b) > 0;

/** Whether a version fits the range of a dependency: *, 1.2.3, ^1.2.3, ~1.2.3 or >=1.2.3. Anything else does not. */
export function fitsRange(version: string, range: string): boolean {
  if (range.trim() === '*') return true;
  const match = /^(\^|~|>=|=)?(\d+(?:\.\d+){0,2})$/.exec(range.trim());
  if (!match) return false;
  const [, sign, wanted] = match;
  if (!sign || sign === '=') return compare(version, wanted) === 0;
  if (compare(version, wanted) < 0) return false;
  if (sign === '>=') return true;
  const have = parts(version), want = parts(wanted);
  // Below 1.0.0 a new second number may break things, as npm sees it too.
  return have[0] === want[0] && ((sign === '^' && want[0] > 0) || have[1] === want[1]);
}
