import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createDesignerHistory } from '../designerHistory';

// FieldPropertiesEditor imports the vendored package by its bare name. In a
// fresh checkout its `lib/` output does not exist yet (only the Docker build
// runs react-form-builder2's own build), so give the resolver an empty module
// for the duration of this file. The actual editor is still replaced by the
// targeted mutating fork below - this file never builds the package.
const here = path.dirname(fileURLToPath(import.meta.url));
const forkLibDir = path.resolve(here, '../../../../../packages/react-form-builder2/lib');
const forkLibIndex = path.join(forkLibDir, 'index.js');
let removeForkLibShim = false;

beforeAll(() => {
  if (!fs.existsSync(forkLibIndex)) {
    fs.mkdirSync(forkLibDir, { recursive: true });
    fs.writeFileSync(forkLibIndex, 'export {};\n');
    removeForkLibShim = true;
  }
});

afterAll(() => {
  if (removeForkLibShim) {
    fs.rmSync(forkLibIndex, { force: true });
    try { fs.rmdirSync(forkLibDir); } catch { /* not empty - leave it */ }
  }
});

// The vendored FormElementsEdit stores props.element in constructor state and
// mutates that object in place (packages/react-form-builder2/src/
// form-elements-edit.jsx:25-70). This component reproduces exactly that
// contract, so the tests below prove the designer wrapper cannot leak the
// canvas object into the fork and cannot hand the fork's live object on.
function mutateOnEditFork() {
  return {
    FormElementsEdit: ({ element, updateElement }: { element: any; updateElement: (updated: any) => void }) => {
      const [alias] = React.useState(() => element);
      const [value, setValue] = React.useState(alias.label || '');
      return React.createElement('input', {
        'aria-label': 'Field Label',
        value,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          alias.label = event.target.value;
          setValue(event.target.value);
        },
        onBlur: () => updateElement(alias),
      });
    },
  };
}

type Field = { id: string; element: string; label: string };

async function editLabel(user: ReturnType<typeof userEvent.setup>, label: string) {
  const input = screen.getByLabelText('Field Label');
  await user.clear(input);
  await user.type(input, label);
  await user.tab();
}

function replaceField(items: Field[], updated: Field): Field[] {
  return items.map((item) => (item.id === updated.id ? updated : item));
}

describe('FieldPropertiesEditor label edits / designer history', () => {
  it('does not alias the canvas field with the mutating fork and keeps repeated updates independent', async () => {
    vi.doMock('react-form-builder2', mutateOnEditFork);
    const { FieldPropertiesEditor } = await import('./FieldPropertiesEditor');

    const original: Field = { id: 'field-1', element: 'TextInput', label: 'Original' };
    let items: Field[] = [original];
    const history = createDesignerHistory<Field[]>(50);
    const updates: Field[] = [];
    const recorded: boolean[] = [];
    let view: ReturnType<typeof render> | undefined;

    const onUpdate = (updated: Field) => {
      updates.push(updated);
      const next = replaceField(items, updated);
      recorded.push(history.record(items, next));
      items = next;
      view?.rerender(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    };

    view = render(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    const user = userEvent.setup();

    await editLabel(user, 'Erste');

    expect(updates).toHaveLength(1);
    expect(updates[0].label).toBe('Erste');
    // The canvas object the inspector was opened with must still be untouched
    // (otherwise the history's "before" snapshot is already the new label).
    expect(original.label).toBe('Original');
    expect(updates[0]).not.toBe(original);
    expect(recorded).toEqual([true]);
    expect(history.canUndo()).toBe(true);

    // A second edit in the same editor instance must not overwrite the object
    // the first edit already handed to the history.
    await editLabel(user, 'Zweite');

    expect(updates).toHaveLength(2);
    expect(updates[0].label).toBe('Erste');
    expect(updates[1].label).toBe('Zweite');
    expect(recorded).toEqual([true, true]);

    // The two changes are separate undo steps: first back to "Erste", then
    // back to the original canvas value.
    const afterFirstUndo = history.undo(items);
    expect(afterFirstUndo?.[0].label).toBe('Erste');
    const afterSecondUndo = history.undo(afterFirstUndo as Field[]);
    expect(afterSecondUndo?.[0].label).toBe('Original');
  });

  it('restores the label through undo/redo and records a fresh edit after reopening the field', async () => {
    vi.doMock('react-form-builder2', mutateOnEditFork);
    const { FieldPropertiesEditor } = await import('./FieldPropertiesEditor');

    const original: Field = { id: 'field-1', element: 'TextInput', label: 'Original' };
    let items: Field[] = [original];
    const history = createDesignerHistory<Field[]>(50);
    let view: ReturnType<typeof render> | undefined;

    const onUpdate = (updated: Field) => {
      const next = replaceField(items, updated);
      history.record(items, next);
      items = next;
      view?.rerender(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    };

    view = render(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    const user = userEvent.setup();

    await editLabel(user, 'Bearbeitet');
    expect(items[0].label).toBe('Bearbeitet');
    expect(history.canUndo()).toBe(true);

    // Undo, then reopen the field like a designer would after the canvas was
    // restored - the inspector must show the restored value, not the stale
    // label from the previous editor state.
    view.unmount();
    items = history.undo(items) as Field[];
    expect(items[0].label).toBe('Original');
    view = render(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    expect(screen.getByLabelText('Field Label')).toHaveValue('Original');

    // Redo restores the edited label the same way.
    view.unmount();
    items = history.redo(items) as Field[];
    expect(items[0].label).toBe('Bearbeitet');
    view = render(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    expect(screen.getByLabelText('Field Label')).toHaveValue('Bearbeitet');

    // Saving again after reopening the field creates a new, independent step.
    view.unmount();
    view = render(<FieldPropertiesEditor element={items[0]} items={items} onUpdate={onUpdate} />);
    await editLabel(user, 'Erneut');
    expect(items[0].label).toBe('Erneut');

    const afterFirstUndo = history.undo(items) as Field[];
    expect(afterFirstUndo[0].label).toBe('Bearbeitet');
    const afterSecondUndo = history.undo(afterFirstUndo) as Field[];
    expect(afterSecondUndo[0].label).toBe('Original');
  });

  it('never hands an object with a dirty property to onUpdate', async () => {
    vi.doMock('react-form-builder2', mutateOnEditFork);
    const { FieldPropertiesEditor } = await import('./FieldPropertiesEditor');

    type DirtyField = Field & { dirty?: boolean };
    const original: DirtyField = { id: 'field-1', element: 'TextInput', label: 'Original', dirty: true };
    const updates: DirtyField[] = [];
    const onUpdate = (updated: DirtyField) => {
      updates.push(updated);
    };

    render(<FieldPropertiesEditor element={original} items={[original]} onUpdate={onUpdate} />);
    const user = userEvent.setup();

    await editLabel(user, 'Geaendert');

    expect(updates).toHaveLength(1);
    expect(updates[0].label).toBe('Geaendert');
    expect(Object.prototype.hasOwnProperty.call(updates[0], 'dirty')).toBe(false);
  });
});
