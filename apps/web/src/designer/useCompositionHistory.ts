import { useCallback, useRef, useState } from 'react';
import type { CompositionDefinition } from 'core';
import { createDesignerHistory } from './designerHistory';

export interface CompositionHistory {
  apply(updater: (current: CompositionDefinition) => CompositionDefinition, options?: { coalesceKey?: string }): void;
  beginTextEdit(): void;
  commitTextEdit(): void;
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  reset(): void;
}

export function useCompositionHistory(
  composition: CompositionDefinition,
  setComposition: (next: CompositionDefinition) => void,
): CompositionHistory {
  const historyRef = useRef(createDesignerHistory<CompositionDefinition>());
  const compositionRef = useRef(composition);
  const textEditStartRef = useRef<CompositionDefinition | null>(null);
  const lastCoalesceKeyRef = useRef<string | null>(null);
  const [, setVersion] = useState(0);

  // Keep the ref in sync with the rendered composition so callbacks never
  // operate on a stale closure.
  compositionRef.current = composition;

  const bump = useCallback(() => setVersion((version) => version + 1), []);

  const apply = useCallback((updater: (current: CompositionDefinition) => CompositionDefinition, options?: { coalesceKey?: string }) => {
    const before = compositionRef.current;
    const after = updater(before);
    if (textEditStartRef.current === null) {
      const coalesceKey = options?.coalesceKey;
      const coalesce = coalesceKey !== undefined && coalesceKey === lastCoalesceKeyRef.current && historyRef.current.canUndo();
      if (!coalesce) historyRef.current.record(before, after);
    }
    lastCoalesceKeyRef.current = options?.coalesceKey ?? null;
    compositionRef.current = after;
    setComposition(after);
    bump();
  }, [setComposition, bump]);

  const beginTextEdit = useCallback(() => {
    lastCoalesceKeyRef.current = null;
    textEditStartRef.current = compositionRef.current;
  }, []);

  const commitTextEdit = useCallback(() => {
    lastCoalesceKeyRef.current = null;
    const start = textEditStartRef.current;
    textEditStartRef.current = null;
    if (start === null) return;
    historyRef.current.record(start, compositionRef.current);
    bump();
  }, [bump]);

  const undo = useCallback(() => {
    lastCoalesceKeyRef.current = null;
    const previous = historyRef.current.undo(compositionRef.current);
    if (previous === undefined) return;
    textEditStartRef.current = null;
    compositionRef.current = previous;
    setComposition(previous);
    bump();
  }, [setComposition, bump]);

  const redo = useCallback(() => {
    lastCoalesceKeyRef.current = null;
    const next = historyRef.current.redo(compositionRef.current);
    if (next === undefined) return;
    textEditStartRef.current = null;
    compositionRef.current = next;
    setComposition(next);
    bump();
  }, [setComposition, bump]);

  const reset = useCallback(() => {
    lastCoalesceKeyRef.current = null;
    historyRef.current.reset();
    textEditStartRef.current = null;
    bump();
  }, [bump]);

  return {
    apply,
    beginTextEdit,
    commitTextEdit,
    undo,
    redo,
    canUndo: historyRef.current.canUndo(),
    canRedo: historyRef.current.canRedo(),
    reset,
  };
}
