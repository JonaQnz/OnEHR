import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { fieldFindings, type MappingFieldResult, type MappingFindings } from 'core';
import { stubApi } from '../../test/mappings';
import { FhirMark, FieldFhir } from './FieldFhir';
import { reachesFhir, useFindings } from './useFindings';

afterEach(() => vi.unstubAllGlobals());

const result = (flatPath: string, outcome: MappingFieldResult['outcome'], paths: string[] = [], reason?: MappingFieldResult['reason']): MappingFieldResult =>
  ({ flatPath, outcome, targets: paths.map((path) => ({ path })), ...(reason ? { reason } : {}) });
const findings: MappingFindings = {
  run: { resourceType: 'Condition', startedAt: '2026-12-01T10:00:00Z', results: [
    result('t/note', 'arrives', ['note.text', 'code.text']), result('t/side', 'lost'), result('t/severity', 'untested', [], 'blocks'),
    result('t/period/lower', 'arrives', ['onsetPeriod.start']), result('t/period/upper', 'lost'),
  ] },
  plan: [{ flatPath: 't/side', resourceType: 'Condition', targetPath: 'bodySite', updatedAt: '2026-12-01T10:00:00Z' }],
};
const known = { resourceType: 'Condition', tested: true, of: fieldFindings(findings) };

it.each([
  ['t/note', 'Kommt in FHIR anKommentar und eine weitere Stelle'],
  ['t/side', 'Geht auf dem Weg nach FHIR verlorenGeplantes Ziel: Körperstelle'],
  ['t/severity', 'Ist es ausgefüllt, kommt das ganze Dokument nicht in FHIR an'],
  ['t/period', /^Kommt nur zum Teil in FHIR an/],
  ['t/unknown', 'Nicht geprüft, ob der Wert in FHIR ankommt'],
])('says at a field of a form what becomes of it: %s', (flatPath, says) => {
  const open = vi.fn();
  render(<FieldFhir flatPath={flatPath} findings={known} onOpen={open} />);
  const line = screen.getByRole('button');
  if (typeof says === 'string') expect(line.textContent).toBe(says); else expect(line.textContent).toMatch(says);
  fireEvent.click(line);
  expect(open).toHaveBeenCalledOnce();
});

it('marks only fields whose value gets there', () => {
  render(<><FhirMark flatPath="t/note" findings={known} /><FhirMark flatPath="t/side" findings={known} /></>);
  expect(screen.getAllByText('FHIR')).toHaveLength(1);
  expect(reachesFhir(known.of('t/period'))).toBe(true);
});

it('adds nothing to the designer when there is nothing to say, and asks again on every return', async () => {
  const answers: Record<string, unknown> = { 'GET /mappings/templates/t/findings': { plan: [] } };
  const calls = stubApi(answers);
  const { result: hook, rerender } = renderHook(({ inView }) => useFindings('t', inView), { initialProps: { inView: true } });
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(hook.current).toBeNull();
  answers['GET /mappings/templates/t/findings'] = findings;
  rerender({ inView: false });
  rerender({ inView: true });
  await waitFor(() => expect(hook.current).toMatchObject({ resourceType: 'Condition', tested: true }));
  // An older server does not know this address yet.
  delete answers['GET /mappings/templates/t/findings'];
  rerender({ inView: false });
  rerender({ inView: true });
  await waitFor(() => expect(hook.current).toBeNull());
});
