import { useCallback, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { createDesignerHistory } from './designerHistory';
import type { DesignerHistory } from './designerHistory';

/**
 * Bridge between FormBuilder's React state and the vendored
 * react-form-builder2 Preview canvas.
 *
 * Root causes this hook fixes:
 * - preview.jsx:23-24 captures onLoad/onPost once per mount into the
 *   module-global store (stores/store.js:121-124). FormBuilder used to pass
 *   handleSave directly (FormBuilder.tsx:2573), and handleSave read
 *   `builderItems` from its render closure (:1636, :1646). From the second edit
 *   after a mount, history.record got the mount-time list as "before", so undo
 *   jumped back there (and applyHistorySnapshot :1676 persisted it).
 * - Switching Designer -> Preview -> Designer unmounts the canvas, but
 *   preview.jsx:45 subscribed to the global store and never unsubscribed, while
 *   activeEditElement and updateElementFnRef (FormBuilder.tsx:1012-1014, set in
 *   customRenderEditForm :1956) survived the unmount. The inspector kept writing
 *   through the unmounted Preview's updateElement (preview.jsx:73-88), which
 *   mutated its stale state.data in place and dispatched updateOrder with it.
 *
 * onPost/onLoad are referentially stable for the component's whole life and
 * only read refs, never React render state. Builder items are deep-cloned
 * before they enter the bridge because the fork mutates its data in place.
 */
export interface CanvasBridgeHistory {
  record(before: any[], after: any[]): boolean;
  undo(current: any[]): any[] | undefined;
  redo(current: any[]): any[] | undefined;
  canUndo(): boolean;
  canRedo(): boolean;
  reset(): void;
}

export interface CanvasBridge {
  builderItemsRef: MutableRefObject<any[]>;
  onPost: (postData: any) => void;
  onLoad: () => Promise<any[]>;
  history: CanvasBridgeHistory;
  historyVersion: number;
  bindEditor: (updateElement: (element: any) => void, element: any) => void;
  activeEditElement: any | null;
  setActiveEditElement: Dispatch<SetStateAction<any | null>>;
  updateElementFnRef: MutableRefObject<((element: any) => void) | null>;
  onCanvasUnmount: () => void;
}

export interface UseCanvasBridgeOptions {
  builderItems: any[];
  setBuilderItems: (items: any[]) => void;
  hydratedItems: any[];
  onSave: (items: any[], before: any[]) => void;
  canSave?: () => boolean;
  historyLimit?: number;
}

function cloneDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

// preview.jsx:80-86 (manualEditModeOff) writes a captured editElement back into
// the canvas when its `dirty` flag is truthy; never store that transient flag.
function stripTransientFlags(items: any[]): any[] {
  items.forEach((item) => {
    if (item !== null && item !== undefined && typeof item === 'object') {
      delete item.dirty;
    }
  });
  return items;
}

export function useCanvasBridge(opts: UseCanvasBridgeOptions): CanvasBridge {
  const {
    builderItems,
    setBuilderItems,
    hydratedItems,
    onSave,
    canSave,
    historyLimit = 50,
  } = opts;

  // Keep all callbacks reading refs only. Assignments during render are enough
  // (no duplicate effects) and reflect the latest props before any event runs.
  const builderItemsRef = useRef<any[]>(builderItems);
  builderItemsRef.current = builderItems;
  const hydratedItemsRef = useRef<any[]>(hydratedItems);
  hydratedItemsRef.current = hydratedItems;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const canSaveRef = useRef<(() => boolean) | undefined>(canSave);
  canSaveRef.current = canSave;
  const setBuilderItemsRef = useRef(setBuilderItems);
  setBuilderItemsRef.current = setBuilderItems;

  const historyRef = useRef<DesignerHistory<any[]> | null>(null);
  if (!historyRef.current) {
    historyRef.current = createDesignerHistory<any[]>(historyLimit);
  }

  const [historyVersion, setHistoryVersion] = useState(0);
  const [activeEditElement, setActiveEditElement] = useState<any | null>(null);
  const updateElementFnRef = useRef<((element: any) => void) | null>(null);

  const history = useMemo<CanvasBridgeHistory>(() => ({
    record(before: any[], after: any[]): boolean {
      const recorded = historyRef.current!.record(before, after);
      if (recorded) setHistoryVersion((version) => version + 1);
      return recorded;
    },
    undo(current: any[]): any[] | undefined {
      const previous = historyRef.current!.undo(current);
      if (previous !== undefined) setHistoryVersion((version) => version + 1);
      return previous;
    },
    redo(current: any[]): any[] | undefined {
      const next = historyRef.current!.redo(current);
      if (next !== undefined) setHistoryVersion((version) => version + 1);
      return next;
    },
    canUndo(): boolean {
      return historyRef.current!.canUndo();
    },
    canRedo(): boolean {
      return historyRef.current!.canRedo();
    },
    reset(): void {
      historyRef.current!.reset();
      setHistoryVersion((version) => version + 1);
    },
  }), []);

  // Stable for the whole component life: Preview captures these once per mount
  // in the module-global store.
  const onPost = useCallback((postData: any) => {
    if (canSaveRef.current && !canSaveRef.current()) return;
    const rawItems = Array.isArray(postData) ? postData : postData?.task_data;
    if (!Array.isArray(rawItems)) return;

    // Clone before storing: the fork mutates its data array/elements in place.
    const items = stripTransientFlags(cloneDeep(rawItems));
    const before = builderItemsRef.current;
    const recorded = historyRef.current?.record(before, items) ?? false;
    if (recorded) setHistoryVersion((version) => version + 1);

    setActiveEditElement((current: any) =>
      current && !items.some(item => item.id === current.id) ? null : current,
    );
    builderItemsRef.current = items;
    setBuilderItemsRef.current(items);
    onSaveRef.current(items, before);
  }, []);

  const onLoad = useCallback(async () => stripTransientFlags(cloneDeep(hydratedItemsRef.current)), []);

  const bindEditor = useCallback((updateElement: (element: any) => void, element: any) => {
    updateElementFnRef.current = updateElement;
    if (element === null || element === undefined) return;
    // preview.jsx:80-86: manualEditModeOff checks this live editElement's
    // `dirty` flag and would write it back after a canvas remount.
    if (typeof element === 'object' && element.dirty) {
      element.dirty = false;
    }
    const cloned = cloneDeep(element);
    delete cloned.dirty;
    // The fork invokes renderEditForm during render; defer the parent state
    // update, and only apply it while this binding is still the active one.
    setTimeout(() => {
      if (updateElementFnRef.current !== updateElement) return;
      if (!builderItemsRef.current.some(item => item.id === cloned.id)) return;
      setActiveEditElement((previous: any | null) => (previous?.id === cloned.id ? previous : cloned));
    }, 0);
  }, []);

  const onCanvasUnmount = useCallback(() => {
    updateElementFnRef.current = null;
    setActiveEditElement(null);
  }, []);

  return {
    builderItemsRef,
    onPost,
    onLoad,
    history,
    historyVersion,
    bindEditor,
    activeEditElement,
    setActiveEditElement,
    updateElementFnRef,
    onCanvasUnmount,
  };
}
