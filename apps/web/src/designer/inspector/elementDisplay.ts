import { t } from 'core';
/** For a field with `requiredWithin`, see FormElementLayout in core. */
export const REQUIRED_WITHIN_HINT = t('Nur nötig, wenn dieser Teil des Dokuments ausgefüllt wird');

export function elementIconClass(element?: string): string {
  if (element === 'FieldSet') return 'fas fa-folder';
  if (element === 'TextInput') return 'fas fa-font';
  if (element === 'NumberInput') return 'fas fa-hashtag';
  if (element === 'Dropdown') return 'fas fa-chevron-down';
  if (element === 'DatePicker') return 'fas fa-calendar-alt';
  if (element === 'Checkboxes') return 'fas fa-check-square';
  if (element === 'RadioButtons') return 'fas fa-dot-circle';
  if (element === 'TextArea') return 'fas fa-align-left';
  if (element === 'Paragraph') return 'fas fa-paragraph';
  if (element === 'Header') return 'fas fa-heading';
  if (element === 'LineBreak') return 'fas fa-arrows-alt-h';
  if (element === 'Button') return 'fas fa-bolt';
  if (element?.includes?.('Column')) return 'fas fa-columns';
  return 'fas fa-cog';
}

/** `type` is the type of the field in the form: the canvas draws some fields as a text input for want of a better one. */
export function elementTypeLabel(element?: string, type?: string): string {
  if (element === 'FieldSet') return t('Gruppe');
  if (element === 'TextInput') return ({ 'input-interval': t('Von – bis'), 'input-duration': t('Dauer'), 'input-identifier': t('Kennung') } as Record<string, string>)[type ?? ''] ?? 'Text';
  if (element === 'NumberInput') return t('Zahl');
  if (element === 'Dropdown') return t('Auswahl');
  if (element === 'DatePicker') return t('Datum');
  if (element === 'Checkboxes') return t('Kontrollkästchen');
  if (element === 'RadioButtons') return t('Optionen');
  if (element === 'TextArea') return t('Mehrzeiliger Text');
  if (element === 'Paragraph') return t('Absatz');
  if (element === 'Header') return t('Überschrift');
  if (element === 'LineBreak') return t('Trennlinie');
  if (element === 'Button') return t('Aktion');
  if (element?.includes?.('Column')) return 'Layout';
  return element || '';
}

export function elementDisplayName(el: any): string {
  const raw = el.label || el.text || el.element || '';
  const match = raw.match(/^(Group|Text|Number|Select|Date|Checkbox|Radio|Textarea|Paragraph|Header|Layout|Divider):\s*(.*)$/);
  return match ? match[2] : raw;
}
