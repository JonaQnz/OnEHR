import React, { useEffect, useMemo, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasBridge, type CanvasBridge } from './useCanvasBridge';
import { createDesignerHistory } from './designerHistory';

/**
 * The vendored react-form-builder2 package's `lib/` output is not built by
 * this project's test command (only core/openehr-engine/plugins are), so the
 * real ReactFormBuilder module cannot be imported here. This canvas copies the
 * fork's contract exactly: Preview captures onLoad/onPost once in its
 * constructor into a module-global store (stores/store.js:121-124), subscribes
 * to the store without unsubscribing on unmount (preview.jsx:45), and
 * updateElement mutates its own state.data in place and dispatches updateOrder
 * (preview.jsx:73-88).
 */

type AnyItem = {
  id: string;
  label: string;
  helptext?: string;
  required?: boolean;
  parentId?: string;
  [key: string]: any;
};

type FakeState = { data: AnyItem[] };
type FakeListener = (state: FakeState) => void;

let externalOnLoad: (() => Promise<any[]> | any[]) | undefined;
let externalOnPost: ((data: any) => void) | undefined;

const fakeStore = {
  state: { data: [] as AnyItem[] } as FakeState,
  callbacks: [] as FakeListener[],
  reset() {
    externalOnLoad = undefined;
    externalOnPost = undefined;
    this.state = { data: [] };
    this.callbacks = [];
  },
  setExternalHandler(onLoad?: () => Promise<any[]> | any[], onPost?: (data: any) => void) {
    externalOnLoad = onLoad;
    externalOnPost = onPost;
  },
  subscribe(callback: FakeListener) {
    this.callbacks.push(callback);
    // beedle 0.8.1's subscribe returns true, not an unsubscribe function.
    return true;
  },
  setData(data: AnyItem[], saveData: boolean) {
    this.state = { data };
    this.callbacks.forEach((callback) => callback(this.state));
    if (saveData && externalOnPost) externalOnPost({ task_data: this.state.data });
  },
  dispatch(action: string, payload: any) {
    if (action === 'load') {
      const data: AnyItem[] = payload?.data || [];
      if (externalOnLoad) {
        void Promise.resolve(externalOnLoad()).then((loaded) => {
          const items: AnyItem[] = loaded || [];
          if (data && data.length > 0 && items.length === 0) data.forEach((y) => items.push(y));
          this.setData(items, false);
        });
      } else {
        this.setData(data, false);
      }
      return;
    }
    if (action === 'updateOrder') {
      const elements = payload as AnyItem[];
      const newData = elements.filter((x) => x && !x.parentId);
      elements.filter((x) => x && x.parentId).forEach((x) => newData.push(x));
      this.setData(newData, true);
    }
  },
};

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function field(id: string, label: string, extra: Partial<AnyItem> = {}): AnyItem {
  return { id, element: 'TextInput', label, helptext: 'H1', required: false, ...extra };
}

type TestCanvasProps = {
  data: AnyItem[];
  onLoad: () => Promise<any[]> | any[];
  onPost: (data: any) => void;
  renderEditForm: (props: { element: AnyItem; updateElement: (updated: AnyItem) => void }) => React.ReactNode;
};

class TestForkCanvas extends React.Component<TestCanvasProps, { data: AnyItem[]; editElement: AnyItem | null }> {
  private readonly _onUpdate: FakeListener;

  constructor(props: TestCanvasProps) {
    super(props);
    const { onLoad, onPost } = props;
    fakeStore.setExternalHandler(onLoad, onPost);
    this.state = { data: props.data || [], editElement: null };
    this._onUpdate = (state) => this._onChange(state.data);
  }

  componentDidMount() {
    fakeStore.subscribe(this._onUpdate);
    fakeStore.dispatch('load', { data: this.props.data || [] });
  }

  // Deliberately no unsubscribe, like the fork's Preview before the fix.

  _onChange(data: AnyItem[]) {
    this.setState({ data });
  }

  updateElement(element: AnyItem) {
    const { data } = this.state;
    let found = false;
    for (let i = 0; i < data.length; i++) {
      if (element.id === data[i].id) {
        data[i] = element;
        found = true;
        break;
      }
    }
    if (found) fakeStore.dispatch('updateOrder', data);
  }

  render() {
    const items = this.state.data.filter((item) => item && !item.parentId);
    return (
      <div>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`select-${item.id}`}
            onClick={() => this.setState({ editElement: item })}
          >
            {item.label}
          </button>
        ))}
        {this.state.editElement && this.props.renderEditForm({
          element: this.state.editElement,
          updateElement: (updated: AnyItem) => this.updateElement(updated),
        })}
      </div>
    );
  }
}

function CanvasBoundary({ onUnmount, children }: { onUnmount: () => void; children: React.ReactNode }) {
  useEffect(() => () => onUnmount(), [onUnmount]);
  return <>{children}</>;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function selectField(id: string) {
  fireEvent.click(screen.getByTestId(`select-${id}`));
  await flush();
}

type HarnessApi = {
  bridge: CanvasBridge;
  items: AnyItem[];
  saves: AnyItem[][];
  editActive: (patch: Partial<AnyItem>) => void;
  undo: () => void;
  redo: () => void;
  setCanvasVisible: (visible: boolean) => void;
};

function renderNewHarness(initialItems: AnyItem[]): HarnessApi {
  const saves: AnyItem[][] = [];
  let latest: {
    bridge: CanvasBridge;
    items: AnyItem[];
    editActive: (patch: Partial<AnyItem>) => void;
    undo: () => void;
    redo: () => void;
    setCanvasVisible: (visible: boolean) => void;
  } | null = null;

  function Harness() {
    const [builderItems, setBuilderItems] = useState<AnyItem[]>(() => deepClone(initialItems));
    const hydratedItems = useMemo(() => deepClone(builderItems), [builderItems]);
    const [canvasGeneration, setCanvasGeneration] = useState(0);
    const [canvasVisible, setCanvasVisibleLocal] = useState(true);

    const bridge = useCanvasBridge({
      builderItems,
      setBuilderItems,
      hydratedItems,
      onSave: (items) => {
        saves.push(deepClone(items));
      },
      canSave: () => true,
    });

    const applyHistorySnapshot = (items: AnyItem[]) => {
      bridge.onCanvasUnmount();
      bridge.builderItemsRef.current = items;
      setBuilderItems(items);
      setCanvasGeneration((generation) => generation + 1);
      saves.push(deepClone(items));
    };

    const undo = () => {
      const previous = bridge.history.undo(bridge.builderItemsRef.current);
      if (!previous) return;
      applyHistorySnapshot(previous);
    };

    const redo = () => {
      const next = bridge.history.redo(bridge.builderItemsRef.current);
      if (!next) return;
      applyHistorySnapshot(next);
    };

    const editActive = (patch: Partial<AnyItem>) => {
      const current = bridge.activeEditElement;
      if (!current) throw new Error('No active element to edit');
      const updated = { ...deepClone(current), ...patch };
      bridge.updateElementFnRef.current?.(updated);
      bridge.setActiveEditElement(deepClone(updated));
    };

    const customRenderEditForm = (editProps: { element: AnyItem; updateElement: (updated: AnyItem) => void }) => {
      bridge.bindEditor(editProps.updateElement, editProps.element);
      return null;
    };

    latest = { bridge, items: builderItems, editActive, undo, redo, setCanvasVisible: setCanvasVisibleLocal };

    return (
      <div>
        {canvasVisible && (
          <CanvasBoundary key={`canvas:${canvasGeneration}`} onUnmount={bridge.onCanvasUnmount}>
            <TestForkCanvas
              data={hydratedItems}
              onLoad={bridge.onLoad}
              onPost={bridge.onPost}
              renderEditForm={customRenderEditForm}
            />
          </CanvasBoundary>
        )}
      </div>
    );
  }

  render(<Harness />);

  return {
    get bridge() { if (!latest) throw new Error('Harness not rendered'); return latest.bridge; },
    get items() { if (!latest) throw new Error('Harness not rendered'); return latest.items; },
    saves,
    editActive: (patch) => { if (!latest) throw new Error('Harness not rendered'); latest.editActive(patch); },
    undo: () => { if (!latest) throw new Error('Harness not rendered'); latest.undo(); },
    redo: () => { if (!latest) throw new Error('Harness not rendered'); latest.redo(); },
    setCanvasVisible: (visible) => { if (!latest) throw new Error('Harness not rendered'); latest.setCanvasVisible(visible); },
  };
}

type OldHarnessApi = {
  items: AnyItem[];
  saves: AnyItem[][];
  activeEditElement: AnyItem | null;
  updateElementFnRef: React.MutableRefObject<((element: AnyItem) => void) | null>;
  editActive: (patch: Partial<AnyItem>) => void;
  undo: () => void;
  redo: () => void;
  setCanvasVisible: (visible: boolean) => void;
};

function renderOldHarness(initialItems: AnyItem[]): OldHarnessApi {
  const saves: AnyItem[][] = [];
  const history = createDesignerHistory<AnyItem[]>(50);
  let latest: {
    items: AnyItem[];
    activeEditElement: AnyItem | null;
    updateElementFnRef: React.MutableRefObject<((element: AnyItem) => void) | null>;
    editActive: (patch: Partial<AnyItem>) => void;
    undo: () => void;
    redo: () => void;
    setCanvasVisible: (visible: boolean) => void;
  } | null = null;

  function OldHarness() {
    const [builderItems, setBuilderItems] = useState<AnyItem[]>(() => deepClone(initialItems));
    const hydratedItems = useMemo(() => deepClone(builderItems), [builderItems]);
    const [activeEditElement, setActiveEditElement] = useState<AnyItem | null>(null);
    const updateElementFnRef = useRef<((element: AnyItem) => void) | null>(null);
    const [canvasGeneration, setCanvasGeneration] = useState(0);
    const [canvasVisible, setCanvasVisibleLocal] = useState(true);
    const [, setHistoryVersion] = useState(0);

    const handleSave = (postData: any) => {
      const items = Array.isArray(postData) ? postData : (postData?.task_data || builderItems);
      if (history.record(builderItems, items)) setHistoryVersion((version) => version + 1);
      setBuilderItems(items);
      saves.push(deepClone(items));
    };

    const applyHistorySnapshot = (items: AnyItem[]) => {
      setActiveEditElement(null);
      updateElementFnRef.current = null;
      setBuilderItems(items);
      setCanvasGeneration((generation) => generation + 1);
      saves.push(deepClone(items));
    };

    const undo = () => {
      const previous = history.undo(builderItems);
      if (!previous) return;
      setHistoryVersion((version) => version + 1);
      applyHistorySnapshot(previous);
    };

    const redo = () => {
      const next = history.redo(builderItems);
      if (!next) return;
      setHistoryVersion((version) => version + 1);
      applyHistorySnapshot(next);
    };

    const editActive = (patch: Partial<AnyItem>) => {
      if (!activeEditElement) throw new Error('No active element to edit');
      const updated = { ...deepClone(activeEditElement), ...patch };
      updateElementFnRef.current?.(updated);
      setActiveEditElement(deepClone(updated));
    };

    const customRenderEditForm = (editProps: { element: AnyItem; updateElement: (updated: AnyItem) => void }) => {
      updateElementFnRef.current = editProps.updateElement;
      if (activeEditElement?.id !== editProps.element?.id) {
        setTimeout(() => {
          setActiveEditElement(editProps.element);
        }, 0);
      }
      return null;
    };

    latest = {
      items: builderItems,
      activeEditElement,
      updateElementFnRef,
      editActive,
      undo,
      redo,
      setCanvasVisible: setCanvasVisibleLocal,
    };

    return (
      <div>
        {canvasVisible && (
          <TestForkCanvas
            key={`old-canvas:${canvasGeneration}`}
            data={hydratedItems}
            onLoad={async () => hydratedItems}
            onPost={handleSave}
            renderEditForm={customRenderEditForm}
          />
        )}
      </div>
    );
  }

  render(<OldHarness />);

  return {
    get items() { if (!latest) throw new Error('Harness not rendered'); return latest.items; },
    saves,
    get activeEditElement() { if (!latest) throw new Error('Harness not rendered'); return latest.activeEditElement; },
    get updateElementFnRef() { if (!latest) throw new Error('Harness not rendered'); return latest.updateElementFnRef; },
    editActive: (patch) => { if (!latest) throw new Error('Harness not rendered'); latest.editActive(patch); },
    undo: () => { if (!latest) throw new Error('Harness not rendered'); latest.undo(); },
    redo: () => { if (!latest) throw new Error('Harness not rendered'); latest.redo(); },
    setCanvasVisible: (visible) => { if (!latest) throw new Error('Harness not rendered'); latest.setCanvasVisible(visible); },
  };
}

async function editActiveField(api: { editActive: (patch: Partial<AnyItem>) => void }, patch: Partial<AnyItem>) {
  await act(async () => {
    api.editActive(patch);
  });
  await flush();
}

beforeEach(() => {
  fakeStore.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useCanvasBridge', () => {
  it('(a) undo/redo after two edits of the same field and a later edit of another field', async () => {
    const api = renderNewHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    expect(api.bridge.activeEditElement?.id).toBe('field-1');

    await editActiveField(api, { label: 'A' });
    await editActiveField(api, { label: 'B' });
    expect(api.items[0].label).toBe('B');

    await act(async () => { api.undo(); });
    await flush();
    expect(api.items[0].label).toBe('A');

    await act(async () => { api.redo(); });
    await flush();
    expect(api.items[0].label).toBe('B');

    await selectField('field-2');
    await editActiveField(api, { label: 'Other edited' });
    expect(api.items[1].label).toBe('Other edited');
    expect(api.items[0].label).toBe('B');
  });

  it('(b) undoing label edits keeps helptext/required changes made before them', async () => {
    const api = renderNewHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    await editActiveField(api, { helptext: 'H2', required: true });
    await editActiveField(api, { label: 'A' });
    await editActiveField(api, { label: 'B' });

    await act(async () => { api.undo(); });
    await flush();

    expect(api.items[0]).toMatchObject({
      label: 'A',
      helptext: 'H2',
      required: true,
    });
  });

  it('(c) editing field 2 after an unmount/remount keeps field 1 and never saves the old label', async () => {
    const api = renderNewHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    await editActiveField(api, { label: 'B' });
    expect(api.items[0].label).toBe('B');

    await act(async () => { api.setCanvasVisible(false); });
    await flush();
    expect(api.bridge.activeEditElement).toBeNull();
    expect(api.bridge.updateElementFnRef.current).toBeNull();

    await act(async () => { api.setCanvasVisible(true); });
    await flush();

    await selectField('field-2');
    await editActiveField(api, { label: 'Second edited' });

    expect(api.items[0].label).toBe('B');
    expect(api.items[1].label).toBe('Second edited');
    expect(api.saves.length).toBeGreaterThan(0);
    api.saves.forEach((saved) => {
      expect(saved[0].label).toBe('B');
    });
  });

  it('(d) keeps onPost and onLoad identity stable across rerenders', async () => {
    const api = renderNewHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    const onPost = api.bridge.onPost;
    const onLoad = api.bridge.onLoad;

    await selectField('field-1');
    await editActiveField(api, { label: 'Changed' });

    expect(api.bridge.onPost).toBe(onPost);
    expect(api.bridge.onLoad).toBe(onLoad);
  });

  it('supports the FormBuilder destructuring contract without throwing', () => {
    const captured: {
      value: {
        updateElementFnRef: React.MutableRefObject<((element: AnyItem) => void) | null>;
        activeEditElement: AnyItem | null;
        setActiveEditElement: React.Dispatch<React.SetStateAction<AnyItem | null>>;
        bindEditor: (updateElement: (element: AnyItem) => void, element: AnyItem) => void;
        onCanvasUnmount: () => void;
        historyVersion: number;
      } | null;
    } = { value: null };
    const onSave = vi.fn();
    const items = [field('field-1', 'Original')];

    function Consumer() {
      const {
        activeEditElement,
        setActiveEditElement,
        updateElementFnRef,
        historyVersion,
        bindEditor,
        onCanvasUnmount,
      } = useCanvasBridge({
        builderItems: items,
        setBuilderItems: () => undefined,
        hydratedItems: items,
        onSave,
        canSave: () => true,
      });
      updateElementFnRef.current = null;
      captured.value = {
        updateElementFnRef,
        activeEditElement,
        setActiveEditElement,
        bindEditor,
        onCanvasUnmount,
        historyVersion,
      };
      return <div data-testid="history-version">{historyVersion}</div>;
    }

    expect(() => render(<Consumer />)).not.toThrow();
    expect(captured.value?.updateElementFnRef.current).toBeNull();
    expect(captured.value?.activeEditElement).toBeNull();
    expect(screen.getByTestId('history-version')).toHaveTextContent('0');
  });

  it('does not record history or call onSave when canSave is false or postData has no array', async () => {
    let allowSave = false;
    const onSave = vi.fn();
    let latestBridge: CanvasBridge | null = null;
    const initial = [field('field-1', 'Original')];

    function Harness() {
      const [builderItems, setBuilderItems] = useState<AnyItem[]>(() => deepClone(initial));
      const bridge = useCanvasBridge({
        builderItems,
        setBuilderItems,
        hydratedItems: builderItems,
        onSave,
        canSave: () => allowSave,
      });
      latestBridge = bridge;
      return <div />;
    }

    render(<Harness />);
    const bridge = latestBridge as CanvasBridge | null;
    if (!bridge) throw new Error('Hook did not render');

    await act(async () => {
      bridge.onPost({ task_data: [{ id: 'field-1', label: 'Blocked' }] });
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(bridge.history.canUndo()).toBe(false);
    expect(bridge.builderItemsRef.current[0].label).toBe('Original');

    allowSave = true;
    await act(async () => {
      bridge.onPost({ task_data: 'not-an-array' });
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(bridge.history.canUndo()).toBe(false);
    expect(bridge.builderItemsRef.current[0].label).toBe('Original');
  });
});

describe('useCanvasBridge transient dirty flag', () => {
  it('(a) strips dirty from items posted by the canvas before storing or saving', async () => {
    const onSave = vi.fn();
    let latestBridge: CanvasBridge | null = null;
    const initial = [field('field-1', 'Original')];

    function Harness() {
      const [builderItems, setBuilderItems] = useState<AnyItem[]>(() => deepClone(initial));
      const bridge = useCanvasBridge({
        builderItems,
        setBuilderItems,
        hydratedItems: builderItems,
        onSave,
        canSave: () => true,
      });
      latestBridge = bridge;
      return <div />;
    }

    render(<Harness />);
    const bridge = latestBridge as CanvasBridge | null;
    if (!bridge) throw new Error('Hook did not render');

    await act(async () => {
      bridge.onPost({ task_data: [{ id: 'f1', label: 'x', dirty: true }] });
    });

    expect(Object.prototype.hasOwnProperty.call(bridge.builderItemsRef.current[0], 'dirty')).toBe(false);
    expect(onSave).toHaveBeenCalledTimes(1);
    const savedItems = onSave.mock.calls[0][0] as AnyItem[];
    expect(Object.prototype.hasOwnProperty.call(savedItems[0], 'dirty')).toBe(false);
  });

  it('(b) strips dirty from hydrated items returned by onLoad', async () => {
    const onSave = vi.fn();
    let latestBridge: CanvasBridge | null = null;

    function Harness() {
      const bridge = useCanvasBridge({
        builderItems: [],
        setBuilderItems: () => undefined,
        hydratedItems: [{ id: 'f1', label: 'x', dirty: true }],
        onSave,
        canSave: () => true,
      });
      latestBridge = bridge;
      return <div />;
    }

    render(<Harness />);
    const bridge = latestBridge as CanvasBridge | null;
    if (!bridge) throw new Error('Hook did not render');

    let loaded: AnyItem[] = [];
    await act(async () => {
      loaded = await bridge.onLoad();
    });

    expect(loaded).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(loaded[0], 'dirty')).toBe(false);
  });

  it('(c) bindEditor clears a truthy dirty flag on the element it receives', async () => {
    const onSave = vi.fn();
    let latestBridge: CanvasBridge | null = null;

    function Harness() {
      const bridge = useCanvasBridge({
        builderItems: [],
        setBuilderItems: () => undefined,
        hydratedItems: [],
        onSave,
        canSave: () => true,
      });
      latestBridge = bridge;
      return <div />;
    }

    render(<Harness />);
    const bridge = latestBridge as CanvasBridge | null;
    if (!bridge) throw new Error('Hook did not render');

    const element: AnyItem = { id: 'f1', label: 'x', dirty: true };
    await act(async () => {
      bridge.bindEditor(() => undefined, element);
    });

    expect(element.dirty).toBeFalsy();
  });
});

describe('old wiring reproduces the bug', () => {
  it('(a) undo jumps back to the mount-time list instead of the first edit', async () => {
    const api = renderOldHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    await editActiveField(api, { label: 'A' });
    await editActiveField(api, { label: 'B' });

    await act(async () => { api.undo(); });
    await flush();

    // WRONG on purpose: the stale handleSave closure recorded the mount-time
    // builderItems ("Original") as "before" for the second edit as well.
    expect(api.items[0].label).toBe('Original');
  });

  it('(b) undo loses helptext/required changes made before the label edits', async () => {
    const api = renderOldHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    await editActiveField(api, { helptext: 'H2', required: true });
    await editActiveField(api, { label: 'A' });
    await editActiveField(api, { label: 'B' });

    await act(async () => { api.undo(); });
    await flush();

    // WRONG on purpose: undo restores the mount-time snapshot, dropping the
    // helptext/required edit.
    expect(api.items[0]).toMatchObject({
      label: 'Original',
      helptext: 'H1',
      required: false,
    });
  });

  it('(c) keeps the stale active element and updateElement callback after the canvas unmounts', async () => {
    const api = renderOldHarness([field('field-1', 'Original'), field('field-2', 'Other')]);
    await flush();

    await selectField('field-1');
    await editActiveField(api, { label: 'B' });

    await act(async () => { api.setCanvasVisible(false); });
    await flush();

    // WRONG on purpose: without onCanvasUnmount the stale inspector bindings
    // survive the tab switch and still point at the unmounted Preview.
    expect(api.activeEditElement?.id).toBe('field-1');
    expect(api.updateElementFnRef.current).not.toBeNull();

    await act(async () => { api.setCanvasVisible(true); });
    await flush();

    await selectField('field-2');
    await editActiveField(api, { label: 'Second edited' });

    expect(api.items[0].label).toBe('B');
    expect(api.items[1].label).toBe('Second edited');
  });
});
