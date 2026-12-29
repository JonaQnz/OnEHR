import { describe, expect, it } from 'vitest';
import { createDesignerHistory } from './designerHistory';

type Snapshot = { items: string[] };

const s = (tag: string): Snapshot => ({ items: [tag] });

describe('createDesignerHistory', () => {
  it('does not record a no-op edit', () => {
    const history = createDesignerHistory<Snapshot>();
    expect(history.record(s('a'), s('a'))).toBe(false);
    expect(history.canUndo()).toBe(false);
  });

  it('undo and redo walk the recorded snapshots in order', () => {
    const history = createDesignerHistory<Snapshot>();
    expect(history.record(s('a'), s('b'))).toBe(true);
    expect(history.record(s('b'), s('c'))).toBe(true);

    const afterFirstUndo = history.undo(s('c'));
    expect(afterFirstUndo).toEqual(s('b'));
    const afterSecondUndo = history.undo(afterFirstUndo as Snapshot);
    expect(afterSecondUndo).toEqual(s('a'));
    expect(history.undo(afterSecondUndo as Snapshot)).toBeUndefined();

    const afterFirstRedo = history.redo(s('a'));
    expect(afterFirstRedo).toEqual(s('b'));
    const afterSecondRedo = history.redo(afterFirstRedo as Snapshot);
    expect(afterSecondRedo).toEqual(s('c'));
    expect(history.redo(afterSecondRedo as Snapshot)).toBeUndefined();
  });

  it('clears the redo stack when a new edit is recorded', () => {
    const history = createDesignerHistory<Snapshot>();
    history.record(s('a'), s('b'));
    const previous = history.undo(s('b')) as Snapshot;
    expect(history.canRedo()).toBe(true);

    history.record(previous, s('c'));
    expect(history.canRedo()).toBe(false);
    expect(history.redo(s('c'))).toBeUndefined();
  });

  it('drops the oldest snapshot beyond the limit', () => {
    const history = createDesignerHistory<Snapshot>(2);
    history.record(s('a'), s('b'));
    history.record(s('b'), s('c'));
    history.record(s('c'), s('d'));

    expect(history.undo(s('d'))).toEqual(s('c'));
    expect(history.undo(s('c'))).toEqual(s('b'));
    expect(history.undo(s('b'))).toBeUndefined();
  });

  it('reset clears both stacks', () => {
    const history = createDesignerHistory<Snapshot>();
    history.record(s('a'), s('b'));
    history.undo(s('b'));
    history.reset();
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
    expect(history.undo(s('a'))).toBeUndefined();
  });
});
