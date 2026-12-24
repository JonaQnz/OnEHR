import { useLayoutEffect, useRef, type ReactNode } from 'react';

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Puts the cursor into the first field with an error, so that nobody has to look for it. */
export function focusFirstInvalid(root: ParentNode | null | undefined): void {
  const invalid = [...(root?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [])]
    .find((control) => !control.closest('[hidden]') && !(control as Control).disabled);
  if (!invalid) return;
  // A folded detail group would swallow the focus.
  for (let group = invalid.closest('details'); group; group = group.parentElement?.closest('details') ?? null) group.open = true;
  invalid.focus({ preventScroll: true });
  invalid.scrollIntoView?.({ block: 'center' });
}

/**
 * The controls of one form field. Every widget (text, amount with unit, range,
 * code, a plugin's own) gets the field's name, its error and "required" here,
 * so a screen reader says more than "text field" and a click on the label
 * goes to the control.
 */
export function FieldBody({ id, label, description, issues, required, invalid, children }: {
  /** Base for the ids; unique on the page. */
  id: string;
  /** Only for a field without a visible label, e.g. in a table. */
  label?: string;
  description?: boolean;
  issues?: boolean;
  required?: boolean;
  invalid?: boolean;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const count = useRef(0);
  // Without dependencies: a widget may show further controls at any time.
  useLayoutEffect(() => {
    const controls = [...body.current!.querySelectorAll<Control>('input, select, textarea')];
    const several = controls.length > 1;
    const set = (control: Element, name: string, value: string | false | undefined) => (value ? control.setAttribute(name, value) : control.removeAttribute(name));
    controls.forEach((control) => {
      control.id ||= `${id}-${count.current += 1}`;
      const option = control.closest('label');
      if (option && !body.current!.contains(option)) return;
      if (option && !several) {
        // A single "Ja" needs the question in front of it.
        option.id ||= `${control.id}-text`;
        set(control, 'aria-labelledby', label ? option.id : `${id}-label ${option.id}`);
      } else if (!option) {
        const own = control.getAttribute('data-part') || (several && control.getAttribute('placeholder')) || '';
        if (label || own) control.setAttribute('aria-label', [label, own].filter(Boolean).join(': '));
        set(control, 'aria-labelledby', !label && `${id}-label${own ? ` ${control.id}` : ''}`);
      }
      set(control, 'aria-invalid', invalid && 'true');
      set(control, 'aria-required', required && !option && 'true');
      set(control, 'aria-describedby', [description && `${id}-description`, issues && `${id}-issues`].filter(Boolean).join(' '));
    });
    const caption = document.getElementById(`${id}-label`);
    // The label of a group of options must not tick the first one.
    if (caption instanceof HTMLLabelElement) set(caption, 'for', controls[0] && !controls[0].closest('label') && controls[0].id);
  });
  return <div ref={body}>{children}</div>;
}
