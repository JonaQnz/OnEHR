import type { MappingRun } from 'core';

/** What a run does to the connected system. Shown before anyone starts one. */
export const TEST_NOTICE = 'onEHR speichert dafür je Template höchstens 40 erfundene Dokumente beim Testpatienten „Mapping-Test, onEHR“ und löscht sie danach wieder. In der Versionshistorie des Systems bleiben sie sichtbar.';

export const PROBE_STEPS: ReadonlyArray<{ title: string; parts: readonly string[] }> = [
  { title: 'Testpatient', parts: ['patient'] },
  { title: 'Erstes Dokument', parts: ['first'] },
  { title: 'Alle Felder', parts: ['all'] },
  { title: 'Genauer hinsehen', parts: ['narrow', 'alone', 'alternatives'] },
  { title: 'Aufräumen', parts: ['tidy'] },
];

/** The step a run is at; one past the last when it is done. */
export function probeStepOf({ step, finishedAt }: Pick<MappingRun, 'step' | 'finishedAt'>): number {
  if (finishedAt || step === 'done') return PROBE_STEPS.length;
  return Math.max(0, PROBE_STEPS.findIndex(({ parts }) => parts.includes(step)));
}
