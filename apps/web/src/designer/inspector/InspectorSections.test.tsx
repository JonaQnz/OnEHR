import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InspectorScopeHeader } from './InspectorScopeHeader';
import { FieldInspectorHeader } from './FieldInspectorHeader';
import { FormExportSection } from './FormExportSection';

describe('InspectorScopeHeader', () => {
  it('marks the active scope and switches to form settings', async () => {
    const onScopeChange = vi.fn();
    const { container } = render(<InspectorScopeHeader scope="field" onScopeChange={onScopeChange} />);

    expect(container.querySelector('.inspector-scope-header')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Field Config' })).toHaveClass('scope-tab', 'active');
    expect(screen.getByRole('button', { name: 'Form Settings' })).not.toHaveClass('active');

    await userEvent.click(screen.getByRole('button', { name: 'Form Settings' }));
    expect(onScopeChange).toHaveBeenCalledTimes(1);
    expect(onScopeChange).toHaveBeenCalledWith('form');
  });

  it('switches back to field config', async () => {
    const onScopeChange = vi.fn();
    render(<InspectorScopeHeader scope="form" onScopeChange={onScopeChange} />);

    expect(screen.getByRole('button', { name: 'Form Settings' })).toHaveClass('active');
    await userEvent.click(screen.getByRole('button', { name: 'Field Config' }));
    expect(onScopeChange).toHaveBeenCalledWith('field');
  });
});

describe('FieldInspectorHeader', () => {
  it('shows the type label and the display name of a text input', () => {
    render(<FieldInspectorHeader element={{ element: 'TextInput', label: 'Text: Puls' }} />);

    expect(screen.getByText('Text:')).toBeInTheDocument();
    expect(screen.getByText('Puls')).toBeInTheDocument();
    expect(document.querySelector('.inspector-element-name i.fas.fa-font')).toBeInTheDocument();
  });

  it('shows binding and repeatable badges', () => {
    render(
      <FieldInspectorHeader
        element={{
          element: 'TextInput',
          label: 'Text: Puls',
          custom_metadata: { binding: { rmType: 'DV_TEXT' }, repeatable: true, repeatMin: 0, repeatMax: -1 },
        }}
      />,
    );

    expect(screen.getByText('DV_TEXT')).toBeInTheDocument();
    expect(screen.getByText('↻ 0..*')).toBeInTheDocument();
  });
});

describe('FormExportSection', () => {
  it('shows a valid status and the warning count', () => {
    render(<FormExportSection isValid warningCount={0} onSaveAll={vi.fn()} onExport={vi.fn()} />);

    expect(screen.getByText('✓ Valid')).toBeInTheDocument();
    expect(screen.getByText('0 items')).toBeInTheDocument();
  });

  it('shows warnings instead of a valid status', () => {
    render(<FormExportSection isValid={false} warningCount={3} onSaveAll={vi.fn()} onExport={vi.fn()} />);

    expect(screen.getByText('Warnings')).toBeInTheDocument();
    expect(screen.getByText('3 items')).toBeInTheDocument();
  });

  it('fires the save and export callbacks', async () => {
    const onSaveAll = vi.fn();
    const onExport = vi.fn();
    render(<FormExportSection isValid warningCount={0} onSaveAll={onSaveAll} onExport={onExport} />);

    await userEvent.click(screen.getByRole('button', { name: '💾 Save All Settings' }));
    expect(onSaveAll).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Export Cambio Form ↗' }));
    expect(onExport).toHaveBeenCalledTimes(1);
  });
});
