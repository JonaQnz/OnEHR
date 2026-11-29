import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import FormRuntime from '../components/FormRuntime';
import { canonicalToCanvas, canvasToCanonical } from './formCanvasAdapter';

// Preview regression: the canvas items the designer works with must map back
// to a canonical definition that FormRuntime can still render (the preview
// pane must show the same field the canvas shows).
function formWith(options: any[] = []) {
  return {
    id: 'diag-form', name: 'Diagnose', version: '1.0.0',
    sourceTemplates: [{ alias: 'diag', id: 'diag.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
    locales: { en: {} },
    bindings: {},
    layout: {
      type: 'form',
      children: [{
        id: 'diagnosestatus', type: 'input-select', name: 'diagnosestatus', label: 'Diagnosestatus', uiElement: 'Dropdown',
        binding: { templateAlias: 'diag', path: '/content/data/items[at0004]', rmType: 'DV_CODED_TEXT' },
        options,
      }],
    },
  } as any;
}

describe('designer preview: canvas -> canonical -> FormRuntime', () => {
  it('renders the field label from the canvas round-trip', () => {
    const canonical = formWith([{ value: 'at0016', text: 'Vorläufig' }]);
    const items = canonicalToCanvas(canonical);
    const previewDefinition = canvasToCanonical(items, canonical);

    render(<FormRuntime definition={previewDefinition as any} showSubmit={false} showHeader={false} />);

    expect(screen.getByText('Diagnosestatus')).toBeInTheDocument();
  });
});
