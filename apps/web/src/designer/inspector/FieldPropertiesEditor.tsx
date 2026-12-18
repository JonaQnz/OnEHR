import { useCallback, useMemo } from 'react';
import { IntlProvider } from 'react-intl';
import { FormElementsEdit } from 'react-form-builder2';
import { DESIGNER_LOCALE, designerMessages } from '../designerLocale';

/**
 * The vendored FormElementsEdit keeps `props.element` in constructor state and
 * mutates it in place (and hands the same object to updateElement/onPost). The
 * designer must not expose the canvas object to that, otherwise a normal label
 * edit rewrites the history's "before" snapshot and Undo has nothing to go
 * back to. Copy plain objects/arrays recursively but keep functions, class
 * instances and DOM nodes by reference - canvas items can carry a custom
 * `component` function that JSON cloning would drop.
 */
function copyField<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value) as T;
    const copy: unknown[] = [];
    seen.set(value, copy);
    value.forEach((entry) => copy.push(copyField(entry, seen)));
    return copy as unknown as T;
  }
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    if (seen.has(value)) return seen.get(value) as T;
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);
    Object.entries(value).forEach(([key, entry]) => {
      copy[key] = copyField(entry, seen);
    });
    return copy as T;
  }
  return value;
}

export function FieldPropertiesEditor({
  element,
  items,
  onUpdate,
}: {
  element: any;
  items: any[];
  onUpdate: (updated: any) => void;
}) {
  // Copy on the way in: the fork's constructor state and every keystroke
  // mutate this object, so it must never be the canvas/history object itself.
  // Keyed by the element reference (not its value), so typing does not remount
  // the editor; a changed id still gets a fresh fork instance.
  // Drop `dirty`: preview.jsx manualEditModeOff re-writes an editElement with
  // truthy `dirty` on the next outside mousedown, replaying stale data.
  const editorElement = useMemo(() => {
    const copy = copyField(element);
    delete copy.dirty;
    return copy;
  }, [element]);

  // Copy on the way out: the fork hands back its own live state object, which
  // it keeps mutating on the next keystroke. Each update must be an
  // independent snapshot so repeated edits in the same open editor become
  // separate history entries.
  const handleUpdate = useCallback(
    (updated: any) => {
      const copy = copyField(updated);
      // preview.jsx manualEditModeOff writes editElement back when dirty is truthy.
      delete copy.dirty;
      onUpdate(copy);
    },
    [onUpdate],
  );

  return (
    <IntlProvider locale={DESIGNER_LOCALE} messages={designerMessages}>
      <FormElementsEdit
        key={editorElement.id}
        element={editorElement}
        updateElement={handleUpdate}
        preview={{ state: { data: items } }}
        showCorrectColumn={false}
        files={[]}
      />
    </IntlProvider>
  );
}
