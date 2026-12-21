import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { COMPOSITION_EXTENSION_KEY, COMPOSITION_SCHEMA_VERSION, type CompositionDefinition } from 'core';
import { isSaveDirty, useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import type { FormSaveStatus } from './formSaveCoordinator';
import { resetFormSaveCoordinatorsForTests } from './formSaveCoordinator';

vi.mock('react-form-builder2', () => ({
  default: { Registry: { register: () => undefined } },
  ReactFormBuilder: () => null,
}));
vi.mock('react-form-builder2/dist/app.css', () => ({}));
vi.mock('./CompositionBuilderCanvas', () => ({ CompositionBuilderCanvas: () => null }));
import CompositionBuilder from '../pages/CompositionBuilder';

const DEFAULT_LEAVE_MESSAGE = 'Es gibt ungespeicherte Änderungen. Seite trotzdem verlassen?';

function GuardHarness({ dirty, message }: { dirty: boolean; message?: string }) {
  const { confirmLeave } = useUnsavedChangesGuard(dirty, message);
  const [result, setResult] = useState('');
  return (
    <>
      <button type="button" onClick={() => setResult(String(confirmLeave()))}>leave</button>
      <output data-testid="confirm-result">{result}</output>
    </>
  );
}

function dispatchBeforeUnload() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetFormSaveCoordinatorsForTests();
});

describe('useUnsavedChangesGuard', () => {
  it('registers beforeunload only while dirty and removes it when clean or unmounted', () => {
    const { rerender, unmount } = render(<GuardHarness dirty={false} />);
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    rerender(<GuardHarness dirty />);
    expect(dispatchBeforeUnload().defaultPrevented).toBe(true);

    rerender(<GuardHarness dirty={false} />);
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    rerender(<GuardHarness dirty />);
    expect(dispatchBeforeUnload().defaultPrevented).toBe(true);
    unmount();
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });

  it('prevents leaving with the default message while dirty and with a custom message', () => {
    const addEventListener = vi.spyOn(window, 'addEventListener');
    const { unmount } = render(<GuardHarness dirty />);

    const findBeforeUnloadListener = () => {
      const call = [...addEventListener.mock.calls]
        .reverse()
        .find(([type]) => type === 'beforeunload');
      if (!call) throw new Error('No beforeunload listener registered');
      return call[1] as EventListener;
    };

    const defaultEvent = { preventDefault: vi.fn(), returnValue: '' };
    findBeforeUnloadListener()(defaultEvent as unknown as Event);
    expect(defaultEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(defaultEvent.returnValue).toBe(DEFAULT_LEAVE_MESSAGE);

    unmount();
    addEventListener.mockClear();
    const second = render(<GuardHarness dirty message="Eigene Warnung" />);
    const customEvent = { preventDefault: vi.fn(), returnValue: '' };
    findBeforeUnloadListener()(customEvent as unknown as Event);
    expect(customEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(customEvent.returnValue).toBe('Eigene Warnung');
    second.unmount();
  });

  it('confirmLeave returns true without asking when not dirty', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<GuardHarness dirty={false} />);

    fireEvent.click(screen.getByRole('button', { name: 'leave' }));

    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('confirm-result')).toHaveTextContent('true');
  });

  it('confirmLeave asks while dirty and follows the confirmation answer', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { rerender } = render(<GuardHarness dirty />);

    fireEvent.click(screen.getByRole('button', { name: 'leave' }));
    expect(confirm).toHaveBeenCalledWith(DEFAULT_LEAVE_MESSAGE);
    expect(screen.getByTestId('confirm-result')).toHaveTextContent('false');

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'leave' }));
    expect(screen.getByTestId('confirm-result')).toHaveTextContent('true');

    rerender(<GuardHarness dirty message="Andere Warnung" />);
    fireEvent.click(screen.getByRole('button', { name: 'leave' }));
    expect(confirm).toHaveBeenLastCalledWith('Andere Warnung');
  });
});

describe('isSaveDirty', () => {
  const cases: Array<[FormSaveStatus, boolean]> = [
    ['saving', true],
    ['pending', true],
    ['exclusive', true],
    ['error', true],
    ['conflict', true],
    ['idle', false],
    ['closed', false],
  ];

  it.each(cases)('treats %s as dirty=%s', (status, expected) => {
    expect(isSaveDirty(status)).toBe(expected);
  });
});

function baseComposition(): CompositionDefinition {
  return {
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    pages: [
      {
        id: 'page-1',
        title: 'Aufnahme',
        blocks: [],
        layout: [],
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubCompositionBackend(
  composition: CompositionDefinition,
  options: { getForm?: () => Promise<Response> } = {},
) {
  const baseRecord = {
    id: 'comp-guard',
    name: 'Test Composition',
    canonical_json: {
      id: 'comp-guard',
      name: 'Test Composition',
      revision: 1,
      extensions: { [COMPOSITION_EXTENSION_KEY]: composition },
    },
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/forms/comp-guard') && method === 'PUT') {
      const body = JSON.parse(String(init?.body || '{}'));
      return jsonResponse({
        ...baseRecord,
        canonical_json: { ...body, revision: 2 },
      });
    }
    if (url.endsWith('/forms/comp-guard')) {
      if (options.getForm) return options.getForm();
      return jsonResponse(baseRecord);
    }
    if (url.endsWith('/forms')) return jsonResponse([]);
    if (url.endsWith('/functions/aql')) return jsonResponse({ functions: [] });
    if (url.endsWith('/plugins/widget-packages')) return jsonResponse({ packages: [] });
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, baseRecord };
}

async function renderCompositionBuilder(
  composition: CompositionDefinition,
  options: { getForm?: () => Promise<Response> } = {},
) {
  const backend = stubCompositionBackend(composition, options);
  const rendered = render(
    <MemoryRouter initialEntries={['/forms/comp-guard']}>
      <Routes>
        <Route path="/forms/:id" element={<CompositionBuilder />} />
        <Route path="/forms" element={<div data-testid="home">Formulare</div>} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText('Test Composition');
  return { ...backend, ...rendered };
}

function getBackLink(container: HTMLElement): HTMLAnchorElement {
  const link = container.querySelector('a[href="/forms"]');
  if (!link) throw new Error('Back link not found');
  return link as HTMLAnchorElement;
}

function editViewMode(): HTMLSelectElement {
  const viewMode = screen.getByLabelText('Ansicht im Vorgang') as HTMLSelectElement;
  fireEvent.change(viewMode, { target: { value: 'stacked' } });
  return viewMode;
}

describe('CompositionBuilder unsaved changes guard', () => {
  it('shows unsaved-changes after an edit and hides it after a successful save', async () => {
    const { fetchMock } = await renderCompositionBuilder(baseComposition());

    expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument();
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    const viewMode = editViewMode();
    expect(viewMode.value).toBe('stacked');
    await waitFor(() => expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument());
    expect(dispatchBeforeUnload().defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Speichern/ }));

    await waitFor(() => expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(true);
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });

  it('hides unsaved-changes after undo returns to the saved composition', async () => {
    await renderCompositionBuilder(baseComposition());
    const viewMode = editViewMode();

    await waitFor(() => expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument());
    expect(dispatchBeforeUnload().defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig' }));

    expect(viewMode.value).toBe('tabs');
    await waitFor(() => expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument());
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });

  it('asks for confirmation on the back arrow while dirty and navigates only on OK', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { container } = await renderCompositionBuilder(baseComposition());
    editViewMode();
    await waitFor(() => expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument());
    const backLink = getBackLink(container);

    fireEvent.click(backLink);

    expect(confirm).toHaveBeenCalledWith(DEFAULT_LEAVE_MESSAGE);
    expect(screen.getByText('Test Composition')).toBeInTheDocument();
    expect(screen.queryByTestId('home')).not.toBeInTheDocument();

    confirm.mockReturnValue(true);
    fireEvent.click(backLink);

    await waitFor(() => expect(screen.getByTestId('home')).toBeInTheDocument());
  });

  it('navigates from the back arrow without confirmation after a successful save', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { container } = await renderCompositionBuilder(baseComposition());
    editViewMode();
    await waitFor(() => expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Speichern/ }));
    await waitFor(() => expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument());

    fireEvent.click(getBackLink(container));

    await waitFor(() => expect(screen.getByTestId('home')).toBeInTheDocument());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not guard beforeunload before the record loads or after a failed load', async () => {
    let rejectComposition!: (reason?: unknown) => void;
    const pending = new Promise<Response>((_resolve, reject) => {
      rejectComposition = reject;
    });
    stubCompositionBackend(baseComposition(), { getForm: () => pending });
    render(
      <MemoryRouter initialEntries={['/forms/comp-guard']}>
        <Routes>
          <Route path="/forms/:id" element={<CompositionBuilder />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Form wird geladen…')).toBeInTheDocument();
    expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument();
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    await act(async () => {
      rejectComposition(new Error('Laden fehlgeschlagen'));
    });

    expect(await screen.findByText('Laden fehlgeschlagen')).toBeInTheDocument();
    expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument();
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });
});
