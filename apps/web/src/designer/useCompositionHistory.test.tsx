import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { COMPOSITION_EXTENSION_KEY, COMPOSITION_SCHEMA_VERSION, type CompositionDefinition } from 'core';
import { useCompositionHistory } from './useCompositionHistory';
import CompositionBuilder from '../pages/CompositionBuilder';

function baseComposition(): CompositionDefinition {
  return {
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    pages: [
      {
        id: 'page-1',
        title: 'Aufnahme',
        blocks: [
          { id: 'block-1', type: 'text', title: 'Hinweis', content: 'Erster Text' },
          { id: 'block-2', type: 'text', title: 'Zweiter Hinweis', content: 'Zweiter Text' },
        ],
        layout: [
          { id: 'layout-1', element: 'block', blockId: 'block-1' },
          { id: 'layout-2', element: 'block', blockId: 'block-2' },
          { id: 'layout-header', element: 'Header', label: 'Abschnitt' },
        ],
      },
      {
        id: 'page-2',
        title: 'Zweite Seite',
        blocks: [],
        layout: [],
      },
    ],
  };
}

type HistoryApi = ReturnType<typeof useCompositionHistory>;

function renderHistory(initial: CompositionDefinition) {
  const latest: { value?: { api: HistoryApi; composition: CompositionDefinition } } = {};

  function Harness() {
    const [composition, setComposition] = useState<CompositionDefinition>(initial);
    const api = useCompositionHistory(composition, setComposition);
    latest.value = { api, composition };
    return <output data-testid="hook-composition">{JSON.stringify(composition)}</output>;
  }

  render(<Harness />);

  return {
    get api(): HistoryApi {
      if (!latest.value) throw new Error('Harness did not render');
      return latest.value.api;
    },
    get composition(): CompositionDefinition {
      if (!latest.value) throw new Error('Harness did not render');
      return latest.value.composition;
    },
  };
}

const structuralChanges: Array<[string, (current: CompositionDefinition) => CompositionDefinition]> = [
  [
    'block add',
    (current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0
        ? {
            ...page,
            blocks: [...page.blocks, { id: 'block-3', type: 'text', title: 'Neu', content: '' }],
            layout: [...page.layout, { id: 'layout-3', element: 'block', blockId: 'block-3' }],
          }
        : page),
    }),
  ],
  [
    'block remove',
    (current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0
        ? {
            ...page,
            blocks: page.blocks.filter((block) => block.id !== 'block-2'),
            layout: page.layout.filter((entry) => entry.blockId !== 'block-2'),
          }
        : page),
    }),
  ],
  [
    'block move',
    (current) => ({
      ...current,
      pages: current.pages.map((page, index) => {
        if (index !== 0) return page;
        const first = page.layout.filter((entry) => entry.id === 'layout-1' || entry.id === 'layout-2');
        return {
          ...page,
          layout: [...page.layout.filter((entry) => entry.id !== 'layout-1' && entry.id !== 'layout-2'), ...[...first].reverse()],
        };
      }),
    }),
  ],
  [
    'page add',
    (current) => ({
      ...current,
      pages: [...current.pages, { id: 'page-3', title: 'Seite 3', blocks: [], layout: [] }],
    }),
  ],
  [
    'page remove',
    (current) => ({
      ...current,
      pages: current.pages.filter((page) => page.id !== 'page-2'),
    }),
  ],
  [
    'page rename',
    (current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0 ? { ...page, title: 'Umbenannt' } : page),
    }),
  ],
  [
    'layout change',
    (current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0
        ? {
            ...page,
            layout: page.layout.map((entry) => entry.id === 'layout-header' ? { ...entry, label: 'Neuer Abschnitt' } : entry),
          }
        : page),
    }),
  ],
  [
    'viewMode setting',
    (current) => ({ ...current, viewMode: 'stacked' }),
  ],
  [
    'requireAtomicCommit setting',
    (current) => ({ ...current, requireAtomicCommit: true }),
  ],
  [
    'widget package setting',
    (current) => ({ ...current, widgetPackageIds: ['package-1'] }),
  ],
];

describe('useCompositionHistory', () => {
  it.each(structuralChanges)('records a %s as exactly one undo step and redoes it', (_name, change) => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    let changed!: CompositionDefinition;
    act(() => {
      harness.api.apply((current) => {
        changed = change(current);
        return changed;
      });
    });

    expect(harness.composition).toEqual(changed);
    expect(harness.api.canUndo).toBe(true);
    expect(harness.api.canRedo).toBe(false);

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
    expect(harness.api.canUndo).toBe(false);
    expect(harness.api.canRedo).toBe(true);

    act(() => harness.api.redo());
    expect(harness.composition).toEqual(changed);
    expect(harness.api.canUndo).toBe(true);
    expect(harness.api.canRedo).toBe(false);
  });

  it('does not record a no-op change', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    act(() => harness.api.apply((current) => current));
    expect(harness.api.canUndo).toBe(false);
    expect(harness.api.canRedo).toBe(false);

    act(() => harness.api.apply((current) => ({ ...current, pages: current.pages.map((page) => ({ ...page })) })));
    expect(harness.api.canUndo).toBe(false);

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
  });

  it('records a text edit as exactly one step on commit/blur, not on every keystroke', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    act(() => harness.api.beginTextEdit());
    act(() => harness.api.apply((current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0 ? { ...page, title: 'Auf' } : page),
    })));
    act(() => harness.api.apply((current) => ({
      ...current,
      pages: current.pages.map((page, index) => index === 0 ? { ...page, title: 'Aufnahme Neu' } : page),
    })));

    expect(harness.composition.pages[0].title).toBe('Aufnahme Neu');
    expect(harness.api.canUndo).toBe(false);

    act(() => harness.api.commitTextEdit());
    expect(harness.api.canUndo).toBe(true);
    expect(harness.api.canRedo).toBe(false);

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
    expect(harness.api.canUndo).toBe(false);
    expect(harness.api.canRedo).toBe(true);

    act(() => harness.api.redo());
    expect(harness.composition.pages[0].title).toBe('Aufnahme Neu');
    expect(harness.api.canRedo).toBe(false);
  });

  it('does not record a text edit that did not change the composition', () => {
    const harness = renderHistory(baseComposition());

    act(() => harness.api.beginTextEdit());
    act(() => harness.api.commitTextEdit());

    expect(harness.api.canUndo).toBe(false);
    expect(harness.api.canRedo).toBe(false);
  });

  it('keeps successive structural changes as separate steps and clears redo on a new edit', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    act(() => harness.api.apply((current) => ({ ...current, viewMode: 'stacked' })));
    act(() => harness.api.apply((current) => ({ ...current, requireAtomicCommit: false })));

    act(() => harness.api.undo());
    expect(harness.composition.viewMode).toBe('stacked');
    expect(harness.composition.requireAtomicCommit).toBeUndefined();
    expect(harness.api.canRedo).toBe(true);

    act(() => harness.api.apply((current) => ({ ...current, pages: current.pages.map((page, index) => index === 0 ? { ...page, title: 'Neu' } : page) })));
    expect(harness.api.canRedo).toBe(false);

    act(() => harness.api.undo());
    expect(harness.composition.pages[0].title).toBe('Aufnahme');
    expect(harness.composition.viewMode).toBe('stacked');

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
    expect(harness.api.canUndo).toBe(false);
  });

  it('reset clears undo and redo history', () => {
    const harness = renderHistory(baseComposition());

    act(() => harness.api.apply((current) => ({ ...current, viewMode: 'stacked' })));
    act(() => harness.api.undo());
    expect(harness.api.canRedo).toBe(true);

    act(() => harness.api.reset());
    expect(harness.api.canUndo).toBe(false);
    expect(harness.api.canRedo).toBe(false);

    act(() => harness.api.undo());
    expect(harness.composition.viewMode).toBeUndefined();
    act(() => harness.api.redo());
    expect(harness.composition.viewMode).toBeUndefined();
  });
});

describe('useCompositionHistory coalesced steps', () => {
  type ApplyWithOptions = (
    updater: (current: CompositionDefinition) => CompositionDefinition,
    options?: { coalesceKey?: string },
  ) => void;

  const addFormBlock = (current: CompositionDefinition): CompositionDefinition => ({
    ...current,
    pages: current.pages.map((page, index) => index === 0
      ? {
          ...page,
          blocks: [...page.blocks, { id: 'block-x', type: 'form', formId: 'form-a', title: 'Form A' }],
          layout: [...page.layout, { id: 'layout-x', element: 'block', blockId: 'block-x' }],
        }
      : page),
  });

  const setFormId = (formId: string) => (current: CompositionDefinition): CompositionDefinition => ({
    ...current,
    pages: current.pages.map((page) => ({
      ...page,
      blocks: page.blocks.map((block) => block.id === 'block-x' && block.type === 'form'
        ? { ...block, formId, title: formId === 'form-b' ? 'Form B' : 'Form A' }
        : block),
    })),
  });

  function applyWith(harness: ReturnType<typeof renderHistory>, updater: (current: CompositionDefinition) => CompositionDefinition, options?: { coalesceKey?: string }) {
    act(() => {
      (harness.api.apply as ApplyWithOptions)(updater, options);
    });
  }

  it('undoes adding a block and picking its form in one step and redoes both', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    applyWith(harness, addFormBlock, { coalesceKey: 'block:block-x' });
    applyWith(harness, setFormId('form-b'), { coalesceKey: 'block:block-x' });

    expect(harness.composition.pages[0].blocks.find((block) => block.id === 'block-x')).toMatchObject({ formId: 'form-b' });

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
    expect(harness.api.canUndo).toBe(false);

    act(() => harness.api.redo());
    expect(harness.composition.pages[0].blocks.find((block) => block.id === 'block-x')).toMatchObject({ formId: 'form-b' });
    expect(harness.api.canUndo).toBe(true);
    expect(harness.api.canRedo).toBe(false);
  });

  it('does not coalesce a pick with the add when an unrelated apply happened in between', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    applyWith(harness, addFormBlock, { coalesceKey: 'block:block-x' });
    act(() => harness.api.apply((current) => ({ ...current, viewMode: 'stacked' })));
    applyWith(harness, setFormId('form-b'), { coalesceKey: 'block:block-x' });

    act(() => harness.api.undo());
    const afterUndo = harness.composition;
    expect(afterUndo.viewMode).toBe('stacked');
    expect(afterUndo.pages[0].blocks.find((block) => block.id === 'block-x')).toMatchObject({ formId: 'form-a' });
    expect(harness.api.canUndo).toBe(true);

    act(() => harness.api.undo());
    expect(harness.composition.viewMode).toBeUndefined();
    expect(harness.composition.pages[0].blocks.find((block) => block.id === 'block-x')).toMatchObject({ formId: 'form-a' });

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
  });

  it('records a new step when the same key is applied again after an undo', () => {
    const initial = baseComposition();
    const harness = renderHistory(initial);

    applyWith(harness, addFormBlock, { coalesceKey: 'block:block-x' });
    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
    expect(harness.api.canUndo).toBe(false);

    applyWith(harness, addFormBlock, { coalesceKey: 'block:block-x' });
    expect(harness.api.canUndo).toBe(true);

    act(() => harness.api.undo());
    expect(harness.composition).toEqual(initial);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubCompositionBackend(composition: CompositionDefinition) {
  const record = {
    id: 'comp-1',
    name: 'Test Composition',
    canonical_json: {
      id: 'comp-1',
      name: 'Test Composition',
      extensions: { [COMPOSITION_EXTENSION_KEY]: composition },
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/forms/comp-1')) return jsonResponse(record);
    if (url.endsWith('/forms')) return jsonResponse([]);
    if (url.endsWith('/functions/aql')) return jsonResponse({ functions: [] });
    if (url.endsWith('/plugins/widget-packages')) return jsonResponse({ packages: [] });
    return jsonResponse({});
  }));
}

async function renderCompositionBuilder(initial: CompositionDefinition) {
  stubCompositionBackend(initial);
  render(
    <MemoryRouter initialEntries={['/forms/comp-1']}>
      <Routes>
        <Route path="/forms/:id" element={<CompositionBuilder />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText('Test Composition');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CompositionBuilder undo/redo integration', () => {
  it('does not create an undo step when the composition is loaded', async () => {
    await renderCompositionBuilder(baseComposition());

    const undo = screen.getByRole('button', { name: 'Rückgängig' });
    const redo = screen.getByRole('button', { name: 'Wiederholen' });
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect((screen.getByLabelText('Seitentitel') as HTMLInputElement).value).toBe('Aufnahme');
    expect(undo).toBeDisabled();

    const viewMode = screen.getByLabelText('Ansicht im Vorgang') as HTMLSelectElement;
    fireEvent.change(viewMode, { target: { value: 'stacked' } });
    await waitFor(() => expect(undo).toBeEnabled());
  });

  it('shows Undo/Redo buttons in the header and enables them according to the history', async () => {
    await renderCompositionBuilder(baseComposition());

    const undo = screen.getByRole('button', { name: 'Rückgängig' });
    const redo = screen.getByRole('button', { name: 'Wiederholen' });
    expect(undo).toHaveAttribute('title', 'Rückgängig (Cmd/Ctrl+Z)');
    expect(redo).toHaveAttribute('title', 'Wiederholen (Cmd/Ctrl+Shift+Z)');
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();

    const viewMode = screen.getByLabelText('Ansicht im Vorgang') as HTMLSelectElement;
    fireEvent.change(viewMode, { target: { value: 'stacked' } });
    expect(viewMode.value).toBe('stacked');
    await waitFor(() => expect(undo).toBeEnabled());
    expect(redo).toBeDisabled();

    fireEvent.click(undo);
    expect(viewMode.value).toBe('tabs');
    expect(undo).toBeDisabled();
    expect(redo).toBeEnabled();

    fireEvent.click(redo);
    expect(viewMode.value).toBe('stacked');
    expect(undo).toBeEnabled();
    expect(redo).toBeDisabled();
  });

  it('records typing a page title as one step on blur', async () => {
    await renderCompositionBuilder(baseComposition());

    const title = screen.getByLabelText('Seitentitel') as HTMLInputElement;
    const undo = screen.getByRole('button', { name: 'Rückgängig' });
    const redo = screen.getByRole('button', { name: 'Wiederholen' });

    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: 'Auf' } });
    fireEvent.change(title, { target: { value: 'Aufnahme Neu' } });
    expect(title.value).toBe('Aufnahme Neu');
    expect(undo).toBeDisabled();

    fireEvent.blur(title);
    await waitFor(() => expect(undo).toBeEnabled());
    expect(redo).toBeDisabled();

    fireEvent.click(undo);
    expect(title.value).toBe('Aufnahme');
    expect(undo).toBeDisabled();
    expect(redo).toBeEnabled();

    fireEvent.click(redo);
    expect(title.value).toBe('Aufnahme Neu');
    expect(redo).toBeDisabled();
  });

  it('handles Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z outside inputs and ignores them inside form fields', async () => {
    await renderCompositionBuilder(baseComposition());

    const viewMode = screen.getByLabelText('Ansicht im Vorgang') as HTMLSelectElement;
    const undo = screen.getByRole('button', { name: 'Rückgängig' });

    fireEvent.change(viewMode, { target: { value: 'stacked' } });
    await waitFor(() => expect(undo).toBeEnabled());

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(viewMode.value).toBe('tabs');

    fireEvent.keyDown(document.body, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(viewMode.value).toBe('stacked');

    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(viewMode.value).toBe('tabs');

    fireEvent.keyDown(document.body, { key: 'Z', metaKey: true, shiftKey: true });
    expect(viewMode.value).toBe('stacked');

    const title = screen.getByLabelText('Seitentitel');
    fireEvent.focus(title);
    fireEvent.keyDown(title, { key: 'z', ctrlKey: true });
    expect(viewMode.value).toBe('stacked');
    fireEvent.keyDown(title, { key: 'z', metaKey: true });
    expect(viewMode.value).toBe('stacked');
    fireEvent.blur(title);

    const description = screen.getByLabelText('Seitenbeschreibung');
    fireEvent.keyDown(description, { key: 'z', ctrlKey: true });
    expect(viewMode.value).toBe('stacked');

    fireEvent.keyDown(viewMode, { key: 'z', ctrlKey: true });
    expect(viewMode.value).toBe('stacked');

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.textContent = 'Text';
    document.body.appendChild(editable);
    fireEvent.keyDown(editable, { key: 'z', ctrlKey: true });
    expect(viewMode.value).toBe('stacked');
    editable.remove();
  });

  it('clears the selected block and keeps the active page valid after undo/redo', async () => {
    await renderCompositionBuilder(baseComposition());

    fireEvent.click(screen.getByRole('tab', { name: 'Layout' }));
    fireEvent.click(screen.getByRole('button', { name: /Text \/ Hinweis/ }));
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeInTheDocument();

    const undo = screen.getByRole('button', { name: 'Rückgängig' });
    await waitFor(() => expect(undo).toBeEnabled());
    fireEvent.click(undo);
    expect(screen.queryByRole('button', { name: 'Entfernen' })).not.toBeInTheDocument();

    const pages = within(screen.getByRole('navigation', { name: 'Seiten' }));
    fireEvent.click(pages.getByRole('button', { name: /Zweite Seite/ }));
    expect((screen.getByLabelText('Seitentitel') as HTMLInputElement).value).toBe('Zweite Seite');

    fireEvent.click(screen.getByRole('button', { name: /Seite löschen/ }));
    expect(pages.queryByRole('button', { name: /Zweite Seite/ })).not.toBeInTheDocument();

    const redo = screen.getByRole('button', { name: 'Wiederholen' });
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig' }));
    expect(pages.getByRole('button', { name: /Zweite Seite/ })).toBeInTheDocument();
    expect(pages.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(redo).toBeEnabled();
  });

  it('stays on the page that is moved', async () => {
    await renderCompositionBuilder(baseComposition());

    const pages = within(screen.getByRole('navigation', { name: 'Seiten' }));
    fireEvent.click(screen.getByRole('button', { name: /Nach hinten/ }));

    expect(pages.getAllByRole('button').map((button) => button.getAttribute('aria-current'))).toEqual([null, 'page', null]);
    expect((screen.getByLabelText('Seitentitel') as HTMLInputElement).value).toBe('Aufnahme');
  });

  it('opens although the queries cannot be loaded', async () => {
    stubCompositionBackend(baseComposition());
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input).endsWith('/functions/aql') ? Promise.resolve(jsonResponse({ error: 'EHRbase antwortet nicht' }, 502)) : answer(input)));
    render(<MemoryRouter initialEntries={['/forms/comp-1']}><Routes><Route path="/forms/:id" element={<CompositionBuilder />} /></Routes></MemoryRouter>);

    expect(await screen.findByLabelText('Seitentitel')).toHaveValue('Aufnahme');
  });
});
