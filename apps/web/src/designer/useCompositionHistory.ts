import { useCallback, useRef, useState } from 'react';
import type { CompositionDefinition } from 'core';
import { createDesignerHistory } from './designerHistory';

export interface CompositionHistory {
  apply(updater: (current: CompositionDefinition) => CompositionDefinition): void;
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
  const [, setVersion] = useState(0);

  // Keep the ref in sync with the rendered composition so callbacks never
  // operate on a stale closure.
  compositionRef.current = composition;

  const bump = useCallback(() => setVersion((version) => version + 1), []);

  const apply = useCallback((updater: (current: CompositionDefinition) => CompositionDefinition) => {
    const before = compositionRef.current;
    const after = updater(before);
    if (textEditStartRef.current === null) {
      historyRef.current.record(before, after);
    }
    compositionRef.current = after;
    setComposition(after);
    bump();
  }, [setComposition, bump]);

  const beginTextEdit = useCallback(() => {
    textEditStartRef.current = compositionRef.current;
  }, []);

  const commitTextEdit = useCallback(() => {
    const start = textEditStartRef.current;
    textEditStartRef.current = null;
    if (start === null) return;
    historyRef.current.record(start, compositionRef.current);
    bump();
  }, [bump]);

  const undo = useCallback(() => {
    const previous = historyRef.current.undo(compositionRef.current);
    if (previous === undefined) return;
    textEditStartRef.current = null;
    compositionRef.current = previous;
    setComposition(previous);
    bump();
  }, [setComposition, bump]);

  const redo = useCallback(() => {
    const next = historyRef.current.redo(compositionRef.current);
    if (next === undefined) return;
    textEditStartRef.current = null;
    compositionRef.current = next;
    setComposition(next);
    bump();
  }, [setComposition, bump]);

  const reset = useCallback(() => {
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
