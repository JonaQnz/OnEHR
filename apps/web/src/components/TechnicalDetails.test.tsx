import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TechnicalDetails } from './TechnicalDetails';
import { FollowUpSteps } from './FollowUpSteps';

const step = { id: 'st1', kind: 'folder', path: 'Diagnosen/2026', versionUid: 'a::sys::1', ehrId: 'e1', status: 'failed', attempts: 10, lastError: 'directory unavailable', createdAt: '2026-12-22T10:00:00Z' };
const details = {
  session: { id: 'c1', ehrId: 'e1', revision: 3, status: 'in_progress' },
  sections: [{ blockId: 'b', formSessionId: 's1', formName: 'Diagnose', formVersion: '1.0.0', mode: 'edit', status: 'ready', revision: 2, changeType: null, providerReference: 'a::sys::1', baseVersionUid: 'a::sys::1', draftReference: null, sourceReference: null }],
  queries: [{ blockId: 'd', widgetName: 'Diagnosen', name: 'onehr::x', query: 'SELECT c/uid/value', parameters: { case_id: 'F-1' } }],
  transactions: [{ id: 't1', status: 'failed', operations: [{ id: 'o1', formSessionId: 's1', type: 'modification', status: 'failed', baseVersionUid: 'a::sys::1' }], errorCode: 'X', errorMessage: 'abgelehnt', createdAt: '2026-12-22T10:00:00Z' }],
  steps: [step],
};
const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

function stub(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).split('/admin/technical')[1];
    calls.push(path);
    return answers[path.split('?')[0]]();
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

function open() {
  const element = screen.getByText('Technische Details').closest('details')!;
  element.open = true;
  fireEvent(element, new Event('toggle'));
}

it('loads nothing until opened, then shows versions, AQL, save attempts and steps', async () => {
  const calls = stub({
    '/composition-sessions/c1': () => json(details),
    '/composition-sessions/c1/sections/s1/document': () => json({ stored: { versionUid: 'a::sys::1', document: { _type: 'COMPOSITION' } }, draft: { error: 'Wert ungültig' } }),
  });
  render(<TechnicalDetails sessionId="c1" encounterId="F-1" sectionName={() => 'Hauptdiagnose'} />);
  expect(calls).toEqual([]);
  open();
  expect(await screen.findByText('Formularteile')).toBeInTheDocument();
  expect(calls).toEqual(['/composition-sessions/c1?encounterId=F-1']);
  expect(screen.getByLabelText('AQL')).toHaveTextContent('SELECT c/uid/value');
  expect(screen.getByLabelText('Parameter')).toHaveTextContent('F-1');
  expect(screen.getByText('X: abgelehnt')).toBeInTheDocument();
  expect(screen.getByText('Ordnerablage: Diagnosen/2026')).toBeInTheDocument();
  // Documents are read one by one, on demand; one half may fail.
  fireEvent.click(screen.getByText('JSON anzeigen'));
  expect(await screen.findByLabelText('In EHRbase gespeichert')).toHaveTextContent('COMPOSITION');
  expect(screen.getByText('Wert ungültig')).toBeInTheDocument();
});

it('repeats a failed step and shows the new state', async () => {
  let done = false;
  const calls = stub({
    '/post-commit-steps': () => json({ steps: done ? [] : [step] }),
    '/post-commit-steps/st1/retry': () => { done = true; return json({ status: 'completed' }); },
  });
  render(<FollowUpSteps open />);
  const item = within((await screen.findByText('Ordnerablage: Diagnosen/2026')).closest('li')!);
  expect(item.getByText('Fehlgeschlagen')).toBeInTheDocument();
  expect(item.getByText('directory unavailable')).toBeInTheDocument();
  fireEvent.click(item.getByText('Jetzt ausführen'));
  expect(await screen.findByText('Es ist nichts offen.')).toBeInTheDocument();
  expect(calls).toEqual(['/post-commit-steps?open=true', '/post-commit-steps/st1/retry', '/post-commit-steps?open=true']);
});

it('follows a running step until it is done', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let calls = 0;
    stub({ '/post-commit-steps': () => json({ steps: [++calls === 1 ? { ...step, status: 'pending', attempts: 1, running: true, lastError: undefined } : { ...step, status: 'completed', lastError: undefined }] }) });
    render(<FollowUpSteps ehrId="e1" />);
    expect(await screen.findByText('Läuft')).toBeInTheDocument();
    expect(screen.queryByText('Jetzt ausführen')).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText('Erledigt')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('says when a repeated step failed again', async () => {
  stub({ '/post-commit-steps': () => json({ steps: [step] }), '/post-commit-steps/st1/retry': () => json({ status: 'pending' }) });
  render(<FollowUpSteps ehrId="e1" />);
  fireEvent.click(await screen.findByText('Jetzt ausführen'));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('wieder fehlgeschlagen'));
});
