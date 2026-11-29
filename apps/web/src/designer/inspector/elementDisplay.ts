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

export function elementTypeLabel(element?: string): string {
  if (element === 'FieldSet') return 'Group';
  if (element === 'TextInput') return 'Text';
  if (element === 'NumberInput') return 'Number';
  if (element === 'Dropdown') return 'Select';
  if (element === 'DatePicker') return 'Date';
  if (element === 'Checkboxes') return 'Checkbox';
  if (element === 'RadioButtons') return 'Radio';
  if (element === 'TextArea') return 'Textarea';
  if (element === 'Paragraph') return 'Paragraph';
  if (element === 'Header') return 'Header';
  if (element === 'LineBreak') return 'Divider';
  if (element === 'Button') return 'Button';
  if (element?.includes?.('Column')) return 'Layout';
  return element || '';
}

export function elementDisplayName(el: any): string {
  const raw = el.label || el.text || el.element || '';
  const match = raw.match(/^(Group|Text|Number|Select|Date|Checkbox|Radio|Textarea|Paragraph|Header|Layout|Divider):\s*(.*)$/);
  return match ? match[2] : raw;
}
