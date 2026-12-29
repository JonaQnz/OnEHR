import { describe, expect, it } from 'vitest';
import { elementDisplayName, elementIconClass, elementTypeLabel } from './elementDisplay';
import { submissionModeLabel } from './formSettingsDisplay';

describe('elementIconClass', () => {
  it('maps a field set to the folder icon', () => {
    expect(elementIconClass('FieldSet')).toBe('fas fa-folder');
  });

  it('maps a text input to the font icon', () => {
    expect(elementIconClass('TextInput')).toBe('fas fa-font');
  });

  it('maps any Column element to the columns icon', () => {
    expect(elementIconClass('TwoColumn')).toBe('fas fa-columns');
    expect(elementIconClass('ThreeColumns')).toBe('fas fa-columns');
  });

  it('falls back to the cog icon for unknown or missing elements', () => {
    expect(elementIconClass('UnknownWidget')).toBe('fas fa-cog');
    expect(elementIconClass(undefined)).toBe('fas fa-cog');
  });
});

describe('elementTypeLabel', () => {
  it('labels a field set as group', () => {
    expect(elementTypeLabel('FieldSet')).toBe('Gruppe');
  });

  it('labels a text input as text', () => {
    expect(elementTypeLabel('TextInput')).toBe('Text');
    expect(elementTypeLabel('TextInput', 'input-text')).toBe('Text');
  });

  it('names what the canvas only draws as a text input', () => {
    expect(elementTypeLabel('TextInput', 'input-interval')).toBe('Von – bis');
    expect(elementTypeLabel('TextInput', 'input-duration')).toBe('Dauer');
    expect(elementTypeLabel('TextInput', 'input-identifier')).toBe('Kennung');
    expect(elementTypeLabel('Dropdown', 'input-duration')).toBe('Auswahl');
  });

  it('labels any Column element as layout', () => {
    expect(elementTypeLabel('TwoColumn')).toBe('Layout');
  });

  it('falls back to the raw element name for unknown elements', () => {
    expect(elementTypeLabel('UnknownWidget')).toBe('UnknownWidget');
    expect(elementTypeLabel(undefined)).toBe('');
  });
});

describe('elementDisplayName', () => {
  it('strips the type prefix from the label', () => {
    expect(elementDisplayName({ label: 'Text: Puls' })).toBe('Puls');
  });

  it('falls back to text, then element', () => {
    expect(elementDisplayName({ text: 'Group: Vitalzeichen' })).toBe('Vitalzeichen');
    expect(elementDisplayName({ element: 'TextInput' })).toBe('TextInput');
    expect(elementDisplayName({})).toBe('');
  });
});

describe('submissionModeLabel', () => {
  it('shows the workflow engine in workflow mode', () => {
    expect(
      submissionModeLabel({ settings: { submission: { mode: 'workflow', workflow: { engine: 'n8n' } } } }),
    ).toBe('Workflow (n8n)');
  });

  it('falls back to unbekannt without an engine', () => {
    expect(submissionModeLabel({ settings: { submission: { mode: 'workflow' } } })).toBe('Workflow (unbekannt)');
  });

  it('reports active n8n lifecycle hooks in the direct case', () => {
    expect(
      submissionModeLabel({ settings: { submission: { mode: 'direct', workflow: { engine: 'n8n' } } } }),
    ).toBe('Direkt EHRbase (+ n8n Lifecycle-Hooks aktiv)');
  });

  it('reports a plain direct submission', () => {
    expect(submissionModeLabel({ settings: { submission: { mode: 'direct' } } })).toBe('Direkt EHRbase');
    expect(submissionModeLabel({})).toBe('Direkt EHRbase');
  });
});
