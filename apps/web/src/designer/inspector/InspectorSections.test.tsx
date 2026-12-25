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
    expect(screen.getByRole('button', { name: 'Element' })).toHaveClass('scope-tab', 'active');
    expect(screen.getByRole('button', { name: 'Baustein' })).not.toHaveClass('active');

    await userEvent.click(screen.getByRole('button', { name: 'Baustein' }));
    expect(onScopeChange).toHaveBeenCalledTimes(1);
    expect(onScopeChange).toHaveBeenCalledWith('form');
  });

  it('switches back to field config', async () => {
    const onScopeChange = vi.fn();
    render(<InspectorScopeHeader scope="form" onScopeChange={onScopeChange} />);

    expect(screen.getByRole('button', { name: 'Baustein' })).toHaveClass('active');
    await userEvent.click(screen.getByRole('button', { name: 'Element' }));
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

  it('says that a field is mandatory only within its part, unless the author made it so for good', () => {
    const element = { element: 'TextInput', label: 'Arzneimittel', required: false, custom_metadata: { binding: { rmType: 'DV_TEXT' }, requiredWithin: '/order' } };
    const { rerender } = render(<FieldInspectorHeader element={element} />);
    expect(screen.getByText('Pflicht im Teil')).toBeInTheDocument();
    rerender(<FieldInspectorHeader element={{ ...element, required: true }} />);
    expect(screen.queryByText('Pflicht im Teil')).toBeNull();
  });
});

describe('FormExportSection', () => {
  it('fires the save and export callbacks', async () => {
    const onSaveAll = vi.fn();
    const onExport = vi.fn();
    render(<FormExportSection onSaveAll={onSaveAll} onExport={onExport} />);

    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onSaveAll).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Exportieren …' }));
    expect(onExport).toHaveBeenCalledTimes(1);
  });
});
