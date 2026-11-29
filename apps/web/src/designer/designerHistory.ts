/**
 * Undo/redo stacks for the designer, mirroring FormBuilder's history: a
 * record only happens for a genuine change, a new edit clears the redo stack
 * and the oldest snapshot is dropped beyond the limit.
 */
export interface DesignerHistory<T> {
  record(before: T, after: T): boolean;
  undo(current: T): T | undefined;
  redo(current: T): T | undefined;
  reset(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}

export function createDesignerHistory<T>(limit = 50): DesignerHistory<T> {
  let undoStack: T[] = [];
  let redoStack: T[] = [];

  return {
    record(before: T, after: T): boolean {
      if (JSON.stringify(before) === JSON.stringify(after)) return false;
      undoStack.push(before);
      while (undoStack.length > limit) undoStack.shift();
      redoStack = [];
      return true;
    },
    undo(current: T): T | undefined {
      const previous = undoStack.pop();
      if (previous === undefined) return undefined;
      redoStack.push(current);
      return previous;
    },
    redo(current: T): T | undefined {
      const next = redoStack.pop();
      if (next === undefined) return undefined;
      undoStack.push(current);
      return next;
    },
    reset(): void {
      undoStack = [];
      redoStack = [];
    },
    canUndo(): boolean {
      return undoStack.length > 0;
    },
    canRedo(): boolean {
      return redoStack.length > 0;
    },
  };
}
