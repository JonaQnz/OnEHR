import { yesNoValue, type ProportionKind } from 'core';
import { RuntimeValueError } from './opt/runtimeValue';

const proportionCodes: Record<ProportionKind, number> = {
  ratio: 0, unitary: 1, percent: 2, fraction: 3, integer_fraction: 4,
};

function numberValue(value: unknown): number {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && value.trim() ? Number(value) : NaN;
}

/** Refuses what is neither yes nor no, instead of storing it as yes. */
export function booleanValue(value: unknown, field: string): boolean {
  const answer = yesNoValue(value);
  if (answer === undefined) throw new RuntimeValueError(`${field}: Bitte Ja oder Nein auswählen.`);
  return answer;
}

export function countMagnitude(value: unknown, field: string): number {
  const magnitude = numberValue(value);
  if (!Number.isSafeInteger(magnitude)) {
    throw new RuntimeValueError(`${field}: DV_COUNT erfordert eine ganze Zahl.`);
  }
  return magnitude;
}

export function proportionParts(value: unknown, field: string, configuredKind?: ProportionKind, allowedKinds: ProportionKind[] = []) {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  const numerator = numberValue(source ? source.numerator : value);
  const explicitDenominator = source?.denominator;
  const denominatorValue = numberValue(explicitDenominator);
  // An unconstrained proportion is a ratio. A denominator alone does not
  // distinguish e.g. a ratio over 100 from an explicitly modeled percentage.
  const kind = configuredKind ?? (allowedKinds.length === 0 || allowedKinds.includes('ratio')
    ? 'ratio' : allowedKinds.length === 1 ? allowedKinds[0] : undefined);
  if (!kind || (allowedKinds.length > 0 && !allowedKinds.includes(kind))) {
    throw new RuntimeValueError(`${field}: Der Typ des Verhältnisses muss zum openEHR-Template passen.`);
  }
  const fixedDenominator = kind === 'unitary' ? 1 : kind === 'percent' ? 100 : undefined;
  const denominator = explicitDenominator === undefined ? fixedDenominator : denominatorValue;
  if (!Number.isFinite(numerator) || denominator === undefined || !Number.isFinite(denominator) || denominator === 0) {
    throw new RuntimeValueError(`${field}: Zähler und Nenner müssen Zahlen sein. Der Nenner darf nicht 0 sein.`);
  }
  if (fixedDenominator !== undefined && denominator !== fixedDenominator) {
    throw new RuntimeValueError(`${field}: Der Nenner muss ${fixedDenominator} sein.`);
  }
  if ((kind === 'fraction' || kind === 'integer_fraction') && (!Number.isInteger(numerator) || !Number.isInteger(denominator))) {
    throw new RuntimeValueError(`${field}: Zähler und Nenner müssen ganze Zahlen sein.`);
  }
  return { numerator, denominator, type: proportionCodes[kind] };
}
